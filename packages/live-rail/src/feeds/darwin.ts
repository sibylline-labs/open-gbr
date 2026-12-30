/**
 * Darwin Push Port v18 updates (`RSPS5051`) in the JSON form the Rail Data Marketplace publishes.
 * That form is converted from XML: attributes become keys, element text sits under `""`, and a list
 * of one collapses to its only item.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { clockNear, clockOn } from "../time.ts";
import { isRecord, parseJson, type Rejection } from "./frame.ts";

const Rid = Schema.String.check(Schema.isPattern(/^\d{14,16}$/));
const Tiploc = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2,8}$/));
const Clock = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/));
const IsoDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const Flag = Schema.Union([Schema.Boolean, Schema.Literals(["true", "false"])]);
const isTrue = (flag: typeof Flag.Type | undefined): boolean => flag === true || flag === "true";

/** An element that holds text, with or without attributes beside it. */
const ElementText = Schema.Union([Schema.String, Schema.Struct({ "": Schema.String })]);
const textOf = (element: typeof ElementText.Type | undefined): string | null => {
  const text = (typeof element === "string" ? element : element?.[""])?.trim();
  return text ? text : null;
};

const list = <S extends Schema.Constraint>(item: S) => Schema.optional(Schema.ArrayEnsure(item));

const callTimes = {
  tpl: Tiploc,
  wta: Schema.optional(Clock),
  wtd: Schema.optional(Clock),
  wtp: Schema.optional(Clock),
  pta: Schema.optional(Clock),
  ptd: Schema.optional(Clock),
};

const ScheduleLocation = Schema.Struct({ ...callTimes, can: Schema.optional(Flag), fid: Schema.optional(Schema.String) });

const Schedule = Schema.Struct({
  rid: Rid,
  uid: Schema.String,
  trainId: Schema.String,
  ssd: IsoDay,
  toc: Schema.optional(Schema.String),
  isPassengerSvc: Schema.optional(Flag),
  isActive: Schema.optional(Flag),
  deleted: Schema.optional(Flag),
  cancelReason: Schema.optional(ElementText),
  OR: list(ScheduleLocation),
  OPOR: list(ScheduleLocation),
  IP: list(ScheduleLocation),
  OPIP: list(ScheduleLocation),
  PP: list(ScheduleLocation),
  DT: list(ScheduleLocation),
  OPDT: list(ScheduleLocation),
});

const Movement = Schema.optional(
  Schema.Struct({ et: Schema.optional(Clock), at: Schema.optional(Clock), delayed: Schema.optional(Flag) }),
);
const Platform = Schema.Union([
  Schema.String,
  Schema.Struct({ "": Schema.optional(Schema.String), platsup: Schema.optional(Flag) }),
]);
const Forecast = Schema.Struct({
  rid: Rid,
  LateReason: Schema.optional(ElementText),
  Location: list(
    Schema.Struct({
      ...callTimes,
      arr: Movement,
      dep: Movement,
      pass: Movement,
      plat: Schema.optional(Platform),
      suppr: Schema.optional(ElementText),
    }),
  ),
});

const Coach = Schema.Struct({
  coachNumber: Schema.String,
  coachClass: Schema.optional(Schema.String),
  toilet: Schema.optional(ElementText),
});
const Formations = Schema.Struct({
  rid: Rid,
  formation: list(
    Schema.Struct({ fid: Schema.String, coaches: Schema.optional(Schema.Struct({ coach: list(Coach) })) }),
  ),
});
const Percent = Schema.String.check(Schema.isPattern(/^(\d{1,2}|100)$/));
const Loading = Schema.Struct({
  ...callTimes,
  rid: Rid,
  fid: Schema.String,
  loading: list(Schema.Struct({ coachNumber: Schema.String, "": Percent })),
});

const StationMessageElement = Schema.Struct({
  id: Schema.Union([Schema.String, Schema.Int]),
  cat: Schema.String,
  sev: Schema.Union([Schema.Literals(["0", "1", "2", "3"]), Schema.Literals([0, 1, 2, 3])]),
  suppress: Schema.optional(Flag),
  Station: list(Schema.Struct({ crs: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)) })),
  Msg: Schema.optional(Schema.Unknown),
});

const Deactivated = Schema.Struct({ rid: Rid });

const Envelope = Schema.Struct({ ts: Schema.String, uR: Schema.optional(Schema.Unknown), sR: Schema.optional(Schema.Unknown) });

const read = {
  schedule: Schema.decodeUnknownResult(Schedule),
  TS: Schema.decodeUnknownResult(Forecast),
  scheduleFormations: Schema.decodeUnknownResult(Formations),
  formationLoading: Schema.decodeUnknownResult(Loading),
  OW: Schema.decodeUnknownResult(StationMessageElement),
  deactivated: Schema.decodeUnknownResult(Deactivated),
  envelope: Schema.decodeUnknownResult(Envelope),
};

