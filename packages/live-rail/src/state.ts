/**
 * The national picture, held in memory: every train, every occupied berth and every signalling bit.
 * It changes in place, because 30,000 berths at 100 messages a second make copying too dear. There
 * is no clock and no I/O, so the same messages always give the same state.
 */
import { createBerthGraph, learnStep, splitBerthKey, type BerthGraph, type BerthKey } from "./berth-graph.ts";
import type { DarwinCall, DarwinCoach, DarwinStationMessage } from "./feeds/darwin.ts";
import type { DescriptionKind } from "./feeds/td.ts";
import type { VstpSchedule } from "./feeds/vstp.ts";
import type { RailReference } from "./reference.ts";
import type { TimetableDay, TimetableMatch } from "./timetable.ts";
import { ukDate } from "./time.ts";
import type { LiveTrain } from "./view.ts";

const MINUTE_MS = 60_000;
/** Longest gap between leaving one describer area and showing up in the next. */
const FRINGE_WINDOW_MS = 10 * MINUTE_MS;
/** Describers may show a train this long before its booked start. */
const EARLY_WINDOW_MS = 90 * MINUTE_MS;
/** How long a train stays believable after its booked arrival. */
const LATE_WINDOW_MS = 180 * MINUTE_MS;
const FINISHED_LINGER_MS = 10 * MINUTE_MS;
/** A train that starts before midnight may still be running a day after its schedule ends. */
const SCHEDULE_LINGER_MS = 24 * 60 * MINUTE_MS;

export interface Reported {
  /** `null` when Darwin only knows that the train is late. */
  readonly at: number | null;
  readonly isActual: boolean;
  readonly isDelayUnknown: boolean;
}

export interface Call extends DarwinCall {
  arrival: Reported | null;
  departure: Reported | null;
  pass: Reported | null;
  platform: string | null;
  /** Only valid for the formation it was measured on. */
  loading: { readonly formationId: string; readonly percentByCoach: ReadonlyMap<string, number> } | null;
}

export interface Train {
  readonly id: string;
  headcode: string;
  rid: string | null;
  uid: string | null;
  runDate: string | null;
  operator: string | null;
  isPassenger: boolean;
  calls: readonly Call[];
  readonly formations: Map<string, readonly DarwinCoach[]>;
  lateReason: string | null;
  cancelReason: string | null;
  trustId: string | null;
  /** Published trips this train could be, until one call is enough to tell. `null` once planned or when nothing fits. */
  candidates: readonly TimetableMatch[] | null;
  trust: {
    cancelled: boolean;
    terminated: boolean;
    /** Origin at first, then the last place TRUST reported. */
    tiploc: string | null;
    at: number | null;
    minutesLate: number | null;
  };
  /**
   * The newest place it was reported at that can be drawn. Junctions and sidings have no coordinates, so a train that
   * passes one is still shown where it was before.
   */
  seen: { readonly tiploc: string; readonly since: number; readonly at: number } | null;
  /** Berths showing this train, newest first. Two areas show it at once near a boundary. */
  shown: readonly BerthKey[];
  shownAt: number | null;
  /** The berth it last left. */
  leftBerth: BerthKey | null;
  finished: boolean;
  updatedAt: number;
}

export interface Occupancy {
  readonly description: string;
  readonly kind: DescriptionKind;
  readonly trainId: string | null;
  readonly since: number;
}

/** What viewers were last told about a train. */
export interface Told {
  readonly latest: LiveTrain;
  /** The same as it was when something a map shows last changed. */
  readonly drawn: LiveTrain;
}

