import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Hera, HeraCache, HeraConfig, HeraError } from "@sibylline-labs/hera";
import { getGbStation } from "@open-gbr/rail-core";
import { toDepartureBoard } from "./board.ts";
import { BoardQuery } from "./contract.ts";
import { FIXTURE_CRS, fixtureBoard } from "./fixture.ts";
import { fetchLdbwsBoard } from "./ldbws.ts";
import { sampleBoard } from "./sample.ts";

/** Public traffic for one board costs at most one Darwin call per isolate in this window. */
const BOARD_TTL_MS = 30_000;
const FAILURE_TTL_MS = 5_000;

export interface DarwinSourceEnv {
  readonly RDM_DARWIN_API_KEY?: string;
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

/** Builds the board reader for one Worker environment. */
export function makeBoardSource(env: DarwinSourceEnv, fetchImpl?: typeof fetch) {
  const live = HeraCache.make({
    ttlMs: BOARD_TTL_MS,
    negativeTtlMs: FAILURE_TTL_MS,
    maxEntries: 500,
    lookup: Hera.fn("Darwin.lookupBoard")(function* (cacheKey: string) {
      const query = Schema.decodeUnknownSync(BoardQuery)(JSON.parse(cacheKey));
      const apiKey = yield* readApiKey(env);
      if (apiKey === null) return yield* readOfflineBoard(query);
      return toDepartureBoard(yield* fetchLdbwsBoard(query, apiKey, fetchImpl), "live", query.to);
    }),
  });
  return (query: BoardQuery) => live.get(JSON.stringify({ crs: query.crs, to: query.to, rows: query.rows }));
}
export type BoardSource = ReturnType<typeof makeBoardSource>;
