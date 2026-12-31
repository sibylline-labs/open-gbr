/**
 * What goes over the wire. A client takes one snapshot, then applies a delta a second. Every
 * envelope names its feed health, so rail data never travels without its provenance.
 */
import * as Schema from "effect/Schema";
import { splitBerthKey, type BerthKey } from "./berth-graph.ts";
import { FeedHealth } from "./feed-health.ts";
import type { SignalBit } from "./reference.ts";
import type { RailState, Told } from "./state.ts";
import { isRunning, LiveTrain, readSignal, viewTrain } from "./view.ts";

export const WIRE_VERSION = 1;

/** What a client wants to hear about. The whole country carries trains only; an area adds its berths. */
export const LiveScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("gb") }),
  Schema.Struct({ kind: Schema.Literal("area"), area: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/u)) }),
  Schema.Struct({
    kind: Schema.Literal("bbox"),
    west: Schema.Finite,
    south: Schema.Finite,
    east: Schema.Finite,
    north: Schema.Finite,
  }),
  Schema.Struct({ kind: Schema.Literal("train"), id: Schema.NonEmptyString }),
]);
export type LiveScope = typeof LiveScope.Type;
export type LiveBox = Extract<LiveScope, { readonly kind: "bbox" }>;

const GRID_DEGREES = 0.5;
export const GB_BOX: LiveBox = { kind: "bbox", west: -8.5, south: 49.5, east: 2, north: 61 };
const down = (degrees: number): number => Math.floor(degrees / GRID_DEGREES) * GRID_DEGREES;
/** `|| 0` turns a -0 at Greenwich into 0. */
const up = (degrees: number): number => Math.ceil(degrees / GRID_DEGREES) * GRID_DEGREES || 0;

/** Grows a map view to a half-degree grid inside Great Britain, so viewers close together share one answer. `null` when it misses Britain. */
export function snapBox({ west, south, east, north }: Omit<LiveBox, "kind">): LiveBox | null {
  if (west >= east || south >= north) return null;
  if (east <= GB_BOX.west || west >= GB_BOX.east || north <= GB_BOX.south || south >= GB_BOX.north) return null;
  return {
    kind: "bbox",
    west: Math.max(GB_BOX.west, down(west)),
    south: Math.max(GB_BOX.south, down(south)),
    east: Math.min(GB_BOX.east, up(east)),
    north: Math.min(GB_BOX.north, up(north)),
  };
}

/** The one spelling of a scope: the query string, the cache key and the broadcast topic. */
export function scopeSearch(scope: LiveScope): string {
  switch (scope.kind) {
    case "gb":
      return "";
    case "area":
      return `?area=${scope.area}`;
    case "train":
      return `?train=${encodeURIComponent(scope.id)}`;
    case "bbox":
      return `?bbox=${scope.west},${scope.south},${scope.east},${scope.north}`;
  }
}

/** What the stream is asked for. With `gzip`, each frame is a binary message holding the packed JSON. */
export function streamSearch(scope: LiveScope, frames?: "gzip"): string {
  const search = scopeSearch(scope);
  return frames === undefined ? search : `${search}${search === "" ? "?" : "&"}frames=${frames}`;
}

export const LiveBerth = Schema.Struct({
  area: Schema.String,
  berth: Schema.String,
  /** A headcode or a signaller's marker. `null` when the berth has just emptied. */
  description: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(Schema.Literals(["train", "possession", "other"])),
  trainId: Schema.NullOr(Schema.String),
  since: Schema.Int,
});
export type LiveBerth = typeof LiveBerth.Type;

export const LiveSignal = Schema.Struct({
  area: Schema.String,
  signal: Schema.String,
  /** The berth a train waits in at this signal. */
  berth: Schema.NullOr(Schema.String),
  state: Schema.Literals(["danger", "clear"]),
});
export type LiveSignal = typeof LiveSignal.Type;

export const LiveRoute = Schema.Struct({
  area: Schema.String,
  from: Schema.String,
  to: Schema.String,
  isSet: Schema.Boolean,
});
export type LiveRoute = typeof LiveRoute.Type;

