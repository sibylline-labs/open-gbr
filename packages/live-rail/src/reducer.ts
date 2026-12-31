/** Applies decoded feed messages to the national picture. */
import { berthKey, learnStep } from "./berth-graph.ts";
import type { DarwinCall, DarwinForecast, DarwinMovement, DarwinSchedule, DarwinUpdate } from "./feeds/darwin.ts";
import { describeBerthText, type TdMessage } from "./feeds/td.ts";
import type { TrustMessage } from "./feeds/trust.ts";
import { callsOn, runsOn, type VstpMessage } from "./feeds/vstp.ts";
import {
  addTrain,
  indexHeadcode,
  mergeTrain,
  occupy,
  placeOfBerth,
  removeTrain,
  runKey,
  sight,
  touch,
  vacate,
  type Call,
  type RailState,
  type Reported,
  type Train,
} from "./state.ts";
import type { RailReference } from "./reference.ts";
import { callsOf, tripsAt, type TimetableDay, type TimetableMatch } from "./timetable.ts";
import { clockNear } from "./time.ts";

/** Swaps in newer reference files. Every train is sent again, since its place and its names may have changed. */
export function applyReference(state: RailState, reference: RailReference): void {
  state.reference = reference;
  for (const train of state.trains.values()) {
    if (train.trust.at !== null) sight(state, train, train.trust.tiploc, train.trust.at);
    for (const key of train.shown) sight(state, train, placeOfBerth(state, key), state.berths.get(key)?.since ?? 0);
    state.changed.trains.add(train.id);
  }
}

export function applyTd(state: RailState, message: TdMessage): void {
  const { area, at } = message;
  switch (message.type) {
    case "step": {
      const [from, to] = [berthKey(area, message.from), berthKey(area, message.to)];
      const kind = describeBerthText(message.description);
      if (kind === "train") learnStep(state.graph, from, to);
      const left = vacate(state, from, at);
      const carried = left?.description === message.description ? left.trainId : null;
      if (message.description === "") vacate(state, to, at);
      else occupy(state, to, message.description, kind, carried, at);
      return;
    }
    case "cancel":
      vacate(state, berthKey(area, message.from), at);
      return;
    case "interpose": {
      const key = berthKey(area, message.to);
      if (message.description === "") vacate(state, key, at);
      else occupy(state, key, message.description, describeBerthText(message.description), null, at);
      return;
    }
    case "signalling":
      message.bytes.forEach((byte, i) => {
        const address = message.address + i;
        const key = `${area}:${address}`;
        const before = state.bytes.get(key);
        state.bytes.set(key, byte);
        for (const { bit } of state.reference.signalBits(area, address)) {
          if (before === undefined || ((before ^ byte) >> bit) & 1) state.changed.bits.add(`${key}:${bit}`);
        }
      });
      return;
    case "heartbeat":
      return;
  }
}

/** A new timetable for a train replaces the last one, but the reports already received still stand. */
function carryReports(held: readonly Call[], booked: readonly DarwinCall[]): readonly Call[] {
  const before = new Map(held.map((call) => [call.key, call]));
  return booked.map((call) => {
    const { arrival, departure, pass, platform, loading } = before.get(call.key) ?? {};
    return {
      ...call,
      arrival: arrival ?? null,
      departure: departure ?? null,
      pass: pass ?? null,
      platform: platform ?? null,
      loading: loading ?? null,
    };
  });
}

/** Gives a train the short-notice schedule made for its run. Darwin's says more, so where there is one it stands. */
function planShortNotice(state: RailState, train: Train): boolean {
  const { rid, uid, runDate } = train;
  if (rid !== null || uid === null || runDate === null) return false;
  const schedule = state.shortNotice.get(uid)?.find((candidate) => runsOn(candidate, runDate));
  if (!schedule) return false;
  train.operator = schedule.operator;
  train.isPassenger = schedule.isPassenger;
  train.calls = carryReports(train.calls, callsOn(schedule, runDate));
  return true;
}

/** Gives a train the route the published timetable has for it. Darwin and short-notice schedules say more, so they stand. */
function planTimetable(state: RailState, train: Train, match: TimetableMatch): boolean {
  if (train.rid !== null) return false;
  const { calls, unplaced } = callsOf(match, state.reference);
  if (calls.length < 2) return false;
  state.unplacedCalls += unplaced;
  train.operator = match.trip.toc;
  train.isPassenger = true;
  train.calls = carryReports(train.calls, calls);
  train.candidates = null;
  return true;
}

