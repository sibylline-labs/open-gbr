/** Serves one live picture: snapshots over HTTP, and one coalesced change set a second over WebSocket. */
import type { ServerWebSocket } from "bun";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError } from "@sibylline-labs/hera/errors";
import { publicRoute, router } from "@sibylline-labs/hera/routes";
import { createWireEncoder, scopeDelta, scopeSearch, type LiveRail, type LiveScope, type WireEncoder } from "@open-gbr/live-rail";
import {
  AreaId,
  FALLBACK_HEADER,
  LIVE_CACHE_CONTROL,
  LIVE_PATHS,
  LiveErrors,
  LiveQuery,
  MAX_WS_CLIENTS,
  MAX_WS_PER_IP,
  readScope,
  StreamQuery,
  streamSearch,
  TrainId,
  type LiveAreaReply,
  type LiveHealthReply,
  type LiveTrainReply,
} from "../src/contract.ts";
import type { EngineLogger } from "./log.ts";

const SERVICE = "open-gbr-live-engine";
const MEGABYTE = 1_048_576;

export interface EngineLimits {
  readonly clients: number;
  readonly perIp: number;
  /** Bytes sent but not yet read, across every viewer. A full national snapshot is about 2 MB. */
  readonly bufferedBytes: number;
}

const LIMITS: EngineLimits = {
  clients: MAX_WS_CLIENTS,
  perIp: MAX_WS_PER_IP,
  bufferedBytes: 256 * MEGABYTE,
};
/** One viewer who stops reading is dropped here. It must exceed a full national snapshot. */
const VIEWER_BACKLOG_BYTES = 8 * MEGABYTE;

interface Topic {
  readonly scope: LiveScope;
  readonly isGzip: boolean;
  readonly isCompact: boolean;
  readonly encoder: WireEncoder | null;
}

interface Viewer {
  readonly ip: string;
  readonly topic: string;
  readonly scope: LiveScope;
  readonly isGzip: boolean;
  readonly isCompact: boolean;
}

export interface EngineOptions {
  readonly rail: LiveRail;
  readonly log: EngineLogger;
  readonly port: number;
  readonly now?: () => number;
  readonly limits?: Partial<EngineLimits>;
}

export interface EngineServer {
  readonly url: URL;
  readonly viewers: () => number;
  /** Broadcasts everything that changed since the last call. Call it once a second. */
  readonly tick: () => void;
  readonly stop: () => Promise<void>;
}

function cached(body: string): Response {
  return new Response(body, {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": LIVE_CACHE_CONTROL },
  });
}

const frameOf = (text: string, isGzip: boolean): string | Uint8Array<ArrayBuffer> => (isGzip ? Bun.gzipSync(text) : text);