const contents = {
  v: Schema.Literal(WIRE_VERSION),
  at: Schema.Int,
  seq: Schema.Int,
  scope: LiveScope,
  feed: FeedHealth,
  trains: Schema.Array(LiveTrain),
  berths: Schema.Array(LiveBerth),
  signals: Schema.Array(LiveSignal),
  routes: Schema.Array(LiveRoute),
};

export const LiveSnapshot = Schema.Struct({ kind: Schema.Literal("snapshot"), ...contents });
export type LiveSnapshot = typeof LiveSnapshot.Type;

export const LiveDelta = Schema.Struct({
  kind: Schema.Literal("delta"),
  ...contents,
  /** The `seq` this builds on. A client holding any other must take a new snapshot. */
  base: Schema.Int,
  /** Trains to drop. */
  gone: Schema.Array(Schema.String),
});
export type LiveDelta = typeof LiveDelta.Type;

export const LiveEnvelope = Schema.Union([LiveSnapshot, LiveDelta]);
export type LiveEnvelope = typeof LiveEnvelope.Type;

function inScope(scope: LiveScope, train: LiveTrain): boolean {
  switch (scope.kind) {
    case "gb":
      return true;
    case "area":
      return train.berths.some(({ area }) => area === scope.area);
    case "train":
      return train.id === scope.id;
    case "bbox": {
      if (!train.segment) return false;
      // The whole stretch counts, so a train cannot cross into view between two updates.
      const { from, to } = train.segment;
      const end = to ?? from;
      return (
        Math.min(from.lon, end.lon) <= scope.east &&
        Math.max(from.lon, end.lon) >= scope.west &&
        Math.min(from.lat, end.lat) <= scope.north &&
        Math.max(from.lat, end.lat) >= scope.south
      );
    }
  }
}

function viewBerth(state: RailState, key: BerthKey, at: number): LiveBerth {
  const occupant = state.berths.get(key);
  return {
    ...splitBerthKey(key),
    description: occupant?.description ?? null,
    kind: occupant?.kind ?? null,
    trainId: occupant?.trainId ?? null,
    since: occupant?.since ?? at,
  };
}

function viewBits(state: RailState, bits: readonly SignalBit[]): { signals: LiveSignal[]; routes: LiveRoute[] } {
  const signals: LiveSignal[] = [];
  const routes: LiveRoute[] = [];
  for (const bit of bits) {
    const isOn = readSignal(state, bit);
    if (isOn === null) continue;
    if (bit.kind === "route") routes.push({ area: bit.area, from: bit.from, to: bit.to, isSet: isOn });
    else signals.push({ area: bit.area, signal: bit.signal, berth: bit.berth, state: isOn ? "clear" : "danger" });
  }
  return { signals, routes };
}

const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const berthId = (berth: LiveBerth): string => `${berth.area}:${berth.berth}`;
const signalId = (signal: LiveSignal): string => `${signal.area}:${signal.signal}`;
const routeId = (route: LiveRoute): string => `${route.area}:${route.from}>${route.to}`;

function merge<A>(held: readonly A[], changed: readonly A[], idOf: (item: A) => string): A[] {
  const all = new Map(held.map((item) => [idOf(item), item]));
  for (const item of changed) all.set(idOf(item), item);
  return [...all].toSorted(([a], [b]) => text(a, b)).map(([, item]) => item);
}

/** Whether a map would show the two the same. It leads on to a train's signalling area, but does not show its berth. */
const looksSame = (a: LiveTrain, b: LiveTrain): boolean => {
  const [lookA, lookB] = [a, b].map((train) => JSON.stringify({ ...train, berths: train.berths.map(({ area }) => area) }));
  return lookA === lookB;
};

/** A map view hears of a train again only when it would draw it differently. The others hear of every step. */
export const isMap = (scope: LiveScope): boolean => scope.kind === "gb" || scope.kind === "bbox";
const toldTo = (scope: LiveScope, { latest, drawn }: Told): LiveTrain => (isMap(scope) ? drawn : latest);

