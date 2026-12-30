/** Network Rail TRUST train movements (`TRAIN_MVT_ALL_TOC`): activation, cancellation, movement, reinstatement. */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ukDate, ukWallToEpoch } from "../time.ts";
import {
  BlankableEpoch,
  EpochText,
  epochOrNull,
  isRecord,
  parseJson,
  textOrNull,
  type Rejection,
} from "./frame.ts";

const Text = Schema.optional(Schema.NullOr(Schema.String));
/** Two digits of origin area, the headcode, speed class, call code and day of month. */
const TrainId = Schema.String.check(Schema.isPattern(/^[0-9A-Z]{10}$/));
const Stanox = Schema.String.check(Schema.isPattern(/^\d{5}$/));

const Header = Schema.Struct({ msg_type: Schema.String, msg_queue_timestamp: EpochText });

const bodies = {
  "0001": Schema.decodeUnknownResult(
    Schema.Struct({
      train_id: TrainId,
      train_uid: Schema.NonEmptyString,
      origin_dep_timestamp: EpochText,
      sched_origin_stanox: Text,
      tp_origin_stanox: Text,
    }),
  ),
  "0002": Schema.decodeUnknownResult(
    Schema.Struct({
      train_id: TrainId,
      loc_stanox: Text,
      canx_timestamp: BlankableEpoch,
      canx_reason_code: Text,
      canx_type: Schema.Literals(["ON CALL", "AT ORIGIN", "EN ROUTE", "OUT OF PLAN"]),
    }),
  ),
  "0003": Schema.decodeUnknownResult(
    Schema.Struct({
      train_id: TrainId,
      event_type: Schema.Literals(["ARRIVAL", "DEPARTURE"]),
      loc_stanox: Stanox,
      actual_timestamp: EpochText,
      planned_timestamp: BlankableEpoch,
      timetable_variation: Schema.String.check(Schema.isPattern(/^\d{0,4}$/)),
      variation_status: Schema.Literals(["ON TIME", "EARLY", "LATE", "OFF ROUTE"]),
      train_terminated: Schema.Literals(["true", "false"]),
      platform: Text,
    }),
  ),
  "0005": Schema.decodeUnknownResult(Schema.Struct({ train_id: TrainId, loc_stanox: Text })),
};

/** Published types this package does not use. They are counted, not refused. */
const OTHER_TYPES = new Set(["0004", "0006", "0007", "0008"]);

export type TrustMessage = { readonly sentAt: number; readonly trainId: string } & (
  | {
      readonly type: "activation";
      readonly uid: string;
      readonly headcode: string;
      readonly runDate: string;
      readonly originStanox: string | null;
    }
  | {
      readonly type: "cancellation";
      readonly at: number;
      readonly stanox: string | null;
      readonly reasonCode: string | null;
      readonly kind: "ON CALL" | "AT ORIGIN" | "EN ROUTE" | "OUT OF PLAN";
    }
  | {
      readonly type: "movement";
      readonly at: number;
      readonly event: "arrival" | "departure";
      readonly stanox: string;
      readonly plannedAt: number | null;
      /** Minutes late, negative when early, `null` away from the booked route. */
      readonly variationMinutes: number | null;
      readonly terminated: boolean;
      readonly platform: string | null;
    }
  | { readonly type: "reinstatement"; readonly stanox: string | null }
);

export interface TrustBatch {
  readonly messages: readonly TrustMessage[];
  readonly rejected: readonly Rejection[];
  /** Well-formed messages of types that are not used here. */
  readonly ignored: number;
}

/** TRUST writes these fields as UK wall-clock time, so they run an hour ahead in summer. */
const corrected = (stamp: string | number | null | undefined): number | null => {
  const value = epochOrNull(stamp);
  return value === null ? null : ukWallToEpoch(value);
};

function readItem(item: unknown): TrustMessage | Rejection | "ignored" {
  const header = Schema.decodeUnknownResult(Header)(isRecord(item) ? item["header"] : undefined);
  if (!isRecord(item) || Result.isFailure(header)) {
    return { feed: "trust", message: "header", reason: "unknown-message" };
  }
  const type = header.success.msg_type;
  const sentAt = Number(header.success.msg_queue_timestamp);
  const refused: Rejection = { feed: "trust", message: type, reason: "invalid-field" };
  switch (type) {
    case "0001": {
      const read = bodies[type](item["body"]);
      if (Result.isFailure(read)) return refused;
      const body = read.success;
      return {
        type: "activation",
        sentAt,
        trainId: body.train_id,
        uid: body.train_uid.trim(),
        headcode: body.train_id.slice(2, 6),
        // This stamp is true UTC, and the date field beside it is wrong for some summer trains.
        runDate: ukDate(Number(body.origin_dep_timestamp)),
        originStanox: textOrNull(body.tp_origin_stanox) ?? textOrNull(body.sched_origin_stanox),
      };
    }
    case "0002": {
      const read = bodies[type](item["body"]);
      if (Result.isFailure(read)) return refused;
      const body = read.success;
      return {
        type: "cancellation",
        sentAt,
        trainId: body.train_id,
        at: corrected(body.canx_timestamp) ?? sentAt,
        stanox: textOrNull(body.loc_stanox),
        reasonCode: textOrNull(body.canx_reason_code),
        kind: body.canx_type,
      };
    }
    case "0003": {
      const read = bodies[type](item["body"]);
      if (Result.isFailure(read)) return refused;
      const body = read.success;
      const minutes = Number(body.timetable_variation);
      return {
        type: "movement",
        sentAt,
        trainId: body.train_id,
        at: ukWallToEpoch(Number(body.actual_timestamp)),
        event: body.event_type === "ARRIVAL" ? "arrival" : "departure",
        stanox: body.loc_stanox,
        plannedAt: corrected(body.planned_timestamp),
        variationMinutes:
          body.variation_status === "OFF ROUTE" ? null : body.variation_status === "EARLY" ? 0 - minutes : minutes,
        terminated: body.train_terminated === "true",
        platform: textOrNull(body.platform),
      };
    }
    case "0005": {
      const read = bodies[type](item["body"]);
      if (Result.isFailure(read)) return refused;
      return {
        type: "reinstatement",
        sentAt,
        trainId: read.success.train_id,
        stanox: textOrNull(read.success.loc_stanox),
      };
    }
    default:
      return OTHER_TYPES.has(type) ? "ignored" : { feed: "trust", message: "unknown", reason: "unknown-message" };
  }
}

/** Reads one frame, which is a list of messages and may be empty. */
export function decodeTrust(payload: unknown): TrustBatch {
  const parsed = parseJson(payload);
  if (!parsed.ok) {
    return { messages: [], rejected: [{ feed: "trust", message: "frame", reason: "not-json" }], ignored: 0 };
  }
  const messages: TrustMessage[] = [];
  const rejected: Rejection[] = [];
  let ignored = 0;
  for (const item of Array.isArray(parsed.value) ? parsed.value : [parsed.value]) {
    const read = readItem(item);
    if (read === "ignored") ignored++;
    else if ("reason" in read) rejected.push(read);
    else messages.push(read);
  }
  return { messages, rejected, ignored };
}
