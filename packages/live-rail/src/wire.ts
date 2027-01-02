/**
 * What goes over the wire. A client takes one snapshot, then applies a delta a second. Every
 * envelope names its feed health, so rail data never travels without its provenance.
 */
import * as Schema from "effect/Schema";
import { splitBerthKey, type BerthKey } from "./berth-graph.ts";
import { FeedHealth } from "./feed-health.ts";
import type { SignalBit } from "./reference.ts";
import type { RailState, Told } from "./state.ts";
import { isRunning, LiveTrain, readSignal, viewTrain, BerthRef, type Waypoint } from "./view.ts";

export const WIRE_VERSION = 1;

/** How stream frames travel. Without it, frames are plain JSON; `gzip` packs that JSON; `gzip-compact` adds per-stream place and name tables. */
export const FrameFormat = Schema.Literals(["gzip", "gzip-compact"]);
export type FrameFormat = typeof FrameFormat.Type;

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

/** What the stream is asked for. With `gzip` or `gzip-compact`, each frame is a binary message holding packed JSON. */
export function streamSearch(scope: LiveScope, frames?: FrameFormat): string {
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

const NullableText = Schema.NullOr(Schema.String);
/** `[tiploc, crs, name, lat, lon]`, sent once per stream and referred to by index. */
export const WirePlace = Schema.Tuple([Schema.String, NullableText, NullableText, Schema.Finite, Schema.Finite]);
export type WirePlace = typeof WirePlace.Type;
/** `[placeIndex, at]` pointing into the stream's place table. */
export const WireWaypoint = Schema.Tuple([Schema.Int, Schema.Int]);
export type WireWaypoint = typeof WireWaypoint.Type;
export const WireSegment = Schema.Struct({
  from: WireWaypoint,
  to: Schema.optionalKey(WireWaypoint),
});
export type WireSegment = typeof WireSegment.Type;

/** A running train with default fields omitted and places and station names referred to by table index. */
export const CompactTrain = Schema.Struct({
  id: Schema.String,
  headcode: Schema.String,
  rid: Schema.optionalKey(Schema.String),
  uid: Schema.optionalKey(Schema.String),
  runDate: Schema.optionalKey(Schema.String),
  operator: Schema.optionalKey(Schema.String),
  isPassenger: Schema.optionalKey(Schema.Literal(true)),
  origin: Schema.optionalKey(Schema.Int),
  destination: Schema.optionalKey(Schema.Int),
  status: Schema.optionalKey(Schema.Literals(["part-cancelled", "cancelled"])),
  minutesLate: Schema.optionalKey(Schema.Int),
  isDelayUnknown: Schema.optionalKey(Schema.Literal(true)),
  reason: Schema.optionalKey(Schema.String),
  berths: Schema.Array(BerthRef),
  segment: Schema.optionalKey(WireSegment),
});
export type CompactTrain = typeof CompactTrain.Type;

const compactContents = {
  v: Schema.Literal(WIRE_VERSION),
  at: Schema.Int,
  seq: Schema.Int,
  scope: LiveScope,
  feed: FeedHealth,
  places: Schema.optionalKey(Schema.Array(WirePlace)),
  names: Schema.optionalKey(Schema.Array(Schema.String)),
  trains: Schema.Array(CompactTrain),
  berths: Schema.optionalKey(Schema.Array(LiveBerth)),
  signals: Schema.optionalKey(Schema.Array(LiveSignal)),
  routes: Schema.optionalKey(Schema.Array(LiveRoute)),
};

export const CompactSnapshot = Schema.Struct({ kind: Schema.Literal("snapshot"), ...compactContents });
export type CompactSnapshot = typeof CompactSnapshot.Type;

export const CompactDelta = Schema.Struct({
  kind: Schema.Literal("delta"),
  ...compactContents,
  base: Schema.Int,
  gone: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CompactDelta = typeof CompactDelta.Type;

export const CompactEnvelope = Schema.Union([CompactSnapshot, CompactDelta]);
export type CompactEnvelope = typeof CompactEnvelope.Type;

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

export interface WireEncoder {
  /** Encodes a snapshot carrying the full accumulated place and name tables. */
  readonly snapshot: (snapshot: LiveSnapshot) => CompactSnapshot;
  /** Encodes one delta carrying only newly seen places and names since the last call. */
  readonly delta: (delta: LiveDelta) => CompactDelta;
}

const placeKey = (wp: Waypoint): string => JSON.stringify([wp.tiploc, wp.crs, wp.name, wp.lat, wp.lon]);

/** Packs snapshots and deltas for one stream topic using append-only place and station-name tables. */
export function createWireEncoder(): WireEncoder {
  const places: WirePlace[] = [];
  const placeIds = new Map<string, number>();
  const names: string[] = [];
  const nameIds = new Map<string, number>();
  let seeded = false;

  const packTrains = (
    trains: readonly LiveTrain[],
    shared: boolean,
  ): {
    readonly trains: CompactTrain[];
    readonly addedPlaces: WirePlace[];
    readonly addedNames: string[];
  } => {
    const addedPlaces: WirePlace[] = [];
    const addedNames: string[] = [];
    const localPlaceIds = shared ? null : new Map<string, number>();
    const localNameIds = shared ? null : new Map<string, number>();

    const placeRef = (wp: Waypoint): WireWaypoint => {
      const key = placeKey(wp);
      let idx = placeIds.get(key) ?? localPlaceIds?.get(key);
      if (idx === undefined) {
        const entry: WirePlace = [wp.tiploc, wp.crs, wp.name, wp.lat, wp.lon];
        if (shared) {
          idx = places.length;
          places.push(entry);
          placeIds.set(key, idx);
        } else {
          idx = places.length + addedPlaces.length;
          localPlaceIds!.set(key, idx);
        }
        addedPlaces.push(entry);
      }
      return [idx, wp.at];
    };

    const nameRef = (name: string): number => {
      let idx = nameIds.get(name) ?? localNameIds?.get(name);
      if (idx === undefined) {
        if (shared) {
          idx = names.length;
          names.push(name);
          nameIds.set(name, idx);
        } else {
          idx = names.length + addedNames.length;
          localNameIds!.set(name, idx);
        }
        addedNames.push(name);
      }
      return idx;
    };

    const packed = trains.map((train): CompactTrain => {
      const out: {
        id: string;
        headcode: string;
        rid?: string;
        uid?: string;
        runDate?: string;
        operator?: string;
        isPassenger?: true;
        origin?: number;
        destination?: number;
        status?: "part-cancelled" | "cancelled";
        minutesLate?: number;
        isDelayUnknown?: true;
        reason?: string;
        berths: LiveTrain["berths"];
        segment?: WireSegment;
      } = {
        id: train.id,
        headcode: train.headcode,
        berths: train.berths,
      };
      if (train.rid !== null) out.rid = train.rid;
      if (train.uid !== null) out.uid = train.uid;
      if (train.runDate !== null) out.runDate = train.runDate;
      if (train.operator !== null) out.operator = train.operator;
      if (train.isPassenger) out.isPassenger = true;
      if (train.origin !== null) out.origin = nameRef(train.origin);
      if (train.destination !== null) out.destination = nameRef(train.destination);
      if (train.status !== "running") out.status = train.status;
      if (train.minutesLate !== null) out.minutesLate = train.minutesLate;
      if (train.isDelayUnknown) out.isDelayUnknown = true;
      if (train.reason !== null) out.reason = train.reason;
      if (train.segment !== null) {
        const from = placeRef(train.segment.from);
        out.segment = train.segment.to === null ? { from } : { from, to: placeRef(train.segment.to) };
      }
      return out;
    });

    return { trains: packed, addedPlaces, addedNames };
  };

  return {
    snapshot: (snapshot) => {
      // Only the first snapshot on a fresh topic may seed the shared tables; later snapshots never mutate
      // shared indices so already-connected subscribers cannot observe an index they were never sent.
      const seedShared = !seeded && places.length === 0 && names.length === 0;
      const { trains, addedPlaces, addedNames } = packTrains(snapshot.trains, seedShared);
      seeded = true;
      const allPlaces = seedShared ? places.slice() : addedPlaces.length > 0 ? [...places, ...addedPlaces] : places.slice();
      const allNames = seedShared ? names.slice() : addedNames.length > 0 ? [...names, ...addedNames] : names.slice();
      return {
        kind: "snapshot",
        v: snapshot.v,
        at: snapshot.at,
        seq: snapshot.seq,
        scope: snapshot.scope,
        feed: snapshot.feed,
        ...(allPlaces.length > 0 ? { places: allPlaces } : {}),
        ...(allNames.length > 0 ? { names: allNames } : {}),
        trains,
        ...(snapshot.berths.length > 0 ? { berths: snapshot.berths } : {}),
        ...(snapshot.signals.length > 0 ? { signals: snapshot.signals } : {}),
        ...(snapshot.routes.length > 0 ? { routes: snapshot.routes } : {}),
      };
    },
    delta: (delta) => {
      seeded = true;
      const { trains, addedPlaces, addedNames } = packTrains(delta.trains, true);
      return {
        kind: "delta",
        v: delta.v,
        at: delta.at,
        base: delta.base,
        seq: delta.seq,
        scope: delta.scope,
        feed: delta.feed,
        ...(addedPlaces.length > 0 ? { places: addedPlaces } : {}),
        ...(addedNames.length > 0 ? { names: addedNames } : {}),
        trains,
        ...(delta.berths.length > 0 ? { berths: delta.berths } : {}),
        ...(delta.signals.length > 0 ? { signals: delta.signals } : {}),
        ...(delta.routes.length > 0 ? { routes: delta.routes } : {}),
        ...(delta.gone.length > 0 ? { gone: delta.gone } : {}),
      };
    },
  };
}

export interface WireDecoder {
  /** Applies a compact snapshot or delta. Returns `null` on a sequence gap or invalid index without mutating its tables. */
  readonly apply: (held: LiveSnapshot | null, frame: CompactEnvelope) => LiveSnapshot | null;
}

function resolveTrains(
  trains: readonly CompactTrain[],
  places: readonly WirePlace[],
  names: readonly string[],
): LiveTrain[] | null {
  const placeAt = ([idx, at]: WireWaypoint): Waypoint | null => {
    const place = idx >= 0 && idx < places.length ? places[idx] : undefined;
    return place === undefined ? null : { tiploc: place[0], crs: place[1], name: place[2], lat: place[3], lon: place[4], at };
  };
  const nameAt = (idx: number | undefined): { readonly ok: true; readonly value: string | null } | { readonly ok: false } => {
    if (idx === undefined) return { ok: true, value: null };
    const value = idx >= 0 && idx < names.length ? names[idx] : undefined;
    return value === undefined ? { ok: false } : { ok: true, value };
  };

  const decoded: LiveTrain[] = [];
  for (const train of trains) {
    const origin = nameAt(train.origin);
    if (!origin.ok) return null;
    const destination = nameAt(train.destination);
    if (!destination.ok) return null;
    let segment: LiveTrain["segment"] = null;
    if (train.segment !== undefined) {
      const from = placeAt(train.segment.from);
      if (from === null) return null;
      let to: Waypoint | null = null;
      if (train.segment.to !== undefined) {
        to = placeAt(train.segment.to);
        if (to === null) return null;
      }
      segment = { from, to };
    }
    decoded.push({
      id: train.id,
      headcode: train.headcode,
      rid: train.rid ?? null,
      uid: train.uid ?? null,
      runDate: train.runDate ?? null,
      operator: train.operator ?? null,
      isPassenger: train.isPassenger ?? false,
      origin: origin.value,
      destination: destination.value,
      status: train.status ?? "running",
      minutesLate: train.minutesLate ?? null,
      isDelayUnknown: train.isDelayUnknown ?? false,
      reason: train.reason ?? null,
      berths: train.berths,
      segment,
    });
  }
  return decoded;
}

/** Unpacks compact stream frames back into hydrated snapshots, failing closed to `null` on missing indices or gaps. */
export function createWireDecoder(): WireDecoder {
  let places: WirePlace[] = [];
  let names: string[] = [];

  return {
    apply: (held, frame) => {
      if (frame.kind === "snapshot") {
        const nextPlaces = frame.places ? [...frame.places] : [];
        const nextNames = frame.names ? [...frame.names] : [];
        const trains = resolveTrains(frame.trains, nextPlaces, nextNames);
        if (trains === null) return null;
        places = nextPlaces;
        names = nextNames;
        return {
          kind: "snapshot",
          v: frame.v,
          at: frame.at,
          seq: frame.seq,
          scope: frame.scope,
          feed: frame.feed,
          trains,
          berths: frame.berths ?? [],
          signals: frame.signals ?? [],
          routes: frame.routes ?? [],
        };
      }
      if (held === null) return null;
      if (frame.seq <= held.seq) return held;
      if (frame.base !== held.seq) return null;
      const nextPlaces = frame.places && frame.places.length > 0 ? [...places, ...frame.places] : places;
      const nextNames = frame.names && frame.names.length > 0 ? [...names, ...frame.names] : names;
      const trains = resolveTrains(frame.trains, nextPlaces, nextNames);
      if (trains === null) return null;
      places = nextPlaces;
      names = nextNames;
      return applyDelta(held, {
        kind: "delta",
        v: frame.v,
        at: frame.at,
        base: frame.base,
        seq: frame.seq,
        scope: frame.scope,
        feed: frame.feed,
        trains,
        berths: frame.berths ?? [],
        signals: frame.signals ?? [],
        routes: frame.routes ?? [],
        gone: frame.gone ?? [],
      });
    },
  };
}
