/** What the gateway, this Worker and the engine agree on: paths, the scope query, refusals and caps. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError } from "@sibylline-labs/hera/errors";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { FeedHealth, FrameFormat, LiveTrainDetail, Schematic, snapBox, type LiveScope } from "@open-gbr/live-rail";

export { LiveSnapshot, scopeSearch, streamSearch } from "@open-gbr/live-rail";

export const liveDoor = defineDoor({
  door: "srn:door:open-gbr-live-ingest/live",
  accepts: ["srn:obj:live/scope-query#raw"],
  open: { because: "read-only public rail data, reachable only over a service binding" },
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

/** The name the engine uses for the published timetable. The host answers it from a bucket the container cannot reach. */
export const TIMETABLE_HOST = "timetable.internal";
/** Set in the engine's environment only when there is a timetable to read. */
export const TIMETABLE_ORIGIN_VAR = "TIMETABLE_ORIGIN";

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

export const AreaId = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/u));
export const TrainId = Schema.String.check(Schema.isPattern(/^[\x20-\x7e]{1,80}$/u));

/** At most one of these. None means the whole of Great Britain. */
export const LiveQuery = Schema.Struct({
  area: Schema.optionalKey(AreaId),
  /** `west,south,east,north` in degrees. */
  bbox: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^-?\d{1,3}(\.\d{1,8})?(,-?\d{1,3}(\.\d{1,8})?){3}$/u))),
  train: Schema.optionalKey(TrainId),
});
export type LiveQuery = typeof LiveQuery.Type;

/**
 * `frames=gzip` sends each frame as a binary message holding gzip JSON (`LiveEnvelope`).
 * `frames=gzip-compact` packs the same updates with per-stream place and name tables (`CompactEnvelope`).
 * Between Workers a WebSocket cannot compress by itself.
 */
export const StreamQuery = Schema.Struct({ ...LiveQuery.fields, frames: Schema.optionalKey(FrameFormat) });
export type StreamQuery = typeof StreamQuery.Type;

export const LiveHealthReply = Schema.Struct({ at: Schema.Int, feed: FeedHealth });
export type LiveHealthReply = typeof LiveHealthReply.Type;
export const LiveAreaReply = Schema.Struct({ ...LiveHealthReply.fields, schematic: Schematic });
export type LiveAreaReply = typeof LiveAreaReply.Type;
export const LiveTrainReply = Schema.Struct({ ...LiveTrainDetail.fields, ...LiveHealthReply.fields });
export type LiveTrainReply = typeof LiveTrainReply.Type;

export function readScope(query: LiveQuery): Effect.Effect<LiveScope, HeraError> {
  const { area, bbox, train } = query;
  if ([area, bbox, train].filter((value) => value !== undefined).length > 1) {
    return Effect.fail(HeraError.badRequest("Give at most one of area, bbox and train"));
  }
  if (area !== undefined) return Effect.succeed({ kind: "area", area });
  if (train !== undefined) return Effect.succeed({ kind: "train", id: train });
  if (bbox === undefined) return Effect.succeed({ kind: "gb" });
  const [west, south, east, north] = bbox.split(",").map(Number) as [number, number, number, number];
  const box = snapBox({ west, south, east, north });
  return box === null
    ? Effect.fail(HeraError.badRequest("bbox must be west,south,east,north and overlap Great Britain"))
    : Effect.succeed(box);
}