/** Everything in scope at the last delta's `seq`. */
export function takeSnapshot(
  state: RailState,
  feed: FeedHealth,
  at: number,
  scope: LiveScope = { kind: "gb" },
): LiveSnapshot {
  const trains = [...state.told.values()].map((told) => toldTo(scope, told)).filter((train) => inScope(scope, train));
  const area = scope.kind === "area" ? scope.area : null;
  const keys = area === null ? [] : [...state.berths.keys()].filter((key) => splitBerthKey(key).area === area);
  const { signals, routes } = viewBits(state, area === null ? [] : state.reference.signalsIn(area));
  return {
    kind: "snapshot",
    v: WIRE_VERSION,
    at,
    seq: state.sequence,
    scope,
    feed,
    trains: merge([], trains, (train) => train.id),
    berths: merge([], keys.map((key) => viewBerth(state, key, at)), berthId),
    signals: merge([], signals, signalId),
    routes: merge([], routes, routeId),
  };
}

/** One second's changes for the whole country. No client is sent this: `scopeDelta` cuts it down for each. */
export interface NationalDelta extends Omit<LiveDelta, "kind" | "scope"> {
  /** What viewers had been told about each train here, where they had been told anything. */
  readonly before: ReadonlyMap<string, Told>;
  /** Trains that no map would draw differently. */
  readonly undrawn: ReadonlySet<string>;
}

/** Takes every change since the last call. Call it once a second. */
export function drainDelta(state: RailState, feed: FeedHealth, at: number): NationalDelta {
  const { changed } = state;
  const trains: LiveTrain[] = [];
  const gone: string[] = [];
  const before = new Map<string, Told>();
  const undrawn = new Set<string>();
  for (const id of changed.trains) {
    const train = state.trains.get(id);
    const told = state.told.get(id);
    if (told) before.set(id, told);
    if (!train || !isRunning(train)) {
      state.told.delete(id);
      gone.push(id);
      continue;
    }
    const latest = viewTrain(state, train);
    const isUndrawn = told !== undefined && looksSame(told.drawn, latest);
    if (isUndrawn) undrawn.add(id);
    state.told.set(id, { latest, drawn: isUndrawn ? told.drawn : latest });
    trains.push(latest);
  }
  const berths = [...changed.berths].map((key) => viewBerth(state, key, at));
  const bits = [...changed.bits].flatMap((key) => {
    const [area, address, bit] = key.split(":");
    return state.reference.signalBits(area!, Number(address)).filter((candidate) => candidate.bit === Number(bit));
  });
  const { signals, routes } = viewBits(state, bits);
  changed.trains.clear();
  changed.berths.clear();
  changed.bits.clear();
  const base = state.sequence++;
  return { v: WIRE_VERSION, at, base, seq: state.sequence, feed, trains, gone, before, undrawn, berths, signals, routes };
}

/** The part of a national delta that one client needs. */
export function scopeDelta({ before, undrawn, ...delta }: NationalDelta, scope: LiveScope): LiveDelta {
  const had = (id: string): boolean => {
    const told = before.get(id);
    return told !== undefined && inScope(scope, toldTo(scope, told));
  };
  const trains: LiveTrain[] = [];
  // A train that left the scope looks the same as one that ended. One that was never in it is not mentioned.
  const gone = delta.gone.filter(had);
  for (const train of delta.trains) {
    if (isMap(scope) && undrawn.has(train.id)) continue;
    if (inScope(scope, train)) trains.push(train);
    else if (had(train.id)) gone.push(train.id);
  }
  const here = <A extends { readonly area: string }>(items: readonly A[]): readonly A[] =>
    scope.kind === "area" ? items.filter((item) => item.area === scope.area) : [];
  return {
    kind: "delta",
    ...delta,
    scope,
    trains,
    gone,
    berths: here(delta.berths),
    signals: here(delta.signals),
    routes: here(delta.routes),
  };
}

/** Moves a client's copy on by one delta. `null` means one was missed and a new snapshot is needed. */
export function applyDelta(held: LiveSnapshot, delta: LiveDelta): LiveSnapshot | null {
  if (delta.seq <= held.seq) return held;
  if (delta.base !== held.seq) return null;
  const gone = new Set(delta.gone);
  return {
    ...held,
    at: delta.at,
    seq: delta.seq,
    feed: delta.feed,
    trains: merge(held.trains.filter((train) => !gone.has(train.id)), delta.trains, (train) => train.id),
    berths: merge(held.berths, delta.berths, berthId).filter((berth) => berth.description !== null),
    signals: merge(held.signals, delta.signals, signalId),
    routes: merge(held.routes, delta.routes, routeId),
  };
}