export function serveEngine({ rail, log, port, now = Date.now, limits: given }: EngineOptions): EngineServer {
  const limits = { ...LIMITS, ...given };
  const viewers = new Set<ServerWebSocket<Viewer>>();
  const viewersByIp = new Map<string, number>();
  const topics = new Map<string, Topic & { viewers: number }>();
  /** Each scope is written out at most once a second, however many ask for it. */
  const snapshots = new Map<string, string>();
  const compactSnapshots = new Map<string, Uint8Array<ArrayBuffer>>();
  const upgraded = new WeakSet<Request>();
  let buffered = 0;
  let refused = 0;

  const provenance = (): LiveHealthReply => {
    const at = now();
    return { at, feed: rail.health(at) };
  };

  const snapshotOf = (scope: LiveScope): string => {
    const key = scopeSearch(scope);
    let body = snapshots.get(key);
    if (body === undefined) snapshots.set(key, (body = JSON.stringify(rail.snapshot(now(), scope))));
    return body;
  };

  const compactSnapshotOf = (topic: string, held: Topic): Uint8Array<ArrayBuffer> => {
    let packed = compactSnapshots.get(topic);
    if (packed === undefined) {
      packed = Bun.gzipSync(JSON.stringify(held.encoder!.snapshot(rail.snapshot(now(), held.scope))));
      compactSnapshots.set(topic, packed);
    }
    return packed;
  };

  const backlog = (): number => {
    let bytes = 0;
    for (const viewer of viewers) bytes += viewer.getBufferedAmount();
    return bytes;
  };

  const isFull = (ip: string): boolean => {
    // The running total only grows between broadcasts, so it is measured again before anyone is turned away.
    if (buffered > limits.bufferedBytes) buffered = backlog();
    return (
      viewers.size >= limits.clients || (viewersByIp.get(ip) ?? 0) >= limits.perIp || buffered > limits.bufferedBytes
    );
  };

  const stream = publicRoute({
    name: "LiveEngine.stream",
    method: "GET",
    path: LIVE_PATHS.stream,
    service: SERVICE,
    query: StreamQuery,
    strictQuery: true,
    handler: ({ request, query }) =>
      Effect.gen(function* () {
        const scope = yield* readScope(query);
        const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
        if (isFull(ip)) {
          refused++;
          return HeraError.toResponse(LiveErrors.make("live_stream_full"), { headers: { [FALLBACK_HEADER]: "poll" } });
        }
        const { frames } = query;
        const isCompact = frames === "gzip-compact";
        const data: Viewer = {
          ip,
          scope,
          isGzip: frames === "gzip" || isCompact,
          isCompact,
          topic: `live${streamSearch(scope, frames)}`,
        };
        if (!server.upgrade(request, { data })) {
          return yield* Effect.fail(HeraError.badRequest("Open this address as a WebSocket"));
        }
        upgraded.add(request);
        return new Response(null, { status: 204 });
      }),
  });

  const snapshot = publicRoute({
    name: "LiveEngine.snapshot",
    method: "GET",
    path: LIVE_PATHS.snapshot,
    service: SERVICE,
    query: LiveQuery,
    strictQuery: true,
    handler: ({ query }) => readScope(query).pipe(Effect.map((scope) => cached(snapshotOf(scope)))),
  });

  const area = publicRoute({
    name: "LiveEngine.area",
    method: "GET",
    path: LIVE_PATHS.area,
    service: SERVICE,
    params: Schema.Struct({ areaId: AreaId }),
    handler: ({ params }) => {
      const schematic = rail.schematic(params.areaId);
      return schematic.nodes.length === 0
        ? Effect.fail(HeraError.notFound("No train has been seen in that signalling area"))
        : Effect.succeed(cached(JSON.stringify({ ...provenance(), schematic } satisfies LiveAreaReply)));
    },
  });

  const train = publicRoute({
    name: "LiveEngine.train",
    method: "GET",
    path: LIVE_PATHS.train,
    service: SERVICE,
    params: Schema.Struct({ id: TrainId }),
    handler: ({ params }) => {
      const detail = rail.train(params.id);
      return detail === null
        ? Effect.fail(HeraError.notFound("No train with that id is being tracked"))
        : Effect.succeed(cached(JSON.stringify({ ...detail, ...provenance() } satisfies LiveTrainReply)));
    },
  });

  const health = publicRoute({
    name: "LiveEngine.health",
    method: "GET",
    path: LIVE_PATHS.health,
    service: SERVICE,
    handler: () => Effect.sync(() => cached(JSON.stringify(provenance()))),
  });

  const dispatch = router([stream, snapshot, area, train, health]);

  const server = Bun.serve<Viewer>({
    port,
    hostname: "0.0.0.0",
    async fetch(request) {
      const reply = await dispatch(request);
      return upgraded.has(request) ? undefined : reply;
    },
    websocket: {
      maxPayloadLength: 1_024,
      backpressureLimit: VIEWER_BACKLOG_BYTES,
      closeOnBackpressureLimit: true,
      open(socket) {
        const { ip, topic, scope, isGzip, isCompact } = socket.data;
        viewers.add(socket);
        viewersByIp.set(ip, (viewersByIp.get(ip) ?? 0) + 1);
        let held = topics.get(topic);
        if (held) held.viewers++;
        else {
          held = { scope, isGzip, isCompact, encoder: isCompact ? createWireEncoder() : null, viewers: 1 };
          topics.set(topic, held);
        }
        socket.send(isCompact ? compactSnapshotOf(topic, held) : frameOf(snapshotOf(scope), isGzip));
        socket.subscribe(topic);
        buffered += socket.getBufferedAmount();
      },
      // Viewers only listen.
      message() {},
      close(socket) {
        const { ip, topic } = socket.data;
        viewers.delete(socket);
        const left = (viewersByIp.get(ip) ?? 1) - 1;
        if (left > 0) viewersByIp.set(ip, left);
        else viewersByIp.delete(ip);
        const held = topics.get(topic);
        if (held && --held.viewers === 0) {
          topics.delete(topic);
          compactSnapshots.delete(topic);
        }
      },
    },
  });

  return {
    url: server.url,
    viewers: () => viewers.size,
    tick: () => {
      const delta = rail.drain(now());
      snapshots.clear();
      compactSnapshots.clear();
      for (const [topic, { scope, isGzip, isCompact, encoder }] of topics) {
        const scoped = scopeDelta(delta, scope);
        const frame = isCompact
          ? Bun.gzipSync(JSON.stringify(encoder!.delta(scoped)))
          : frameOf(JSON.stringify(scoped), isGzip);
        server.publish(topic, frame);
      }
      buffered = backlog();
      if (refused > 0) log.sync.warn("live.streams_refused", { refused, viewers: viewers.size, buffered });
      refused = 0;
    },
    stop: () => server.stop(true),
  };
}
