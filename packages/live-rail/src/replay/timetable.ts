/**
 * Runs the replay timetable. Trains keep to their booked times unless they start late, are held at a
 * signal, or catch up with the train in front, and every feed reports the same movements.
 */
import { ukClock, ukDate, ukOffsetMs } from "../time.ts";
import { berthsOf, type ReplayNetwork, type Route, type Slot } from "./network.ts";

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
/** Feeds introduce a train this long before it leaves. */
export const ACTIVATION_LEAD_MS = 60 * MINUTE_MS;
const PLATFORM_LEAD_MS = 10 * MINUTE_MS;
const DWELL_MS = MINUTE_MS;
const HOLD_MS = 12 * MINUTE_MS;
const LONG_DELAY_EVERY = 12;
const SEVERE_DELAY_EVERY = 3;
const LONG_DELAY_MIN = 17;
const LONG_DELAY_SPAN = 8;
const SEVERE_DELAY_MIN = 31;
const SEVERE_DELAY_SPAN = 5;
/** A held train moves off this long after its signal clears. */
const HELD_CLEAR_MS = 5 * SECOND_MS;
/** A berth is free this long after the train ahead has left it. */
const CLEARANCE_MS = 30 * SECOND_MS;
/** A signal clears this long after the train beyond it has moved on, and the route behind a train is released as fast. */
const RELEASE_MS = 10 * SECOND_MS;
/** A signaller sets the way ahead this long before a train is due to leave. */
const ROUTE_LEAD_MS = 30 * SECOND_MS;
const TURNROUND_MS = 6 * MINUTE_MS;
const POSSESSION_CYCLE_MS = 180 * MINUTE_MS;
const POSSESSION_MS = 60 * MINUTE_MS;

export type ReplayEvent =
  | { readonly kind: "td"; readonly message: object }
  /** A signal or a route changes. The cursor turns it into the byte that holds its bit. */
  | { readonly kind: "signal"; readonly berth: string; readonly isClear: boolean }
  | { readonly kind: "route"; readonly route: string; readonly isSet: boolean }
  | { readonly kind: "trust"; readonly message: object }
  | { readonly kind: "darwin"; readonly update: object };

export type Emit = (at: number, event: ReplayEvent) => void;

/** Engineers hold each loop for the first hour of every three. */
export const isPossession = (at: number): boolean => at % POSSESSION_CYCLE_MS < POSSESSION_MS;

function hash(text: string): number {
  let value = 2_166_136_261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16_777_619);
  return value >>> 0;
}

/** TRUST writes most of its times as UK wall-clock time dressed up as an epoch. */
const trustStamp = (at: number): string => String(at + ukOffsetMs(at));
const toSecond = (at: number): number => Math.round(at / SECOND_MS) * SECOND_MS;
const floorMinute = (at: number): number => Math.floor(at / MINUTE_MS) * MINUTE_MS;
const ceilMinute = (at: number): number => Math.ceil(at / MINUTE_MS) * MINUTE_MS;
const halfMinute = (at: number): number => Math.round(at / (MINUTE_MS / 2)) * (MINUTE_MS / 2);

interface StopTimes {
  readonly tiploc: string;
  readonly isCall: boolean;
  readonly arrives: number | null;
  readonly departs: number | null;
  readonly passes: number | null;
  readonly actualArrival: number;
  readonly actualDeparture: number;
  readonly platform: string;
}

interface Movement {
  readonly slots: readonly Slot[];
  readonly berths: readonly string[];
  readonly enter: readonly number[];
  readonly leave: readonly number[];
  /** When the way into each berth is set. */
  readonly routed: readonly number[];
  readonly heldAt: number;
}

/** Which of the parallel berths a run uses. Loops are only used well clear of a possession. */
function chooseBerth(slot: Slot, number: number, bookedAt: number): string {
  const options = berthsOf(slot);
  if (slot.stop === 0) return options[number % options.length]!;
  const minute = (bookedAt % POSSESSION_CYCLE_MS) / MINUTE_MS;
  return minute > 70 && minute < 130 ? options[number % options.length]! : slot.berth;
}