export interface RailState {
  reference: RailReference;
  readonly graph: BerthGraph;
  readonly trains: Map<string, Train>;
  readonly berths: Map<BerthKey, Occupancy>;
  /** Signalling bytes by `AREA:address`. */
  readonly bytes: Map<string, number>;
  readonly stationMessages: Map<string, DarwinStationMessage>;
  readonly byHeadcode: Map<string, Set<string>>;
  /** Train ids by `uid|run date`, which is how TRUST and Darwin name the same run. */
  readonly byRun: Map<string, string>;
  readonly byTrustId: Map<string, string>;
  /** Short-notice schedules by uid, newest first. */
  readonly shortNotice: Map<string, readonly VstpSchedule[]>;
  /** The published timetable for the days that matter now. Replaced whole when a newer one loads. */
  timetable: readonly TimetableDay[];
  /** Calls of timetable trips that no place could be found for. */
  unplacedCalls: number;
  /** Every running train as of the last delta. */
  readonly told: Map<string, Told>;
  /** What has changed since the last delta. */
  readonly changed: {
    readonly trains: Set<string>;
    readonly berths: Set<BerthKey>;
    /** `AREA:address:bit`. */
    readonly bits: Set<string>;
  };
  /** Number of the last delta taken. */
  sequence: number;
  /** Messages about a train that was never introduced, usually because the consumer joined late. */
  unmatched: number;
}

export function createRailState(reference: RailReference): RailState {
  return {
    reference,
    graph: createBerthGraph(),
    trains: new Map(),
    berths: new Map(),
    bytes: new Map(),
    stationMessages: new Map(),
    byHeadcode: new Map(),
    byRun: new Map(),
    byTrustId: new Map(),
    shortNotice: new Map(),
    timetable: [],
    unplacedCalls: 0,
    told: new Map(),
    changed: { trains: new Set(), berths: new Set(), bits: new Set() },
    sequence: 0,
    unmatched: 0,
  };
}

export const runKey = (uid: string, runDate: string): string => `${uid}|${runDate}`;

export function touch(state: RailState, train: Train, at: number): void {
  train.updatedAt = Math.max(train.updatedAt, at);
  state.changed.trains.add(train.id);
}

/** Notes a report of a train at a place. Reports come out of order, and only the newest place that can be drawn counts. */
export function sight(state: RailState, train: Train, tiploc: string | null, at: number): void {
  const { seen } = train;
  if (tiploc === null || (seen !== null && at < seen.at)) return;
  const { lat, lon } = state.reference.place(tiploc);
  if (lat === null || lon === null) return;
  train.seen = { tiploc, at, since: seen?.tiploc === tiploc ? seen.since : at };
}

/** The place a berth is at, by SMART. */
export function placeOfBerth(state: RailState, key: BerthKey): string | null {
  const { area, berth } = splitBerthKey(key);
  return state.reference.anchorOf(area, berth)?.tiploc ?? null;
}

export function addTrain(state: RailState, id: string, headcode: string, at: number): Train {
  const train: Train = {
    id,
    headcode,
    rid: null,
    uid: null,
    runDate: null,
    operator: null,
    isPassenger: false,
    calls: [],
    formations: new Map(),
    lateReason: null,
    cancelReason: null,
    trustId: null,
    candidates: null,
    trust: { cancelled: false, terminated: false, tiploc: null, at: null, minutesLate: null },
    seen: null,
    shown: [],
    shownAt: null,
    leftBerth: null,
    finished: false,
    updatedAt: at,
  };
  state.trains.set(id, train);
  indexHeadcode(state, train, headcode);
  touch(state, train, at);
  return train;
}

export function indexHeadcode(state: RailState, train: Train, headcode: string): void {
  state.byHeadcode.get(train.headcode)?.delete(train.id);
  if (state.byHeadcode.get(train.headcode)?.size === 0) state.byHeadcode.delete(train.headcode);
  train.headcode = headcode;
  const sharing = state.byHeadcode.get(headcode);
  if (sharing) sharing.add(train.id);
  else state.byHeadcode.set(headcode, new Set([train.id]));
}

