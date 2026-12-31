/** Works out what to say about a train from the national picture. */
import * as Schema from "effect/Schema";
import { nextBerths, splitBerthKey, type BerthKey } from "./berth-graph.ts";
import type { SignalBit } from "./reference.ts";
import type { Call, RailState, Reported, Train } from "./state.ts";

const MINUTE_MS = 60_000;
const MAX_LOOKAHEAD_BERTHS = 6;

const Text = Schema.NullOr(Schema.String);
const Epoch = Schema.NullOr(Schema.Int);

export const BerthRef = Schema.Struct({ area: Schema.String, berth: Schema.String });

/** A place on the map and when the train is there. */
export const Waypoint = Schema.Struct({
  tiploc: Schema.String,
  crs: Text,
  name: Text,
  lat: Schema.Finite,
  lon: Schema.Finite,
  at: Schema.Int,
});
export type Waypoint = typeof Waypoint.Type;

/** One running train, small enough to send for the whole country. */
export const LiveTrain = Schema.Struct({
  id: Schema.String,
  headcode: Schema.String,
  /** Darwin's id, `null` until the headcode has been matched to exactly one service. */
  rid: Text,
  /** The timetable's schedule id, which with `runDate` names one run of a train. */
  uid: Text,
  /** The service date, `YYYY-MM-DD`. */
  runDate: Text,
  operator: Text,
  isPassenger: Schema.Boolean,
  origin: Text,
  destination: Text,
  status: Schema.Literals(["running", "part-cancelled", "cancelled"]),
  /** Negative when early, `null` when no feed has said. */
  minutesLate: Schema.NullOr(Schema.Int),
  /** Darwin reports a delay without saying how long. */
  isDelayUnknown: Schema.Boolean,
  reason: Text,
  /** Berths showing the train, newest first. */
  berths: Schema.Array(BerthRef),
  /** The stretch it is on. Position it between the two by time; it needs no further updates. */
  segment: Schema.NullOr(Schema.Struct({ from: Waypoint, to: Schema.NullOr(Waypoint) })),
});
export type LiveTrain = typeof LiveTrain.Type;

const CallTime = Schema.NullOr(
  Schema.Struct({
    /** Public time where there is one, else the working time. */
    scheduled: Epoch,
    expected: Epoch,
    isActual: Schema.Boolean,
    minutesLate: Schema.NullOr(Schema.Int),
  }),
);

export const LiveTrainDetail = Schema.Struct({
  ...LiveTrain.fields,
  calls: Schema.Array(
    Schema.Struct({
      tiploc: Schema.String,
      crs: Text,
      name: Text,
      isPublic: Schema.Boolean,
      cancelled: Schema.Boolean,
      platform: Text,
      arrival: CallTime,
      departure: CallTime,
      pass: CallTime,
      /** Percent full by coach, `null` when the operator publishes none for this call. */
      loading: Schema.NullOr(Schema.Array(Schema.Struct({ coach: Schema.String, percent: Schema.Int }))),
    }),
  ),
  /** Front coach first, `null` when not published. */
  formation: Schema.NullOr(
    Schema.Array(Schema.Struct({ coach: Schema.String, travelClass: Text, toilet: Text })),
  ),
  /** The signal it is approaching. Describers report danger or not, so amber and green look the same. */
  signal: Schema.NullOr(Schema.Struct({ signal: Schema.String, state: Schema.Literals(["danger", "clear"]) })),
  /** The nearest occupied berth in front. */
  ahead: Schema.NullOr(
    Schema.Struct({
      ...BerthRef.fields,
      description: Schema.String,
      kind: Schema.Literals(["train", "possession"]),
      trainId: Text,
      berthsAway: Schema.Int,
      /** False when a junction lies between, so it may be on another route. */
      isOnlyRoute: Schema.Boolean,
    }),
  ),
});
export type LiveTrainDetail = typeof LiveTrainDetail.Type;

interface Event {
  readonly call: Call;
  readonly kind: "arrival" | "departure" | "pass";
  readonly scheduled: number;
  readonly reported: Reported | null;
}