/** Moves one train through its berths behind whatever is already on the line. */
function moveTrain(route: Route, number: number, departs: number, freeAt: Map<string, number>): {
  readonly booked: { readonly enter: readonly number[]; readonly leave: readonly number[] };
  readonly actual: Movement;
  readonly startsLate: boolean;
} {
  const { slots } = route;
  const last = slots.length - 1;
  const stands = (slot: Slot, i: number): boolean => slot.stop !== null && i < last && route.stops[slot.stop]!.isCall;
  const enterBooked = [departs - PLATFORM_LEAD_MS];
  const leaveBooked = [departs];
  for (let i = 1; i <= last; i++) {
    enterBooked[i] = leaveBooked[i - 1]! + slots[i]!.minutes * MINUTE_MS;
    leaveBooked[i] = enterBooked[i]! + (stands(slots[i]!, i) ? DWELL_MS : 0);
  }

  const isLongDelay = route.corridor === "ECML" && number % LONG_DELAY_EVERY === (route.direction === "down" ? 1 : 7);
  const isSevereDelay =
    isLongDelay && Math.floor(number / LONG_DELAY_EVERY) % SEVERE_DELAY_EVERY === (route.direction === "down" ? 0 : 1);
  const spread = hash(`${route.index}/${number}`);
  const lateStart = isLongDelay
    ? (isSevereDelay ? SEVERE_DELAY_MIN + (spread % SEVERE_DELAY_SPAN) : LONG_DELAY_MIN + (spread % LONG_DELAY_SPAN)) * MINUTE_MS
    : number % 6 === 2
      ? (4 + (spread % 9)) * MINUTE_MS
      : 0;
  const heldAt = !isLongDelay && number % 9 === 4 ? Math.floor(slots.length * 0.4) : -1;
  const berths = slots.map((slot, i) => chooseBerth(slot, number, enterBooked[i]!));
  const key = (i: number): string => `${slots[i]!.area}:${berths[i]}`;
  const enter = [toSecond(Math.max(enterBooked[0]!, freeAt.get(key(0)) ?? 0))];
  const leave = [toSecond(Math.max(departs + lateStart, enter[0]! + DWELL_MS))];
  const routed = [enter[0]!];
  for (let i = 1; i <= last; i++) {
    const held = i - 1 === heldAt ? HOLD_MS : 0;
    const ready = leave[i - 1]! + slots[i]!.minutes * MINUTE_MS + held;
    const free = freeAt.get(key(i)) ?? 0;
    enter[i] = toSecond(Math.max(ready, free));
    // Never before the train in front has moved on and the signal has cleared behind it.
    routed[i] =
      held > 0
        ? enter[i]! - HELD_CLEAR_MS
        : Math.max(enter[i - 1]!, leave[i - 1]! - ROUTE_LEAD_MS, free - CLEARANCE_MS + RELEASE_MS);
    leave[i] = stands(slots[i]!, i) ? toSecond(Math.max(enter[i]! + DWELL_MS, leaveBooked[i]!)) : enter[i]!;
    freeAt.set(key(i - 1), enter[i]! + CLEARANCE_MS);
  }
  leave[last] = enter[last]! + TURNROUND_MS;
  freeAt.set(key(last), leave[last] + CLEARANCE_MS);
  return {
    booked: { enter: enterBooked, leave: leaveBooked },
    actual: { slots, berths, enter, leave, routed, heldAt },
    startsLate: lateStart > 0,
  };
}

function emitBerths({ slots, berths, enter, leave, routed, heldAt }: Movement, description: string, emit: Emit): void {
  const last = slots.length - 1;
  const td = (at: number, type: string, area: string, fields: object): void =>
    emit(at, {
      kind: "td",
      message: { [`${type}_MSG`]: { time: String(at), area_id: area, msg_type: type, ...fields, descr: description } },
    });
  const signal = (at: number, i: number, isClear: boolean): void =>
    emit(at, { kind: "signal", berth: `${slots[i]!.area}:${berths[i]}`, isClear });

  slots.forEach(({ area, fringe }, i) => {
    const at = enter[i]!;
    const [berth, before] = [berths[i]!, slots[i - 1]];
    if (!before) td(at, "CC", area, { to: berth });
    else if (before.area === area) td(at, "CA", area, { from: berths[i - 1], to: berth });
    else {
      td(at, "CB", before.area, { from: berths[i - 1] });
      td(at, "CA", area, { from: before.fringe!.berth, to: berth });
    }
    if (fringe) td(at + 2 * SECOND_MS, "CC", fringe.area, { to: fringe.berth });
    if (before?.area === area) {
      const route = `${area}:${berths[i - 1]}>${berth}`;
      emit(routed[i]!, { kind: "route", route, isSet: true });
      emit(at + RELEASE_MS, { kind: "route", route, isSet: false });
    }
    if (i > 0) {
      signal(at, i - 1, false);
      signal((i < last ? enter[i + 1]! : leave[last]!) + RELEASE_MS, i - 1, true);
    }
    if (i === heldAt) {
      signal(at + CLEARANCE_MS, i, false);
      signal(enter[i + 1]! - HELD_CLEAR_MS, i, true);
    }
  });
  td(leave[last]!, "CB", slots[last]!.area, { from: berths[last] });
}

