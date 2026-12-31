import * as Schema from "effect/Schema";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import {
  calculateDelayRepay,
  CrsCode,
  type DelayRepayResult,
  type DelayRepayScheme,
  type Pence,
} from "@open-gbr/rail-core";

/** What the caller asks a departure board for. `to` keeps only services calling at that station. */
export const BoardQuery = Schema.Struct({
  crs: CrsCode,
  to: Schema.optionalKey(CrsCode),
  rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
});
export type BoardQuery = typeof BoardQuery.Type;

/**
 * `live` is running information from a live feed. `published-timetable` is the scheduled timetable
 * alone, with no running information. `fixture` is invented for offline development, never a real train.
 */
export const FeedSource = Schema.Literals(["live", "published-timetable", "fixture"]);
export type FeedSource = typeof FeedSource.Type;

/**
 * Delay Repay is owed on the delay at the passenger's destination. `arrival` is that figure;
 * `departure` stands in when Darwin has no estimate for the destination.
 */
export const DelayBasis = Schema.Literals(["arrival", "departure"]);

export const Delay = Schema.Struct({
  minutes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  basis: DelayBasis,
});
export type Delay = typeof Delay.Type;

export interface DepartureService {
  readonly serviceId: string;
  readonly operator: string | null;
  readonly operatorCode: string | null;
  readonly origin: string | null;
  readonly destination: string | null;
  /** Station the arrival delay is measured at: the requested `to`, else the last calling point. */
  readonly alightingCrs: string | null;
  /** Non-cancelled subsequent calling points on the service (used to match intermediate passenger journeys). */
  readonly callingCrs?: ReadonlyArray<string>;
  readonly platform: string | null;
  readonly scheduledDeparture: string;
  /** Darwin's own text: a time, `On time`, `Delayed` or `Cancelled`. */
  readonly expectedDeparture: string | null;
  readonly cancelled: boolean;
  /** `null` when Darwin gives no usable estimate or the service is cancelled. */
  readonly delay: Delay | null;
  /** Darwin's published reason for the delay or cancellation. */
  readonly reason: string | null;
}

export interface DepartureBoard {
  readonly source: FeedSource;
  readonly attribution: string;
  readonly generatedAt: string;
  readonly crs: string;
  readonly stationName: string;
  readonly services: ReadonlyArray<DepartureService>;
}

/** A delay long enough for Delay Repay, as it travels on the `rail-events` queue. */
export const DarwinDelayEvent = Schema.Struct({
  type: Schema.Literal("darwin.delay"),
  version: Schema.Literal(1),
  /** Stable while a service stays in one compensation band, so consumers can drop repeats. */
  eventId: Schema.NonEmptyString,
  source: FeedSource,
  observedAt: Schema.NonEmptyString,
  serviceId: Schema.NonEmptyString,
  operatorCode: Schema.NullOr(Schema.String),
  boardingCrs: CrsCode,
  alightingCrs: Schema.NullOr(CrsCode),
  callingCrs: Schema.optionalKey(Schema.Array(CrsCode)),
  scheduledDeparture: Schema.NonEmptyString,
  delay: Delay,
});
export type DarwinDelayEvent = typeof DarwinDelayEvent.Type;

export interface DelayRepayTicket {
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
}

/** Applies the Delay Repay bands to one observed delay. Integer pence throughout. */
export function assessDelayRepay(delay: Delay, ticket: DelayRepayTicket): DelayRepayResult {
  return calculateDelayRepay({ delayMinutes: delay.minutes, ...ticket });
}

/** RPC surface of `DarwinEntrypoint`, as a caller's service binding sees it. */
export interface DarwinBoardBinding {
  board(query: BoardQuery, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<DepartureBoard>>;
}
