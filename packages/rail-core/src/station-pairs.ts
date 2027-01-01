/** Which real stations to search for a city, and how to show the journeys between them in one list. Pure: no I/O. */
import { findNationalRoute } from "./network/graph.ts";

/** One real station at each end. */
export interface StationPair {
  readonly from: string;
  readonly to: string;
}

/** Pairs searched for one direction of a city search. Each costs a whole single search. */
export const MAX_STATION_PAIRS = 4;
const CHANGE_MINUTES = 10;

function modelMinutes({ from, to }: StationPair): number {
  const route = findNationalRoute(from, to);
  if (!route) return Number.POSITIVE_INFINITY;
  return route.segments.reduce((sum, { totalMinutes }) => sum + totalMinutes + CHANGE_MINUTES, 0);
}

function quickest(pairs: readonly StationPair[], limit: number): readonly StationPair[] {
  return pairs
    .map((pair) => ({ pair, minutes: modelMinutes(pair) }))
    .filter(({ minutes }) => Number.isFinite(minutes))
    .toSorted((a, b) => a.minutes - b.minutes)
    .slice(0, limit)
    .map(({ pair }) => pair);
}

/**
 * The quickest pairs on the modelled network, for when no timetable says which stations are served. Ranks the
 * origins against the principal destination and then the destinations, because every route is a graph search.
 */
export function rankStationPairs(from: readonly string[], to: readonly string[], limit = MAX_STATION_PAIRS): readonly StationPair[] {
  const principal = to[0];
  if (principal === undefined) return [];
  const origins = quickest(from.map((crs) => ({ from: crs, to: principal })), limit).map((pair) => pair.from);
  const best = origins[0];
  if (best === undefined) return [];
  const destinations = quickest(to.map((crs) => ({ from: best, to: crs })), limit);
  return quickest([...destinations, ...origins.slice(1).map((crs) => ({ from: crs, to: principal }))], limit);
}

/** What the ranking needs to know of a journey. Times are minutes after midnight of the search date. */
export interface PairedJourney {
  readonly departure: number;
  readonly arrival: number;
  readonly changes: number;
  /** What the party pays at the least, or `null` when nothing is sold on it. */
  readonly pence: number | null;
  /** The trains ridden, in order. Two pairs on one train have the same. */
  readonly trains: string;
}

function beats(b: PairedJourney, a: PairedJourney): boolean {
  const [pa, pb] = [a.pence ?? Number.POSITIVE_INFINITY, b.pence ?? Number.POSITIVE_INFINITY];
  const noWorse = b.departure >= a.departure && b.arrival <= a.arrival && b.changes <= a.changes && pb <= pa;
  return noWorse && (b.departure > a.departure || b.arrival < a.arrival || b.changes < a.changes || pb < pa);
}

/**
 * One list, by departure time, of the journeys found for each pair. `lists` come principal stations first, and a
 * train found for two pairs is kept for the first. A journey is left out when another leaves no earlier, arrives no
 * later, changes no more and costs no more, so a cheap slow train stays beside a quick dear one.
 *
 * A list cut short at `limit` says nothing of later trains. The result stops where the first such list does, so that
 * asking again from its last departure misses none.
 */
export function mergeStationPairs<J extends PairedJourney>(lists: readonly (readonly J[])[], limit: number): readonly J[] {
  const known = Math.min(...lists.map((list) => (list.length < limit ? Number.POSITIVE_INFINITY : (list.at(-1)?.departure ?? 0))));
  const byTrain = new Map<string, J>();
  for (const journey of lists.flat()) {
    if (journey.departure <= known && !byTrain.has(journey.trains)) byTrain.set(journey.trains, journey);
  }
  const shown = [...byTrain.values()];
  return shown
    .filter((a) => !shown.some((b) => beats(b, a)))
    .toSorted((a, b) => a.departure - b.departure || a.arrival - b.arrival)
    .slice(0, limit);
}
