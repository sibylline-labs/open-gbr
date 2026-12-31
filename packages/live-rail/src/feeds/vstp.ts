/**
 * Network Rail VSTP messages (`VSTP_ALL`): schedules made within two days of running, which the daily timetable does
 * not have. Each frame holds one. Times are UK clocks written `HHMMSS`, and a blank field is a run of spaces.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { clockNear, clockOn } from "../time.ts";
import type { DarwinCall } from "./darwin.ts";
import { isRecord, parseJson, textOrNull, type Rejection } from "./frame.ts";

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const Clock = Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(/^(\s*|([01]\d|2[0-3])[0-5]\d[0-5]\d)$/))));

const Location = Schema.Struct({
  scheduled_arrival_time: Clock,
  scheduled_departure_time: Clock,
  scheduled_pass_time: Clock,
  public_arrival_time: Clock,
  public_departure_time: Clock,
  location: Schema.Struct({
    tiploc: Schema.Struct({ tiploc_id: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2,8}\s*$/)) }),
  }),
});

const key = { CIF_train_uid: Schema.String.check(Schema.isPattern(/\S/)), schedule_start_date: Day };
const readKind = Schema.decodeUnknownResult(
  Schema.Struct({ ...key, transaction_type: Schema.Literals(["Create", "Delete"]), CIF_stp_indicator: Text }),
);
const readSchedule = Schema.decodeUnknownResult(
  Schema.Struct({
    ...key,
    schedule_end_date: Day,
    schedule_days_runs: Schema.String.check(Schema.isPattern(/^[01]{7}$/)),
    schedule_segment: Schema.NonEmptyArray(
      Schema.Struct({ atoc_code: Text, CIF_train_category: Text, schedule_location: Schema.NonEmptyArray(Location) }),
    ),
  }),
);

export interface VstpSchedule {
  readonly uid: string;
  readonly firstDay: string;
  readonly lastDay: string;
  /** Seven digits from Monday, `1` for a day it runs. */
  readonly days: string;
  readonly operator: string | null;
  readonly isPassenger: boolean;
  /** Clocks as `HH:MM:SS`, `null` where the train is not booked to do that. */
  readonly stops: readonly {
    readonly tiploc: string;
    readonly arrives: string | null;
    readonly departs: string | null;
    readonly passes: string | null;
    readonly publicArrives: string | null;
    readonly publicDeparts: string | null;
  }[];
}

export type VstpMessage =
  | { readonly type: "schedule"; readonly schedule: VstpSchedule }
  | { readonly type: "withdrawal"; readonly uid: string; readonly firstDay: string };

function clockOrNull(digits: string | null | undefined): string | null {
  return textOrNull(digits)?.replace(/^(..)(..)(..)$/, "$1:$2:$3") ?? null;
}

/** Midnight in a public time means that there is none. */
function publicClock(digits: string | null | undefined): string | null {
  const clock = clockOrNull(digits);
  return clock === "00:00:00" ? null : clock;
}

/** Reads one frame. */
export function decodeVstp(payload: unknown): { readonly message: VstpMessage } | { readonly rejected: Rejection } {
  const parsed = parseJson(payload);
  if (!parsed.ok) return { rejected: { feed: "vstp", message: "frame", reason: "not-json" } };
  const body = isRecord(parsed.value) ? parsed.value["VSTPCIFMsgV1"] : undefined;
  if (!isRecord(body)) return { rejected: { feed: "vstp", message: "unknown", reason: "unknown-message" } };
  const refused = { rejected: { feed: "vstp", message: "schedule", reason: "invalid-field" } } as const;

  const kind = readKind(body["schedule"]);
  if (Result.isFailure(kind)) return refused;
  const { CIF_train_uid, schedule_start_date: firstDay, transaction_type, CIF_stp_indicator } = kind.success;
  const uid = CIF_train_uid.trim();
  // `C` is a new record that says a schedule does not run.
  if (transaction_type === "Delete" || CIF_stp_indicator === "C") return { message: { type: "withdrawal", uid, firstDay } };

  const read = readSchedule(body["schedule"]);
  if (Result.isFailure(read)) return refused;
  const { schedule_end_date: lastDay, schedule_days_runs: days, schedule_segment } = read.success;
  const [segment] = schedule_segment;
  return {
    message: {
      type: "schedule",
      schedule: {
        uid,
        firstDay,
        lastDay,
        days,
        operator: textOrNull(segment.atoc_code),
        // Passenger categories start with O for ordinary and X for express.
        isPassenger: /^[OX]/.test(segment.CIF_train_category ?? ""),
        stops: segment.schedule_location.map((stop) => ({
          tiploc: stop.location.tiploc.tiploc_id.trim(),
          arrives: clockOrNull(stop.scheduled_arrival_time),
          departs: clockOrNull(stop.scheduled_departure_time),
          passes: clockOrNull(stop.scheduled_pass_time),
          publicArrives: publicClock(stop.public_arrival_time),
          publicDeparts: publicClock(stop.public_departure_time),
        })),
      },
    },
  };
}

export function runsOn({ firstDay, lastDay, days }: VstpSchedule, day: string): boolean {
  const weekday = (new Date(Date.parse(day)).getUTCDay() + 6) % 7;
  return day >= firstDay && day <= lastDay && days[weekday] === "1";
}

/** The schedule's calls on one day. A train may run past midnight, so each clock is read near the one before it. */
export function callsOn({ stops }: VstpSchedule, day: string): readonly DarwinCall[] {
  let last: number | null = null;
  const next = (clock: string | null): number | null => {
    if (clock === null) return null;
    last = last === null ? clockOn(day, clock) : clockNear(last, clock);
    return last;
  };
  const near = (clock: string | null, booked: number | null): number | null =>
    clock === null ? null : clockNear(booked ?? last ?? clockOn(day, clock), clock);
  return stops.map((stop) => {
    const [arrives, passes, departs] = [next(stop.arrives), next(stop.passes), next(stop.departs)];
    return {
      key: `${stop.tiploc}|${stop.arrives ?? ""}|${stop.departs ?? ""}|${stop.passes ?? ""}`,
      tiploc: stop.tiploc,
      isPublic: stop.publicArrives !== null || stop.publicDeparts !== null,
      arrives,
      departs,
      passes,
      publicArrives: near(stop.publicArrives, arrives),
      publicDeparts: near(stop.publicDeparts, departs),
      cancelled: false,
      formationId: null,
    };
  });
}