export function removeTrain(state: RailState, train: Train): void {
  for (const key of train.shown) {
    const occupant = state.berths.get(key);
    if (occupant?.trainId !== train.id) continue;
    state.berths.set(key, { ...occupant, trainId: null });
    state.changed.berths.add(key);
  }
  state.byHeadcode.get(train.headcode)?.delete(train.id);
  if (state.byHeadcode.get(train.headcode)?.size === 0) state.byHeadcode.delete(train.headcode);
  if (train.uid !== null && train.runDate !== null) {
    const key = runKey(train.uid, train.runDate);
    if (state.byRun.get(key) === train.id) state.byRun.delete(key);
  }
  if (train.trustId !== null && state.byTrustId.get(train.trustId) === train.id) state.byTrustId.delete(train.trustId);
  state.trains.delete(train.id);
  state.changed.trains.add(train.id);
}

/** Two records turned out to be one train. Its sightings and TRUST history move to the one that stays. */
export function mergeTrain(state: RailState, from: Train, into: Train): void {
  if (from.trustId !== null && into.trustId === null) {
    into.trustId = from.trustId;
    into.trust = from.trust;
    state.byTrustId.set(from.trustId, into.id);
  }
  for (const key of from.shown) {
    const occupant = state.berths.get(key);
    if (occupant?.trainId !== from.id) continue;
    state.berths.set(key, { ...occupant, trainId: into.id });
    state.changed.berths.add(key);
  }
  const newestFirst = (from.shownAt ?? 0) >= (into.shownAt ?? 0) ? [from, into] : [into, from];
  into.shown = [...new Set(newestFirst.flatMap((train) => train.shown))];
  into.leftBerth = newestFirst[0]!.leftBerth ?? newestFirst[1]!.leftBerth;
  into.shownAt = Math.max(from.shownAt ?? 0, into.shownAt ?? 0) || null;
  if ((from.seen?.at ?? 0) > (into.seen?.at ?? 0)) into.seen = from.seen;
  from.shown = [];
  removeTrain(state, from);
  touch(state, into, from.updatedAt);
}

const firstTime = (call: DarwinCall): number => call.arrives ?? call.passes ?? call.departs ?? 0;
const lastTime = (call: DarwinCall): number => call.departs ?? call.passes ?? call.arrives ?? 0;

/** Whether a train belongs in an area at a time: `null` when nothing says either way. */
function belongs(state: RailState, train: Train, area: string, at: number): boolean | null {
  const places = state.reference.tiplocsIn(area);
  const [first, last] = [train.calls[0], train.calls.at(-1)];
  if (first && last) {
    if (at < firstTime(first) - EARLY_WINDOW_MS || at > lastTime(last) + LATE_WINDOW_MS) return false;
    return places.size === 0 ? null : train.calls.some((call) => places.has(call.tiploc));
  }
  if (train.shownAt !== null) return Math.abs(at - train.shownAt) <= FRINGE_WINDOW_MS ? null : false;
  return places.size === 0 || train.trust.tiploc === null ? null : places.has(train.trust.tiploc);
}

/** Whether the route, after the last place the train was seen, calls at somewhere in the area. */
function continuesInto(state: RailState, train: Train, area: string): boolean {
  if (train.seen === null) return false;
  const { tiploc } = train.seen;
  const here = train.calls.findLastIndex((call) => call.tiploc === tiploc);
  if (here < 0) return false;
  const places = state.reference.tiplocsIn(area);
  return train.calls.slice(here + 1).some((call) => places.has(call.tiploc));
}

/** Known only from train describers: no schedule and no TRUST activation. */
const isUnbooked = (train: Train): boolean => train.calls.length === 0 && train.trustId === null;

/**
 * Finds the train behind a headcode. Headcodes repeat across the country, so a match is made only
 * when exactly one train fits. Otherwise the answer is `null`, never a guess.
 */