/** Emits everything the feeds say about one run. */
export function emitRun(
  network: ReplayNetwork,
  route: Route,
  departs: number,
  freeAt: Map<string, number>,
  emit: Emit,
): void {
  const number = Math.floor(departs / (route.headwayMinutes * MINUTE_MS));
  const serial = `${route.index}${String(number % 10_000).padStart(4, "0")}`;
  const headcode = `${route.headcode}${String(number % 100).padStart(2, "0")}`;
  const runDate = ukDate(departs);
  const rid = `${runDate.replaceAll("-", "")}80${serial}`;
  const uid = `R${serial}`;
  const introducedAt = departs - ACTIVATION_LEAD_MS;
  const isCancelled = number % 12 === 5;
  const stanox = (tiploc: string): string => network.stanoxOf.get(tiploc)!;
  const originStanox = stanox(route.stops[0]!.tiploc);
  const trainId = `${originStanox.slice(0, 2)}${headcode}M${serial.slice(-1)}${runDate.slice(-2)}`;

  const trust = (at: number, type: string, body: object): void =>
    emit(at, {
      kind: "trust",
      message: {
        header: { msg_type: type, msg_queue_timestamp: String(at), source_system_id: "TRUST" },
        body: { train_id: trainId, ...body },
      },
    });
  const darwin = (at: number, update: object): void => emit(at, { kind: "darwin", update });

  const move = isCancelled ? null : moveTrain(route, number, departs, freeAt);
  const plan = move ?? moveTrain(route, number, departs, new Map());
  const { booked, actual } = plan;
  const lastStop = route.stops.length - 1;
  const stops: StopTimes[] = [];
  route.slots.forEach((slot, i) => {
    if (slot.stop === null) return;
    const { tiploc, isCall } = route.stops[slot.stop]!;
    stops.push({
      tiploc,
      isCall,
      arrives: isCall && slot.stop > 0 ? halfMinute(booked.enter[i]!) : null,
      departs: isCall && slot.stop < lastStop ? halfMinute(booked.leave[i]!) : null,
      passes: isCall ? null : halfMinute(booked.enter[i]!),
      actualArrival: actual.enter[i]!,
      actualDeparture: actual.leave[i]!,
      platform: network.platformOf.get(`${slot.area}:${actual.berths[i]}`)!,
    });
  });

  const bookedTimes = ({ arrives, departs: leaves, passes }: StopTimes): object => ({
    ...(arrives === null ? {} : { wta: ukClock(arrives), pta: ukClock(ceilMinute(arrives)) }),
    ...(leaves === null ? {} : { wtd: ukClock(leaves), ptd: ukClock(floorMinute(leaves)) }),
    ...(passes === null ? {} : { wtp: ukClock(passes) }),
  });
  const located = (stop: StopTimes): object => ({
    tpl: stop.tiploc,
    ...bookedTimes(stop),
    ...(stop.isCall ? { fid: `${rid}-001` } : {}),
    ...(isCancelled ? { can: "true" } : {}),
  });
  const calls = stops.slice(1, -1);
  darwin(introducedAt, {
    schedule: {
      rid,
      uid,
      trainId: headcode,
      ssd: runDate,
      toc: route.operator,
      ...(isCancelled ? { cancelReason: { "": "1" } } : {}),
      OR: located(stops[0]!),
      IP: calls.filter(({ isCall }) => isCall).map(located),
      PP: calls.filter(({ isCall }) => !isCall).map(located),
      DT: located(stops.at(-1)!),
    },
    scheduleFormations: {
      rid,
      formation: {
        fid: `${rid}-001`,
        coaches: {
          coach: route.coaches.map((coachNumber, i) => ({
            coachNumber,
            coachClass: i < 2 ? "First" : "Standard",
            toilet: { status: "InService", "": i % 3 === 0 ? "Accessible" : i % 3 === 1 ? "Standard" : "None" },
          })),
        },
      },
    },
  });
  trust(introducedAt, "0001", {
    train_uid: uid,
    origin_dep_timestamp: String(departs),
    tp_origin_timestamp: runDate,
    sched_origin_stanox: originStanox,
    tp_origin_stanox: "",
  });
  if (!move) {
    trust(introducedAt + 5 * MINUTE_MS, "0002", {
      loc_stanox: originStanox,
      canx_timestamp: trustStamp(introducedAt + 5 * MINUTE_MS),
      canx_reason_code: "M1",
      canx_type: "AT ORIGIN",
    });
    darwin(departs + 30 * MINUTE_MS, { deactivated: { rid } });
    return;
  }

  emitBerths(actual, headcode, emit);

  /** The TS element for one stop, given how much has happened and how late the train is running. */
  const forecast = (stop: StopTimes, now: number, lateMs: number): object => {
    const movement = (scheduled: number | null, at: number): object | undefined =>
      scheduled === null
        ? undefined
        : at <= now
          ? { at: ukClock(floorMinute(at)), src: "TD" }
          : { et: ukClock(floorMinute(Math.max(scheduled + lateMs, now))), src: "Darwin" };
    return {
      tpl: stop.tiploc,
      ...bookedTimes(stop),
      arr: movement(stop.arrives && ceilMinute(stop.arrives), stop.actualArrival),
      dep: movement(stop.departs && floorMinute(stop.departs), stop.actualDeparture),
      pass: movement(stop.passes, stop.actualArrival),
      ...(stop.isCall ? { plat: { "": stop.platform, platsrc: "A", conf: "true" } } : {}),
    };
  };
  const reasonCode = actual.heldAt >= 0 ? "1" : plan.startsLate ? "3" : "2";
  let toldLate = Number.NaN;
  /** Reports the stop just reached, and the rest of the journey too whenever the delay has changed. */
  const report = (at: number, stopIndex: number, lateMs: number): void => {
    const late = Math.max(0, floorMinute(lateMs));
    const upTo = late === toldLate ? stopIndex + 2 : stops.length;
    toldLate = late;
    darwin(at, {
      TS: {
        rid,
        uid,
        ssd: runDate,
        ...(late >= 3 * MINUTE_MS ? { LateReason: { "": reasonCode } } : {}),
        Location: stops.slice(stopIndex, upTo).map((stop) => forecast(stop, at, late)),
      },
    });
  };

  report(introducedAt + SECOND_MS, 0, 0);
  for (let at = departs + 2 * MINUTE_MS; at < stops[0]!.actualDeparture; at += 2 * MINUTE_MS) report(at, 0, at - departs);
  stops.forEach((stop, i) => {
    const movement = (at: number, event: "ARRIVAL" | "DEPARTURE", scheduled: number): void => {
      const minutes = Math.trunc((at - scheduled) / MINUTE_MS);
      report(at, i, at - scheduled);
      trust(at + 20 * SECOND_MS, "0003", {
        event_type: event,
        loc_stanox: stanox(stop.tiploc),
        planned_timestamp: trustStamp(scheduled),
        actual_timestamp: trustStamp(at),
        timetable_variation: String(Math.abs(minutes)),
        variation_status: minutes === 0 ? "ON TIME" : minutes > 0 ? "LATE" : "EARLY",
        train_terminated: String(i === lastStop),
        platform: stop.platform.padStart(2),
        event_source: "AUTOMATIC",
      });
    };
    if (stop.passes !== null) movement(stop.actualArrival, "DEPARTURE", stop.passes);
    if (stop.arrives !== null) movement(stop.actualArrival, "ARRIVAL", stop.arrives);
    if (stop.departs !== null) movement(stop.actualDeparture, "DEPARTURE", stop.departs);

    const next = stops.slice(i + 1).find(({ isCall }) => isCall);
    if (!stop.isCall || !next) return;
    darwin(stop.actualDeparture + 5 * SECOND_MS, {
      formationLoading: {
        fid: `${rid}-001`,
        rid,
        tpl: next.tiploc,
        ...bookedTimes(next),
        loading: route.coaches.map((coachNumber) => ({
          coachNumber,
          "": String(15 + (hash(`${rid}/${next.tiploc}/${coachNumber}`) % 80)),
        })),
      },
    });
  });

  // While a train stands at a signal, its forecast slips a little at a time.
  if (actual.heldAt >= 0) {
    const from = actual.enter[actual.heldAt]!;
    const stopIndex = stops.findLastIndex((stop) => stop.actualArrival <= from);
    const before = from - booked.enter[actual.heldAt]!;
    for (let waited = 4 * MINUTE_MS; waited < HOLD_MS; waited += 2 * MINUTE_MS) {
      report(from + waited, stopIndex, before + waited - 2 * MINUTE_MS);
    }
  }
  darwin(actual.leave.at(-1)! + 2 * MINUTE_MS, { deactivated: { rid } });
}
