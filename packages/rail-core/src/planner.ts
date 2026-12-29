/** Journey planning over a `RailDataset` with the connection scan algorithm. */
import { tripsOn, type RailDataset, type Trip, type TripCall } from "./dataset.ts";
import { addDays, type IsoDate } from "./feeds/fixed-width.ts";

const MINUTES_PER_DAY = 1440;

/** Times are minutes past midnight of the search date; the next morning is over 1439. */
export interface JourneyLeg {
  readonly uid: string;
  readonly headcode: string | null;
  readonly toc: string | null;
  readonly from: string;
  readonly to: string;
  readonly departure: number;
  readonly arrival: number;
  readonly calls: readonly {
    readonly crs: string;
    readonly arrival: number | null;
    readonly departure: number | null;
    readonly platform: string | null;
  }[];
}

export interface Journey {
  readonly departure: number;
  readonly arrival: number;
  readonly changes: number;
  readonly legs: readonly JourneyLeg[];
}

export interface JourneySearch {
  readonly from: string;
  readonly to: string;
  readonly date: IsoDate;
  /** Minutes past midnight. */
  readonly departAfter: number;
  readonly limit: number;
}

/** One hop between consecutive calls of a train. */
interface Connection {
  readonly train: number;
  readonly trip: Trip;
  readonly index: number;
  readonly from: TripCall;
  readonly to: TripCall;
  readonly departure: number;
  readonly arrival: number;
}

interface Arrival {
  readonly at: number;
  readonly boarded: Connection;
  readonly alighted: Connection;
}

function shift(call: TripCall, minutes: number): TripCall {
  return {
    ...call,
    arrival: call.arrival === null ? null : call.arrival + minutes,
    departure: call.departure === null ? null : call.departure + minutes,
  };
}

/** Hops of the day's trains, plus those of the day before that are still running after midnight. */
function connectionsOn(dataset: RailDataset, date: IsoDate): readonly Connection[] {
  const yesterday = tripsOn(dataset, addDays(date, -1)).map((trip) => ({
    ...trip,
    calls: trip.calls.map((call) => shift(call, -MINUTES_PER_DAY)),
  }));
  const connections: Connection[] = [];
  [...yesterday, ...tripsOn(dataset, date)].forEach((trip, train) => {
    for (let index = 0; index + 1 < trip.calls.length; index++) {
      const from = trip.calls[index]!;
      const to = trip.calls[index + 1]!;
      const departure = from.departure ?? from.arrival;
      const arrival = to.arrival ?? to.departure;
      if (departure === null || arrival === null || departure < 0) continue;
      connections.push({ train, trip, index, from, to, departure, arrival });
    }
  });
  return connections.toSorted((a, b) => a.departure - b.departure || a.arrival - b.arrival);
}

function toLeg({ boarded, alighted }: Arrival): JourneyLeg {
  const { uid, headcode, toc, calls } = boarded.trip;
  return {
    uid,
    headcode,
    toc,
    from: boarded.from.crs,
    to: alighted.to.crs,
    departure: boarded.departure,
    arrival: alighted.arrival,
    calls: calls
      .slice(boarded.index, alighted.index + 2)
      .map(({ crs, arrival, departure, platform }) => ({ crs, arrival, departure, platform })),
  };
}

function earliestArrival(
  dataset: RailDataset,
  connections: readonly Connection[],
  from: string,
  to: string,
  departAfter: number,
): Journey | null {
  const reached = new Map<string, Arrival>();
  const aboard = new Map<number, Connection>();
  const readyAt = (crs: string): number => {
    if (crs === from) return departAfter;
    const arrival = reached.get(crs);
    if (!arrival) return Number.POSITIVE_INFINITY;
    return arrival.at + (dataset.stations.get(crs)?.changeMinutes ?? 0);
  };

  for (const hop of connections) {
    if (hop.departure >= (reached.get(to)?.at ?? Number.POSITIVE_INFINITY)) break;
    let boarded = aboard.get(hop.train);
    if (!boarded) {
      if (!hop.from.canBoard || hop.departure < readyAt(hop.from.crs)) continue;
      boarded = hop;
      aboard.set(hop.train, hop);
    }
    const { crs, canAlight } = hop.to;
    if (!canAlight || crs === from) continue;
    if (hop.arrival < (reached.get(crs)?.at ?? Number.POSITIVE_INFINITY)) {
      reached.set(crs, { at: hop.arrival, boarded, alighted: hop });
    }
  }

  const legs: JourneyLeg[] = [];
  for (let crs = to; crs !== from; ) {
    const arrival = reached.get(crs);
    if (!arrival) return null;
    legs.unshift(toLeg(arrival));
    crs = arrival.boarded.from.crs;
  }
  return {
    departure: legs[0]!.departure,
    arrival: legs.at(-1)!.arrival,
    changes: legs.length - 1,
    legs,
  };
}

/**
 * Up to `limit` journeys in departure order. A journey is left out when another leaves no earlier,
 * arrives no later and needs no more changes.
 */
export function planJourneys(dataset: RailDataset, search: JourneySearch): readonly Journey[] {
  const { from, to, date, departAfter, limit } = search;
  if (from === to) return [];
  const connections = connectionsOn(dataset, date);
  let journeys: Journey[] = [];
  let after = departAfter;
  while (after < MINUTES_PER_DAY) {
    const next = earliestArrival(dataset, connections, from, to, after);
    if (!next || next.departure >= MINUTES_PER_DAY) break;
    // Arrivals never get earlier, so a journey is settled once a later arrival has been seen.
    journeys = journeys.filter(
      (held) => held.arrival < next.arrival || held.changes < next.changes,
    );
    journeys.push(next);
    if (journeys.length > limit && next.arrival > journeys[limit - 1]!.arrival) break;
    after = next.departure + 1;
  }
  return journeys.slice(0, limit);
}
