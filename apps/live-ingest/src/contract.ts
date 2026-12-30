/** What the gateway, this Worker and the engine agree on: paths, the scope query, refusals and caps. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError } from "@sibylline-labs/hera/errors";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { FeedHealth, LiveTrainDetail, Schematic, type LiveScope } from "@open-gbr/live-rail";

export const liveDoor = defineDoor({
  door: "srn:door:open-gbr-live-ingest/live",
  accepts: ["srn:obj:live/scope-query#raw"],
  open: { because: "read-only public rail data, reachable only over the gateway's service binding" },
});

export const LIVE_PATHS = {
  stream: "/v1/live/stream",
  snapshot: "/v1/live/snapshot",
  health: "/v1/live/health",
  area: "/v1/live/areas/:areaId",
  train: "/v1/live/trains/:id",
} as const;

/** Where the engine listens inside its container. */
export const ENGINE_PORT = 8080;

export const MAX_WS_CLIENTS = 2_000;
export const MAX_WS_PER_IP = 10;
/** The stream sends one frame a second and a poller comes back every three, so three is never the older of the two. */
export const LIVE_CACHE_CONTROL = "public, s-maxage=3";
/** Set on a refused stream. The client reads the edge-cached snapshot every three seconds instead. */
export const FALLBACK_HEADER = "x-live-fallback";

/** Each holds one feed supplier's settings as JSON. With none set, the engine runs the labelled replay. */
export const FEED_SECRETS = ["RDM_KAFKA_DARWIN", "RDM_KAFKA_TD", "RDM_KAFKA_TRUST", "NROD_STOMP"] as const;

export const LiveErrors = HeraError.codes("open-gbr-live-ingest", {
  live_ingest_disabled: { status: 503, publicMessage: "Live train running is switched off" },
  live_ingest_starting: { status: 503, publicMessage: "Live train running is starting. Try again shortly" },
  live_stream_full: { status: 429, publicMessage: "Too many live connections. Poll the snapshot every 3 seconds" },
});

/** The service, or the engine behind it, did not answer. Hera owns the `*_unavailable` codes. */
export const unreachable = (): HeraError =>
  new HeraError({
    code: "live_ingest_unavailable",
    httpStatus: 503,
    publicMessage: "Live train running cannot be reached",
    retryAfter: 5,
  });

export const AreaId = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/));
export const TrainId = Schema.String.check(Schema.isPattern(/^[\x20-\x7e]{1,80}$/));

/** At most one of these. None means the whole of Great Britain. */
export const LiveQuery = Schema.Struct({
  area: Schema.optionalKey(AreaId),
  /** `west,south,east,north` in degrees. */
  bbox: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^-?\d{1,3}(\.\d{1,8})?(,-?\d{1,3}(\.\d{1,8})?){3}$/))),
  train: Schema.optionalKey(TrainId),
});
export type LiveQuery = typeof LiveQuery.Type;

export const LiveHealthReply = Schema.Struct({ at: Schema.Int, feed: FeedHealth });
export type LiveHealthReply = typeof LiveHealthReply.Type;
export const LiveAreaReply = Schema.Struct({ ...LiveHealthReply.fields, schematic: Schematic });
export type LiveAreaReply = typeof LiveAreaReply.Type;
export const LiveTrainReply = Schema.Struct({ ...LiveTrainDetail.fields, ...LiveHealthReply.fields });
export type LiveTrainReply = typeof LiveTrainReply.Type;

const GRID_DEGREES = 0.5;
const GB = { west: -8.5, south: 49.5, east: 2, north: 61 };
const down = (degrees: number): number => Math.floor(degrees / GRID_DEGREES) * GRID_DEGREES;
const up = (degrees: number): number => Math.ceil(degrees / GRID_DEGREES) * GRID_DEGREES;

/** Grows a map view to a half-degree grid inside Great Britain, so viewers close together share one cached answer. */
function snapBox(text: string): LiveScope | null {
  const [west, south, east, north] = text.split(",").map(Number) as [number, number, number, number];
  if (west >= east || south >= north) return null;
  if (east <= GB.west || west >= GB.east || north <= GB.south || south >= GB.north) return null;
  return {
    kind: "bbox",
    west: Math.max(GB.west, down(west)),
    south: Math.max(GB.south, down(south)),
    east: Math.min(GB.east, up(east)),
    north: Math.min(GB.north, up(north)),
  };
}

export function readScope(query: LiveQuery): Effect.Effect<LiveScope, HeraError> {
  const { area, bbox, train } = query;
  if ([area, bbox, train].filter((value) => value !== undefined).length > 1) {
    return Effect.fail(HeraError.badRequest("Give at most one of area, bbox and train"));
  }
  if (area !== undefined) return Effect.succeed({ kind: "area", area });
  if (train !== undefined) return Effect.succeed({ kind: "train", id: train });
  if (bbox === undefined) return Effect.succeed({ kind: "gb" });
  const box = snapBox(bbox);
  return box === null
    ? Effect.fail(HeraError.badRequest("bbox must be west,south,east,north and overlap Great Britain"))
    : Effect.succeed(box);
}

/** The one spelling of a scope, used as the query string, the cache key and the broadcast topic. */
export function scopeSearch(scope: LiveScope): string {
  switch (scope.kind) {
    case "gb":
      return "";
    case "area":
      return `?area=${scope.area}`;
    case "train":
      return `?train=${encodeURIComponent(scope.id)}`;
    case "bbox":
      return `?bbox=${scope.west},${scope.south},${scope.east},${scope.north}`;
  }
}