export function findByHeadcode(state: RailState, headcode: string, area: string, at: number): Train | null {
  const fits: Train[] = [];
  const possible: Train[] = [];
  const unbooked: Train[] = [];
  for (const id of state.byHeadcode.get(headcode) ?? []) {
    const train = state.trains.get(id)!;
    const verdict = train.finished ? false : belongs(state, train, area, at);
    if (verdict === true) fits.push(train);
    else if (verdict === null) (isUnbooked(train) ? unbooked : possible).push(train);
  }
  if (fits.length === 1) return fits[0]!;
  if (fits.length > 1) {
    const nearby = fits.filter((train) => train.shownAt !== null && Math.abs(at - train.shownAt) <= FRINGE_WINDOW_MS);
    if (nearby.length === 1) return nearby[0]!;
    // Several trains of one headcode were just seen close by: the one whose route goes on into this area has just arrived.
    const going = nearby.filter((train) => continuesInto(state, train, area));
    return going.length === 1 ? going[0]! : null;
  }
  if (possible.length > 0) return possible.length === 1 ? possible[0]! : null;
  return unbooked.length === 1 ? unbooked[0]! : null;
}

/** Empties a berth. Returns what was in it, or `null` when the message is older than the berth. */
export function vacate(state: RailState, key: BerthKey, at: number): Occupancy | null {
  const occupant = state.berths.get(key);
  if (!occupant || occupant.since > at) return null;
  state.berths.delete(key);
  state.changed.berths.add(key);
  const train = occupant.trainId === null ? undefined : state.trains.get(occupant.trainId);
  if (train) {
    train.shown = train.shown.filter((shown) => shown !== key);
    train.leftBerth = key;
    touch(state, train, at);
  }
  return occupant;
}

/** Puts a description in a berth. `carriedId` is the train it was already known to belong to. */
export function occupy(
  state: RailState,
  key: BerthKey,
  description: string,
  kind: DescriptionKind,
  carriedId: string | null,
  at: number,
): void {
  const previous = state.berths.get(key);
  if (previous && previous.since > at) return;
  if (previous?.description === description && carriedId === null) return;
  const { area } = splitBerthKey(key);

  let train: Train | null = null;
  if (kind === "train") {
    train = (carriedId === null ? undefined : state.trains.get(carriedId)) ?? null;
    if (train === null || isUnbooked(train)) {
      const booked = findByHeadcode(state, description, area, at);
      if (booked && train && booked !== train && !isUnbooked(booked)) mergeTrain(state, train, booked);
      if (booked && (train === null || !isUnbooked(booked))) train = booked;
    }
    train ??= addTrain(state, `td:${key}:${description}:${at}`, description, at);
    const newestHere = train.shown.find((shown) => splitBerthKey(shown).area === area);
    // A late message about a train already seen further on.
    if (newestHere !== undefined && (state.berths.get(newestHere)?.since ?? 0) > at) return;
  }

  if (previous) vacate(state, key, at);
  state.berths.set(key, { description, kind, trainId: train?.id ?? null, since: at });
  state.changed.berths.add(key);
  if (!train) return;

  const cameFrom = train.shown[0] ?? train.leftBerth;
  const isNewArea = !train.shown.some((shown) => splitBerthKey(shown).area === area);
  if (
    cameFrom !== null &&
    isNewArea &&
    splitBerthKey(cameFrom).area !== area &&
    Math.abs(at - (train.shownAt ?? 0)) <= FRINGE_WINDOW_MS
  ) {
    learnStep(state.graph, cameFrom, key);
  }
  train.shown = [key, ...train.shown.filter((shown) => shown !== key)];
  train.shownAt = Math.max(train.shownAt ?? 0, at);
  sight(state, train, placeOfBerth(state, key), at);
  touch(state, train, at);
}

/** Forgets trains and schedules that have finished. Call it once a tick so memory stays level. */
export function prune(state: RailState, now: number): void {
  const oldest = ukDate(now - SCHEDULE_LINGER_MS);
  for (const [uid, schedules] of state.shortNotice) {
    if (schedules.every(({ lastDay }) => lastDay < oldest)) state.shortNotice.delete(uid);
  }
  for (const train of state.trains.values()) {
    const idleFor = now - train.updatedAt;
    const last = train.calls.at(-1);
    const isOver = last ? now - lastTime(last) > LATE_WINDOW_MS : true;
    const isGone = train.shown.length === 0 && train.finished && idleFor > FINISHED_LINGER_MS;
    if (isGone || (isOver && idleFor > LATE_WINDOW_MS)) removeTrain(state, train);
  }
}
