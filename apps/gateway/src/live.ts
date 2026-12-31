import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, resolveRequestId } from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { readJson } from "./mcp-upstream.ts";
import {
  AreaId,
  LIVE_PATHS,
  LiveQuery,
  readScope,
  scopeSearch,
  StreamQuery,
  streamSearch,
  TrainId,
  unreachable,
} from "@open-gbr/live-ingest/contract";

/** The live Worker as the gateway's service binding sees it. HTTP, because a WebSocket cannot travel over RPC. */
export interface LiveIngestBinding {
  fetch(request: Request): Promise<Response>;
}

/** @pragma:obj srn:obj:live/scope-query#raw (entry) */
export type RawLiveQuery = LiveQuery;

export const liveClient = defineClient({
  to: "srn:door:open-gbr-live-ingest/live",
  in: ["srn:obj:live/scope-query#raw"],
});

export const isLivePath = (pathname: string): boolean => pathname.startsWith("/v1/live/");

/** Public train positions, signalling areas and the live stream, passed through to the live Worker. */
export function makeLiveRoutes(getBinding: () => LiveIngestBinding | undefined) {
  const forward = (request: Request, pathAndQuery: string) => {
    const live = getBinding();
    if (live === undefined) return Effect.fail(unreachable());
    return Effect.tryPromise({
      try: () => {
        const onward = new Request(new URL(pathAndQuery, request.url), request);
        // Live rail data is public, so nothing that identifies a visitor's account goes with the request.
        onward.headers.delete("cookie");
        onward.headers.delete("authorization");
        return live.fetch(onward);
      },
      catch: unreachable,
    });
  };

  const stream = Hera.publicRoute({
    name: "Gateway.liveStream",
    method: "GET",
    path: LIVE_PATHS.stream,
    service: "open-gbr-gateway",
    query: StreamQuery,
    strictQuery: true,
    handler: ({ request, query }) =>
      readScope(query).pipe(
        Effect.flatMap((scope) => forward(request, `${LIVE_PATHS.stream}${streamSearch(scope, query.frames)}`)),
      ),
  });

  const snapshot = Hera.publicRoute({
    name: "Gateway.liveSnapshot",
    method: "GET",
    path: LIVE_PATHS.snapshot,
    service: "open-gbr-gateway",
    query: LiveQuery,
    strictQuery: true,
    handler: ({ request, query }) =>
      readScope(query).pipe(Effect.flatMap((scope) => forward(request, `${LIVE_PATHS.snapshot}${scopeSearch(scope)}`))),
  });

  const area = Hera.publicRoute({
    name: "Gateway.liveArea",
    method: "GET",
    path: LIVE_PATHS.area,
    service: "open-gbr-gateway",
    params: Schema.Struct({ areaId: AreaId }),
    handler: ({ request, params }) => forward(request, LIVE_PATHS.area.replace(":areaId", params.areaId)),
  });

  const train = Hera.publicRoute({
    name: "Gateway.liveTrain",
    method: "GET",
    path: LIVE_PATHS.train,
    service: "open-gbr-gateway",
    params: Schema.Struct({ id: TrainId }),
    handler: ({ request, params }) => forward(request, LIVE_PATHS.train.replace(":id", encodeURIComponent(params.id))),
  });

  const health = Hera.publicRoute({
    name: "Gateway.liveHealth",
    method: "GET",
    path: LIVE_PATHS.health,
    service: "open-gbr-gateway",
    handler: ({ request }) => forward(request, LIVE_PATHS.health),
  });

  const router = Hera.router([
    stream,
    snapshot,
    area,
    train,
    health,
  ]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}

/** GET one live path for an MCP tool, answering the parsed JSON. Nothing identifying the caller goes with it. */
export const getLiveJson = Hera.fn("Gateway.Mcp.getLiveJson")(function* (
  getBinding: () => LiveIngestBinding | undefined,
  pathAndQuery: string,
) {
  const live = getBinding();
  if (live === undefined) return yield* unreachable();
  const response = yield* Effect.tryPromise({
    try: () => live.fetch(new Request(new URL(pathAndQuery, "https://open-gbr-live.internal"))),
    catch: unreachable,
  });
  return yield* readJson(response, "live train");
});
