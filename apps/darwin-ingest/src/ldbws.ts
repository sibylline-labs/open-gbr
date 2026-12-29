import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraHttp } from "@sibylline-labs/hera";
import { type HeraHttpError, RateLimitedError } from "@sibylline-labs/hera/http";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type { BoardQuery } from "./contract.ts";

/**
 * Rail Data Marketplace "Live Departure Board" product (Darwin LDBWS, JSON).
 * Contract: https://realtime.nationalrail.co.uk/LDBWS/static/ldbws.json
 */
const LDBWS_BASE = "https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120";
/** A 20-row board with calling points is well over Hera's 64 KiB default. */
const MAX_BOARD_BYTES = 1024 * 1024;

export const darwinFeedClient = defineClient({
  to: "srn:res:national-rail/service/darwin",
  via: "https",
});

/** LDBWS may omit any optional field or send it as null. */
const nullish = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const CallingPoint = Schema.Struct({
  locationName: nullish(Schema.String),
  crs: nullish(Schema.String),
  st: nullish(Schema.String),
  et: nullish(Schema.String),
  at: nullish(Schema.String),
  isCancelled: nullish(Schema.Boolean),
});
export type LdbwsCallingPoint = typeof CallingPoint.Type;

const Location = Schema.Struct({ locationName: nullish(Schema.String), crs: nullish(Schema.String) });

const Service = Schema.Struct({
  serviceID: nullish(Schema.String),
  operator: nullish(Schema.String),
  operatorCode: nullish(Schema.String),
  origin: nullish(Schema.Array(Location)),
  destination: nullish(Schema.Array(Location)),
  std: nullish(Schema.String),
  etd: nullish(Schema.String),
  platform: nullish(Schema.String),
  isCancelled: nullish(Schema.Boolean),
  filterLocationCancelled: nullish(Schema.Boolean),
  cancelReason: nullish(Schema.String),
  delayReason: nullish(Schema.String),
  subsequentCallingPoints: nullish(Schema.Array(Schema.Struct({ callingPoint: nullish(Schema.Array(CallingPoint)) }))),
});
export type LdbwsService = typeof Service.Type;

export const LdbwsBoard = Schema.Struct({
  generatedAt: Schema.String,
  locationName: Schema.String,
  crs: Schema.String,
  trainServices: nullish(Schema.Array(Service)),
});
export type LdbwsBoard = typeof LdbwsBoard.Type;

/**
 * Drops the vendor's error on purpose: its body can echo the request, API key included, so only the
 * failure class and status go any further.
 */
function toDarwinError(error: HeraHttpError | RateLimitedError): HeraError {
  if (RateLimitedError.is(error)) {
    return HeraError.serviceUnavailable("Live departures are busy, try again shortly", {
      fields: { reason: "RateLimited", retryable: true },
    });
  }
  return HeraError.badGateway("Live departures are unavailable", {
    fields: { reason: error.reason, ...(error.status === undefined ? {} : { upstreamStatus: error.status }) },
  });
}

/** Reads one live departure board, with calling points, from Darwin. */
export const fetchLdbwsBoard = Hera.fn("Darwin.fetchBoard")(function* (
  query: BoardQuery,
  apiKey: Redacted.Redacted<string>,
  fetchImpl?: typeof fetch,
) {
  const params = new URLSearchParams({ numRows: String(query.rows) });
  if (query.to !== undefined) {
    params.set("filterCrs", query.to);
    params.set("filterType", "to");
  }
  const reply = yield* HeraHttp.get(`${LDBWS_BASE}/GetDepBoardWithDetails/${query.crs}?${params}`, {
    headers: { "x-apikey": Redacted.value(apiKey), accept: "application/json" },
    schema: LdbwsBoard,
    maxBytes: MAX_BOARD_BYTES,
    redirect: "refuse",
    fetch: fetchImpl,
  }).pipe(Effect.mapError(toDarwinError));
  return reply.data;
});