/** By the uid and run date that activation names, which finds every train whose uid the timetable kept. */
function planFromRun(state: RailState, train: Train): void {
  const { uid, runDate } = train;
  if (planShortNotice(state, train) || uid === null || runDate === null) return;
  const trip = state.timetable.find((day) => day.date === runDate)?.trips.get(uid);
  if (trip) planTimetable(state, train, { date: runDate, trip });
}

/**
 * By where TRUST says the train was and when it was booked to be there, for a train the timetable has under another uid
 * or that was activated before this engine started. One report is often shared by several trains, so candidates are
 * kept and narrowed by each report until one is left. Nothing is applied while more than one fits.
 */
function planFromReport(state: RailState, train: Train, movement: TrustMessage & { readonly type: "movement" }): void {
  if (train.rid !== null || train.calls.length > 0 || movement.plannedAt === null || state.timetable.length === 0) return;
  const crs = state.reference.place(state.reference.tiplocOfStanox(movement.stanox) ?? "").crs;
  if (crs === null) return;
  let fits = tripsAt(state.timetable, crs, movement.plannedAt);
  const held = train.candidates;
  if (held !== null) {
    const still = fits.filter((fit) => held.some((candidate) => candidate.trip === fit.trip && candidate.date === fit.date));
    if (still.length > 0) fits = still;
  }
  // The last two characters of a TRUST train id are the day of the month it runs on.
  const sameDay = fits.filter(({ date }) => date.slice(8) === movement.trainId.slice(8, 10));
  if (sameDay.length > 0) fits = sameDay;
  train.candidates = fits.length === 0 ? null : fits;
  const [only] = fits;
  if (fits.length !== 1 || !only || !planTimetable(state, train, only)) return;
  if (train.uid !== null) return;
  // The uid may be an alias that the timetable kept for an identical train, which is still the same service.
  const run = runKey(only.trip.uid, only.date);
  const known = state.trains.get(state.byRun.get(run) ?? "");
  train.uid = only.trip.uid;
  train.runDate = only.date;
  if (known && known !== train) mergeTrain(state, known, train);
  state.byRun.set(run, train.id);
}

/** Swaps in a newer timetable and plans again every train that has no better schedule. */
export function applyTimetable(state: RailState, days: readonly TimetableDay[]): void {
  state.timetable = days;
  for (const train of state.trains.values()) {
    if (train.rid !== null) continue;
    planFromRun(state, train);
    state.changed.trains.add(train.id);
  }
}

/** Marks off the call a movement belongs to. Places share a STANOX with their sidings, so that is what is compared. */
function reportCall(state: RailState, train: Train, movement: TrustMessage & { readonly type: "movement" }): void {
  const reported: Reported = { at: movement.at, isActual: true, isDelayUnknown: false };
  for (const call of train.calls) {
    if (state.reference.stanoxOf(call.tiploc) !== movement.stanox) continue;
    const kind = movement.event === "arrival" ? "arrival" : call.passes === null ? "departure" : "pass";
    if (call[kind] !== null) continue;
    call[kind] = reported;
    call.platform = movement.platform ?? call.platform;
    return;
  }
}

/** `sentAt` is when it was received, since only the envelope is stamped. */
export function applyVstp(state: RailState, message: VstpMessage, sentAt: number): void {
  const { uid, firstDay } = message.type === "schedule" ? message.schedule : message;
  const others = (state.shortNotice.get(uid) ?? []).filter((held) => held.firstDay !== firstDay);
  if (message.type === "withdrawal") {
    if (others.length > 0) state.shortNotice.set(uid, others);
    else state.shortNotice.delete(uid);
    return;
  }
  state.shortNotice.set(uid, [message.schedule, ...others]);
  for (const train of state.trains.values()) {
    if (train.uid !== uid || train.rid !== null) continue;
    planShortNotice(state, train);
    touch(state, train, sentAt);
  }
}