/** Everything the train is booked to do, in order. */
function eventsOf(train: Train): Event[] {
  return train.calls.flatMap((call) => {
    const event = (kind: Event["kind"], scheduled: number | null, reported: Reported | null): Event[] =>
      scheduled === null || call.cancelled ? [] : [{ call, kind, scheduled, reported }];
    return [
      ...event("arrival", call.publicArrives ?? call.arrives, call.arrival),
      ...event("pass", call.passes, call.pass),
      ...event("departure", call.publicDeparts ?? call.departs, call.departure),
    ];
  });
}

/** Whole minutes late. `|| 0` turns the -0 of a train seconds early into 0. */
const minutesBetween = (scheduled: number, at: number): number => Math.trunc((at - scheduled) / MINUTE_MS) || 0;

function lateness(train: Train, events: readonly Event[]): { minutesLate: number | null; isDelayUnknown: boolean } {
  const done = events.findLastIndex((event) => event.reported?.isActual);
  const next = events.slice(done + 1).find((event) => event.reported !== null) ?? events[done];
  if (next?.reported?.isDelayUnknown) return { minutesLate: null, isDelayUnknown: true };
  const at = next?.reported?.at ?? null;
  return {
    minutesLate: next && at !== null ? minutesBetween(next.scheduled, at) : train.trust.minutesLate,
    isDelayUnknown: false,
  };
}

function waypoint(state: RailState, tiploc: string, at: number): Waypoint | null {
  const { lat, lon, ...place } = state.reference.place(tiploc);
  return lat === null || lon === null ? null : { ...place, lat, lon, at };
}

function segmentOf(state: RailState, train: Train, events: readonly Event[]): LiveTrain["segment"] {
  const lateMs = (lateness(train, events).minutesLate ?? 0) * MINUTE_MS;
  const timeOf = (event: Event): number => event.reported?.at ?? event.scheduled + lateMs;
  const done = events.findLastIndex((event) => event.reported?.isActual);

  let start = Math.max(done, 0);
  // Standing at a platform: it leaves this place when it is next expected to depart.
  if (events[start]?.kind === "arrival" && events[start + 1]?.call === events[start]?.call) start++;
  for (let i = Math.min(start, events.length - 1); i >= 0; i--) {
    const from = waypoint(state, events[i]!.call.tiploc, timeOf(events[i]!));
    if (!from) continue;
    for (const event of events.slice(start + 1)) {
      if (event.call.tiploc === from.tiploc) continue;
      const to = waypoint(state, event.call.tiploc, Math.max(from.at, timeOf(event)));
      if (to) return { from, to };
    }
    return { from, to: null };
  }

  const shown = train.shown[0];
  if (shown !== undefined) {
    const { area, berth } = splitBerthKey(shown);
    const anchor = state.reference.anchorOf(area, berth);
    const from = anchor && waypoint(state, anchor.tiploc, state.berths.get(shown)?.since ?? train.updatedAt);
    if (from) return { from, to: null };
  }
  const { tiploc, at } = train.trust;
  const from = tiploc !== null && at !== null ? waypoint(state, tiploc, at) : null;
  return from && { from, to: null };
}

/** On the network now: in a berth, or under way and not yet at its destination. */
export function isRunning(train: Train): boolean {
  if (train.shown.length > 0) return true;
  if (train.finished) return false;
  const events = eventsOf(train);
  const done = events.findLastIndex((event) => event.reported?.isActual);
  return events.length > 0 ? done >= 0 && done < events.length - 1 : train.trust.at !== null;
}

function statusOf(train: Train): LiveTrain["status"] {
  const cancelled = train.calls.filter((call) => call.cancelled).length;
  if (train.trust.cancelled || (cancelled > 0 && cancelled === train.calls.length)) return "cancelled";
  return cancelled > 0 ? "part-cancelled" : "running";
}

export function viewTrain(state: RailState, train: Train): LiveTrain {
  const events = eventsOf(train);
  const status = statusOf(train);
  const nameOf = (call: Call | undefined): string | null =>
    call === undefined ? null : state.reference.place(call.tiploc).name;
  const { lateReason, cancelReason } = train;
  return {
    id: train.id,
    headcode: train.headcode,
    rid: train.rid,
    uid: train.uid,
    runDate: train.runDate,
    operator: train.operator,
    isPassenger: train.isPassenger,
    origin: nameOf(train.calls[0]),
    destination: nameOf(train.calls.at(-1)),
    status,
    ...lateness(train, events),
    reason:
      status !== "running" && cancelReason !== null
        ? state.reference.cancelReason(cancelReason)
        : lateReason && state.reference.lateReason(lateReason),
    berths: train.shown.map(splitBerthKey),
    segment: segmentOf(state, train, events),
  };
}