/** One booked location. Times are epoch milliseconds, `null` where the train is not booked to do that. */
export interface DarwinCall {
  readonly key: string;
  readonly tiploc: string;
  /** Passengers may board or alight. */
  readonly isPublic: boolean;
  readonly arrives: number | null;
  readonly departs: number | null;
  readonly passes: number | null;
  readonly publicArrives: number | null;
  readonly publicDeparts: number | null;
  readonly cancelled: boolean;
  readonly formationId: string | null;
}

export interface DarwinSchedule {
  readonly rid: string;
  readonly uid: string;
  readonly headcode: string;
  readonly runDate: string;
  readonly operator: string | null;
  readonly isPassenger: boolean;
  readonly isActive: boolean;
  readonly cancelReason: string | null;
  /** In journey order. */
  readonly calls: readonly DarwinCall[];
}

export interface DarwinMovement {
  readonly clock: string | null;
  readonly isActual: boolean;
  /** Darwin knows the train is late but not by how much. */
  readonly isDelayUnknown: boolean;
}

export interface DarwinForecast {
  readonly rid: string;
  readonly lateReason: string | null;
  readonly calls: readonly {
    readonly key: string;
    readonly arrival: DarwinMovement | null;
    readonly departure: DarwinMovement | null;
    readonly pass: DarwinMovement | null;
    /** `null` when unknown or withheld from the public. */
    readonly platform: string | null;
  }[];
}

export interface DarwinCoach {
  readonly coach: string;
  readonly travelClass: string | null;
  readonly toilet: string | null;
}

export interface DarwinFormations {
  readonly rid: string;
  readonly formations: readonly { readonly id: string; readonly coaches: readonly DarwinCoach[] }[];
}

export interface DarwinLoading {
  readonly rid: string;
  readonly key: string;
  readonly formationId: string;
  /** Percent full by coach. Empty when the operator withdrew the figures. */
  readonly percentByCoach: ReadonlyMap<string, number>;
}

export interface DarwinStationMessage {
  readonly id: string;
  readonly category: string;
  readonly severity: 0 | 1 | 2 | 3;
  readonly suppressesBoard: boolean;
  /** Empty means the message is no longer shown anywhere. */
  readonly stations: readonly string[];
  readonly text: string;
}

export interface DarwinUpdate {
  readonly sentAt: number;
  /** `PushPortSequence`, `null` when the transport did not carry one. */
  readonly sequence: number | null;
  readonly schedules: readonly DarwinSchedule[];
  readonly forecasts: readonly DarwinForecast[];
  readonly formations: readonly DarwinFormations[];
  readonly loadings: readonly DarwinLoading[];
  readonly stationMessages: readonly DarwinStationMessage[];
  readonly deactivated: readonly string[];
}

export interface DarwinBatch {
  readonly update: DarwinUpdate | null;
  readonly rejected: readonly Rejection[];
}

/** A train can call twice at one place, so a call is known by its place and its working times. */
function callKey(call: { tpl: string; wta?: string | undefined; wtd?: string | undefined; wtp?: string | undefined }): string {
  return `${call.tpl}|${call.wta ?? ""}|${call.wtd ?? ""}|${call.wtp ?? ""}`;
}

function toSchedule(raw: typeof Schedule.Type): DarwinSchedule | null {
  const origin = raw.OR?.[0] ?? raw.OPOR?.[0];
  const start = origin?.wtd ?? origin?.wta ?? origin?.wtp;
  if (start === undefined) return null;
  const startsAt = clockOn(raw.ssd, start);
  const near = (clock: string | undefined, reference = startsAt): number | null =>
    clock === undefined ? null : clockNear(reference, clock);

  const calls = ([raw.OR, raw.IP, raw.DT, raw.OPOR, raw.OPIP, raw.OPDT, raw.PP] as const)
    .flatMap((group, i) => (group ?? []).map((call) => ({ call, isPublic: i < 3 })))
    .map(({ call, isPublic }) => {
      const arrives = near(call.wta);
      const departs = near(call.wtd);
      const passes = near(call.wtp);
      const at = arrives ?? departs ?? passes ?? startsAt;
      return {
        order: at,
        key: callKey(call),
        tiploc: call.tpl,
        isPublic,
        arrives,
        departs,
        passes,
        publicArrives: near(call.pta, at),
        publicDeparts: near(call.ptd, at),
        cancelled: isTrue(call.can),
        formationId: call.fid ?? null,
      };
    })
    // The feed groups calls by kind, so journey order comes back from the working times.
    .toSorted((a, b) => a.order - b.order)
    .map(({ order: _order, ...call }) => call);

  return {
    rid: raw.rid,
    uid: raw.uid.trim(),
    headcode: raw.trainId,
    runDate: raw.ssd,
    operator: raw.toc ?? null,
    isPassenger: raw.isPassengerSvc === undefined || isTrue(raw.isPassengerSvc),
    isActive: (raw.isActive === undefined || isTrue(raw.isActive)) && !isTrue(raw.deleted),
    cancelReason: textOf(raw.cancelReason),
    calls,
  };
}

function toMovement(raw: typeof Movement.Type): DarwinMovement | null {
  if (raw === undefined) return null;
  const clock = raw.at ?? raw.et ?? null;
  const isDelayUnknown = isTrue(raw.delayed);
  return clock === null && !isDelayUnknown ? null : { clock, isActual: raw.at !== undefined, isDelayUnknown };
}

