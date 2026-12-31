import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Hera, HeraCache, HeraConfig, HeraError } from "@sibylline-labs/hera";
import {
  createStationTimetablePlanner,
  getGbStation,
  r2StationTimetableStore,
  type R2BinaryBucketLike,
  type StationTimetablePlanner,
} from "@open-gbr/rail-core";
import { FUSED_ATTRIBUTION, PUBLISHED_ATTRIBUTION, toDepartureBoard } from "./board.ts";
import { BoardQuery } from "./contract.ts";
import { FIXTURE_CRS, fixtureBoard } from "./fixture.ts";
import { fetchLdbwsBoard } from "./ldbws.ts";
import { type LiveIngestBinding, makeLiveReader } from "./live.ts";
import { londonNow, sampleBoard } from "./sample.ts";
import { LOOKBACK_MINUTES, toTimetableBoard } from "./timetable.ts";

/** Public traffic for one board costs at most one Darwin call per isolate in this window. */
const BOARD_TTL_MS = 30_000;
const FAILURE_TTL_MS = 5_000;
/** Trains past their booked time that may still be on the board, fetched beyond the rows asked for. */
const MAX_LOOKBACK_TRAINS = 20;

export interface DarwinSourceEnv {
  readonly RDM_DARWIN_API_KEY?: string;
  /** Published National Rail timetable shards. Bound: boards are real, never invented. */
  readonly TIMETABLE_R2?: R2BinaryBucketLike;
  readonly TIMETABLE_PREFIX?: string;
  /** Live Network Rail running, overlaid on the published timetable. */
  readonly LIVE_INGEST?: LiveIngestBinding;
}

const readOfflineBoard = Hera.fn("Darwin.readFixture")(function* (query: BoardQuery) {
  if (query.crs === FIXTURE_CRS) {
    const board = fixtureBoard(query);
    if (board.trainServices?.length) return toDepartureBoard(board, "fixture", query.to);
  }
  const station = getGbStation(query.crs);
  if (station === undefined) return yield* HeraError.notFound("No Great Britain station has that CRS code");
  return toDepartureBoard(yield* sampleBoard(station, query), "fixture", query.to);
});

const readSecret = Hera.fn("Darwin.readApiKey")(function* () {
  return yield* HeraConfig.secret("RDM_DARWIN_API_KEY", Schema.NonEmptyString);
});

/** `null` when no key is set. A key that is set but malformed is an error, never a quiet fixture. */
const readApiKey = (env: DarwinSourceEnv): Effect.Effect<Redacted.Redacted<string> | null, HeraError> =>
  readSecret().pipe(
    Effect.catch((error) =>
      error.status === "unconfigured" ? Effect.succeed(null) : Effect.fail(HeraError.fromConfigError(error)),
    ),
    Effect.provide(HeraConfig.layer({ RDM_DARWIN_API_KEY: env.RDM_DARWIN_API_KEY })),
  );

/** Board from the published timetable, with live running laid over it when the live feed is fresh. */
const readTimetableBoard = (
  planner: StationTimetablePlanner,
  readLive: (() => Promise<import("@open-gbr/live-rail").LiveSnapshot | null>) | null,
) =>
  Hera.fn("Darwin.readTimetable")(function* (query: BoardQuery) {
    const station = getGbStation(query.crs);
    if (station === undefined) return yield* HeraError.notFound("No Great Britain station has that CRS code");
    // A bucket that has never been given a timetable (an empty local store) is not a published one.
    if ((yield* planner.getManifest()) === null) return yield* readOfflineBoard(query);
    const epochMs = yield* Clock.currentTimeMillis;
    const now = londonNow(epochMs);
    const result = yield* planner.departures({
      crs: station.crs,
      date: now.date,
      fromMinute: Math.max(0, now.minutes - LOOKBACK_MINUTES),
      limit: query.rows + MAX_LOOKBACK_TRAINS,
      to: query.to,
    });
    if (result === null) {
      return yield* HeraError.serviceUnavailable("The published timetable does not cover today");
    }
    const snapshot = readLive === null ? null : yield* Effect.promise(readLive);
    const board = toTimetableBoard(result.departures, station, now, new Date(epochMs).toISOString(), snapshot, query.rows);
    return snapshot === null
      ? toDepartureBoard(board, "published-timetable", query.to, PUBLISHED_ATTRIBUTION)
      : toDepartureBoard(board, "live", query.to, FUSED_ATTRIBUTION);
  });

/** Builds the board reader for one Worker environment. */
export function makeBoardSource(env: DarwinSourceEnv, fetchImpl?: typeof fetch) {
  const timetable =
    env.TIMETABLE_R2 === undefined
      ? null
      : readTimetableBoard(
          createStationTimetablePlanner(r2StationTimetableStore(env.TIMETABLE_R2, env.TIMETABLE_PREFIX)),
          env.LIVE_INGEST === undefined ? null : makeLiveReader(env.LIVE_INGEST),
        );
  const live = HeraCache.make({
    ttlMs: BOARD_TTL_MS,
    negativeTtlMs: FAILURE_TTL_MS,
    maxEntries: 500,
    lookup: Hera.fn("Darwin.lookupBoard")(function* (cacheKey: string) {
      const query = Schema.decodeUnknownSync(BoardQuery)(JSON.parse(cacheKey));
      const apiKey = yield* readApiKey(env);
      if (apiKey === null) return timetable === null ? yield* readOfflineBoard(query) : yield* timetable(query);
      return toDepartureBoard(yield* fetchLdbwsBoard(query, apiKey, fetchImpl), "live", query.to);
    }),
  });
  return (query: BoardQuery) => live.get(JSON.stringify({ crs: query.crs, to: query.to, rows: query.rows }));
}
export type BoardSource = ReturnType<typeof makeBoardSource>;