export function applyTrust(state: RailState, message: TrustMessage): void {
  if (message.type === "activation") {
    const run = runKey(message.uid, message.runDate);
    const known = state.trains.get(state.byRun.get(run) ?? "");
    const train = known ?? addTrain(state, `trust:${message.trainId}`, message.headcode, message.sentAt);
    train.uid = message.uid;
    train.runDate = message.runDate;
    train.trustId = message.trainId;
    train.trust.tiploc ??= message.originStanox && state.reference.tiplocOfStanox(message.originStanox);
    state.byRun.set(run, train.id);
    state.byTrustId.set(message.trainId, train.id);
    planFromRun(state, train);
    touch(state, train, message.sentAt);
    return;
  }
  let train = state.trains.get(state.byTrustId.get(message.trainId) ?? "");
  if (!train && message.type === "movement") {
    // Activated before this engine started, so the first report is the first it has heard of the train.
    train = addTrain(state, `trust:${message.trainId}`, message.trainId.slice(2, 6), message.sentAt);
    train.trustId = message.trainId;
    state.byTrustId.set(message.trainId, train.id);
  }
  if (!train) {
    state.unmatched++;
    return;
  }
  switch (message.type) {
    case "cancellation":
      train.trust.cancelled = true;
      break;
    case "reinstatement":
      train.trust.cancelled = false;
      break;
    case "movement":
      // TRUST corrects its history days later, so only the newest report moves the train.
      if (train.trust.at !== null && message.at < train.trust.at) return;
      train.trust.at = message.at;
      train.trust.tiploc = state.reference.tiplocOfStanox(message.stanox) ?? train.trust.tiploc;
      sight(state, train, train.trust.tiploc, message.at);
      if (train.rid === null) {
        planFromReport(state, train, message);
        reportCall(state, train, message);
      }
      train.trust.minutesLate = message.variationMinutes;
      train.trust.terminated = message.terminated;
      if (message.terminated) train.finished = true;
      break;
  }
  touch(state, train, message.sentAt);
}

function applySchedule(state: RailState, schedule: DarwinSchedule, sentAt: number): void {
  const train = state.trains.get(schedule.rid) ?? addTrain(state, schedule.rid, schedule.headcode, sentAt);
  if (train.headcode !== schedule.headcode) indexHeadcode(state, train, schedule.headcode);
  train.rid = schedule.rid;
  train.uid = schedule.uid;
  train.runDate = schedule.runDate;
  train.operator = schedule.operator;
  train.isPassenger = schedule.isPassenger;
  train.cancelReason = schedule.cancelReason;
  train.finished = !schedule.isActive;
  train.calls = carryReports(train.calls, schedule.calls);
  const run = runKey(schedule.uid, schedule.runDate);
  const sameRun = state.trains.get(state.byRun.get(run) ?? "");
  state.byRun.set(run, train.id);
  if (sameRun && sameRun !== train) mergeTrain(state, sameRun, train);
  touch(state, train, sentAt);
}

function applyForecast(train: Train, forecast: DarwinForecast): void {
  train.lateReason = forecast.lateReason;
  const updates = new Map(forecast.calls.map((call) => [call.key, call]));
  for (const call of train.calls) {
    const update = updates.get(call.key);
    if (!update) continue;
    const booked = call.arrives ?? call.passes ?? call.departs ?? 0;
    const report = (movement: DarwinMovement | null, scheduled: number | null): Reported | null =>
      movement && {
        at: movement.clock === null ? null : clockNear(scheduled ?? booked, movement.clock),
        isActual: movement.isActual,
        isDelayUnknown: movement.isDelayUnknown,
      };
    call.arrival = report(update.arrival, call.publicArrives ?? call.arrives);
    call.departure = report(update.departure, call.publicDeparts ?? call.departs);
    call.pass = report(update.pass, call.passes);
    call.platform = update.platform;
  }
}

export function applyDarwin(state: RailState, update: DarwinUpdate): void {
  const { sentAt } = update;
  const withTrain = (rid: string, apply: (train: Train) => void): void => {
    const train = state.trains.get(rid);
    if (!train) {
      state.unmatched++;
      return;
    }
    apply(train);
    touch(state, train, sentAt);
  };

  for (const schedule of update.schedules) applySchedule(state, schedule, sentAt);
  for (const { rid, formations } of update.formations) {
    withTrain(rid, (train) => {
      train.formations.clear();
      for (const { id, coaches } of formations) train.formations.set(id, coaches);
    });
  }
  for (const forecast of update.forecasts) withTrain(forecast.rid, (train) => applyForecast(train, forecast));
  for (const { rid, key, formationId, percentByCoach } of update.loadings) {
    withTrain(rid, (train) => {
      const call = train.calls.find((candidate) => candidate.key === key);
      if (call) call.loading = percentByCoach.size === 0 ? null : { formationId, percentByCoach };
    });
  }
  for (const message of update.stationMessages) {
    if (message.stations.length === 0) state.stationMessages.delete(message.id);
    else state.stationMessages.set(message.id, message);
  }
  for (const rid of update.deactivated) {
    withTrain(rid, (train) => {
      train.finished = true;
      if (train.shown.length === 0) removeTrain(state, train);
    });
  }
}
