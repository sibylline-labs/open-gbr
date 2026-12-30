/**
 * What goes over the wire. A client takes one snapshot, then applies a delta a second. Every
 * envelope names its feed health, so rail data never travels without its provenance.
 */
import * as Schema from "effect/Schema";
import { splitBerthKey, type BerthKey } from "./berth-graph.ts";
import { FeedHealth } from "./feed-health.ts";
import type { SignalBit } from "./reference.ts";
import type { RailState } from "./state.ts";
import { isRunning, LiveTrain, readSignal, viewTrain } from "./view.ts";

export const WIRE_VERSION = 1;

/** What a client wants to hear about. The whole country carries trains only; an area adds its berths. */
export const LiveScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("gb") }),
  Schema.Struct({ kind: Schema.Literal("area"), area: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/)) }),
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
  /** Trains to drop. Some may never have been sent to this client. */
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

/** Everything in scope at the last delta's `seq`. */
export function takeSnapshot(
  state: RailState,
  feed: FeedHealth,
  at: number,
  scope: LiveScope = { kind: "gb" },
): LiveSnapshot {
  const trains: LiveTrain[] = [];
  for (const train of state.trains.values()) {
    if (!isRunning(train)) continue;
    const view = viewTrain(state, train);
    if (inScope(scope, view)) trains.push(view);
  }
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

/**
 * Takes every change since the last call as one national delta. Call it once a second, then cut it
 * down for each client with `scopeDelta`. It carries all berths, so do not send it as it is.
 */
export function drainDelta(state: RailState, feed: FeedHealth, at: number): LiveDelta {
  const { changed } = state;
  const trains: LiveTrain[] = [];
  const gone: string[] = [];
  for (const id of changed.trains) {
    const train = state.trains.get(id);
    if (train && isRunning(train)) trains.push(viewTrain(state, train));
    else gone.push(id);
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
  return {
    kind: "delta",
    v: WIRE_VERSION,
    at,
    base,
    seq: state.sequence,
    scope: { kind: "gb" },
    feed,
    trains,
    gone,
    berths,
    signals,
    routes,
  };
}

/** The part of a national delta that one client needs. */
export function scopeDelta(delta: LiveDelta, scope: LiveScope): LiveDelta {
  const inside = delta.trains.filter((train) => inScope(scope, train));
  // A train that left the scope looks the same as one that ended.
  const left = delta.trains.filter((train) => !inScope(scope, train)).map((train) => train.id);
  const gone = [...delta.gone, ...left];
  const here = <A extends { readonly area: string }>(items: readonly A[]): readonly A[] =>
    scope.kind === "area" ? items.filter((item) => item.area === scope.area) : [];
  return {
    ...delta,
    scope,
    trains: inside,
    gone: scope.kind === "train" ? gone.filter((id) => id === scope.id) : gone,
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