function toForecast(raw: typeof Forecast.Type): DarwinForecast {
  return {
    rid: raw.rid,
    lateReason: textOf(raw.LateReason),
    calls: (raw.Location ?? []).map((call) => {
      const plat = typeof call.plat === "string" ? { "": call.plat, platsup: undefined } : call.plat;
      const hidden = isTrue(plat?.platsup) || textOf(call.suppr) === "true";
      return {
        key: callKey(call),
        arrival: toMovement(call.arr),
        departure: toMovement(call.dep),
        pass: toMovement(call.pass),
        platform: hidden ? null : plat?.[""]?.trim() || null,
      };
    }),
  };
}

/** Station messages mix text with paragraph and link elements. Only the words are kept. */
function wordsOf(node: unknown, depth = 0): string {
  if (typeof node === "string") return node;
  if (depth > 8) return "";
  if (Array.isArray(node)) return node.map((child) => wordsOf(child, depth + 1)).join(" ");
  if (!isRecord(node)) return "";
  return Object.entries(node)
    .filter(([key]) => key !== "href")
    .map(([, child]) => wordsOf(child, depth + 1))
    .join(" ");
}

function toStationMessage(raw: typeof StationMessageElement.Type): DarwinStationMessage {
  return {
    id: String(raw.id),
    category: raw.cat,
    severity: Number(raw.sev) as 0 | 1 | 2 | 3,
    suppressesBoard: isTrue(raw.suppress),
    stations: (raw.Station ?? []).map(({ crs }) => crs).toSorted(),
    text: wordsOf(raw.Msg).replace(/\s+/g, " ").trim(),
  };
}

/** The marketplace wraps each message: the payload is a string in `bytes`, the sequence a property. */
function unwrap(value: unknown): { readonly body: unknown; readonly sequence: number | null } | null {
  if (!isRecord(value) || value["bytes"] === undefined) return { body: value, sequence: null };
  const inner = parseJson(value["bytes"]);
  if (!inner.ok) return null;
  const properties = isRecord(value["properties"]) ? value["properties"] : {};
  const property = properties["PushPortSequence"] ?? properties["SequenceNumber"];
  const digits = isRecord(property) ? property["string"] : property;
  const sequence = /^\d{1,7}$/.test(String(digits)) ? Number(digits) : null;
  return { body: inner.value, sequence };
}

const refuse = (message: string, reason: Rejection["reason"]): Rejection => ({ feed: "darwin", message, reason });

/** Reads one Push Port message. Each element is read on its own, so one bad element costs only itself. */
export function decodeDarwin(payload: unknown): DarwinBatch {
  const parsed = parseJson(payload);
  const wrapped = parsed.ok ? unwrap(parsed.value) : null;
  if (!wrapped) return { update: null, rejected: [refuse("frame", "not-json")] };
  const envelope = read.envelope(wrapped.body);
  const sentAt = Result.isSuccess(envelope) ? Date.parse(envelope.success.ts) : Number.NaN;
  if (Result.isFailure(envelope) || Number.isNaN(sentAt)) {
    return { update: null, rejected: [refuse("Pport", "unknown-message")] };
  }

  const rejected: Rejection[] = [];
  // `uR` is a live update; `sR` is the same content replayed as part of a snapshot.
  const bodies = [envelope.success.uR, envelope.success.sR].filter(isRecord);
  const elements = <Raw, Out>(
    name: Exclude<keyof typeof read, "envelope">,
    decode: (input: unknown) => Result.Result<Raw, unknown>,
    convert: (raw: Raw) => Out | null,
  ): Out[] =>
    bodies
      .flatMap((body) => body[name] ?? [])
      .flatMap((element) => {
        const result = decode(element);
        const converted = Result.isSuccess(result) ? convert(result.success) : null;
        if (converted !== null) return [converted];
        rejected.push(refuse(name, "invalid-field"));
        return [];
      });

  const update: DarwinUpdate = {
    sentAt,
    sequence: wrapped.sequence,
    schedules: elements("schedule", read.schedule, toSchedule),
    forecasts: elements("TS", read.TS, toForecast),
    formations: elements("scheduleFormations", read.scheduleFormations, (raw) => ({
      rid: raw.rid,
      formations: (raw.formation ?? []).map(({ fid, coaches }) => ({
        id: fid,
        coaches: (coaches?.coach ?? []).map((coach) => ({
          coach: coach.coachNumber,
          travelClass: coach.coachClass ?? null,
          toilet: textOf(coach.toilet),
        })),
      })),
    })),
    loadings: elements("formationLoading", read.formationLoading, (raw) => ({
      rid: raw.rid,
      key: callKey(raw),
      formationId: raw.fid,
      percentByCoach: new Map((raw.loading ?? []).map((coach) => [coach.coachNumber, Number(coach[""])])),
    })),
    stationMessages: elements("OW", read.OW, toStationMessage),
    deactivated: elements("deactivated", read.deactivated, ({ rid }) => rid),
  };
  return { update, rejected };
}