export function readSignal(state: RailState, bit: SignalBit): boolean | null {
  const byte = state.bytes.get(`${bit.area}:${bit.address}`);
  return byte === undefined ? null : ((byte >> bit.bit) & 1) === 1;
}

/** Walks the learned berths forward to whatever stands in front of the train. */
export function findAhead(state: RailState, train: Train): LiveTrainDetail["ahead"] {
  const start = train.shown[0];
  if (start === undefined) return null;
  const visited = new Set<BerthKey>([start, train.leftBerth ?? start]);
  let frontier = [{ key: start, isOnlyRoute: true }];
  for (let berthsAway = 1; berthsAway <= MAX_LOOKAHEAD_BERTHS && frontier.length > 0; berthsAway++) {
    const reached = frontier.flatMap(({ key, isOnlyRoute }) => {
      const onward = nextBerths(state.graph, key).filter((next) => !visited.has(next));
      return onward.map((next) => ({ key: next, isOnlyRoute: isOnlyRoute && onward.length === 1 }));
    });
    for (const { key } of reached) visited.add(key);
    for (const { key, isOnlyRoute } of reached) {
      const occupant = state.berths.get(key);
      if (!occupant || occupant.kind === "other" || occupant.trainId === train.id) continue;
      const { description, kind, trainId } = occupant;
      return { ...splitBerthKey(key), description, kind, trainId, berthsAway, isOnlyRoute };
    }
    frontier = reached;
  }
  return null;
}

function callTime(scheduled: number | null, reported: Reported | null): typeof CallTime.Type {
  if (scheduled === null && reported === null) return null;
  const expected = reported?.at ?? null;
  return {
    scheduled,
    expected,
    isActual: reported?.isActual ?? false,
    minutesLate: scheduled === null || expected === null ? null : minutesBetween(scheduled, expected),
  };
}

export function viewTrainDetail(state: RailState, train: Train): LiveTrainDetail {
  const last = train.calls.findLastIndex((call) => (call.arrival ?? call.departure ?? call.pass)?.isActual);
  const formationId = train.calls.slice(Math.max(last, 0)).find((call) => call.formationId !== null)?.formationId;
  const coaches = train.formations.get(formationId ?? "");
  const shown = train.shown[0];
  const berth = shown === undefined ? null : splitBerthKey(shown);
  const bit = berth && state.reference.signalAt(berth.area, berth.berth);
  const isClear = bit && readSignal(state, bit);

  return {
    ...viewTrain(state, train),
    calls: train.calls.map((call) => {
      const { crs, name } = state.reference.place(call.tiploc);
      const { loading } = call;
      return {
        tiploc: call.tiploc,
        crs,
        name,
        isPublic: call.isPublic,
        cancelled: call.cancelled,
        platform: call.platform,
        arrival: callTime(call.publicArrives ?? call.arrives, call.arrival),
        departure: callTime(call.publicDeparts ?? call.departs, call.departure),
        pass: callTime(call.passes, call.pass),
        loading:
          loading && loading.formationId === call.formationId
            ? [...loading.percentByCoach].map(([coach, percent]) => ({ coach, percent }))
            : null,
      };
    }),
    formation: coaches ? coaches.map((coach) => ({ ...coach })) : null,
    signal:
      bit?.kind === "aspect" && isClear !== null
        ? { signal: bit.signal, state: isClear ? "clear" : "danger" }
        : null,
    ahead: findAhead(state, train),
  };
}

/** Where to draw a train at `now`, on the straight line between its two waypoints. */
export function positionAt(
  segment: NonNullable<LiveTrain["segment"]>,
  now: number,
): { readonly lat: number; readonly lon: number } {
  const { from, to } = segment;
  if (to === null || to.at <= from.at) return now < from.at || to === null ? from : to;
  const share = Math.min(1, Math.max(0, (now - from.at) / (to.at - from.at)));
  return { lat: from.lat + (to.lat - from.lat) * share, lon: from.lon + (to.lon - from.lon) * share };
}
