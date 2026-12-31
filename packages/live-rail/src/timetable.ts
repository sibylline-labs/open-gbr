/**
 * The published timetable, as far as live running can use it. Trips name stations by CRS and book minutes, so a train
 * is found by uid where that works and otherwise by where TRUST says it was and when it was booked to be.
 */
import type { DayTrip } from "@open-gbr/rail-core";
import type { DarwinCall } from "./feeds/darwin.ts";
import type { RailReference } from "./reference.ts";
import { ukOffsetMs, ukWallToEpoch } from "./time.ts";

const MINUTE_MS = 60_000;
/** Larger than the latest booked minute of a train that started the day before. */
const MINUTE_SPAN = 4_096;

export interface TimetableDay {
  readonly date: string;
  readonly trips: ReadonlyMap<string, DayTrip>;
  /** Trips by station and booked minute, for every call. */
  readonly stops: ReadonlyMap<number, readonly DayTrip[]>;
  readonly stationIds: ReadonlyMap<string, number>;
}

/** A trip that may be the train being looked at. */
export interface TimetableMatch {
  readonly date: string;
  readonly trip: DayTrip;
}

export function indexTimetable(date: string, trips: ReadonlyMap<string, DayTrip>): TimetableDay {
  const stationIds = new Map<string, number>();
  const stops = new Map<number, DayTrip[]>();
  for (const trip of trips.values()) {
    for (const call of trip.calls) {
      let id = stationIds.get(call.crs);
      if (id === undefined) stationIds.set(call.crs, (id = stationIds.size));
      for (const minute of new Set([call.arrives, call.departs])) {
        if (minute < 0 || minute >= MINUTE_SPAN) continue;
        const key = id * MINUTE_SPAN + minute;
        const held = stops.get(key);
        if (held) held.push(trip);
        else stops.set(key, [trip]);
      }
    }
  }
  return { date, trips, stops, stationIds };
}

/** Minutes after the date's midnight by UK wall clock, which is how the timetable books them. */
function minuteOn(date: string, epoch: number): number {
  return Math.floor((epoch + ukOffsetMs(epoch) - Date.parse(`${date}T00:00:00Z`)) / MINUTE_MS);
}

/** The instant a booked minute falls on. Minutes past 1440 belong to the next day. */
function epochOf(date: string, minute: number): number {
  return ukWallToEpoch(Date.parse(`${date}T00:00:00Z`) + minute * MINUTE_MS);
}

/** Trips that call at a station at a booked time, on any of the days held. */
export function tripsAt(days: readonly TimetableDay[], crs: string, bookedAt: number): readonly TimetableMatch[] {
  const found: TimetableMatch[] = [];
  for (const day of days) {
    const id = day.stationIds.get(crs);
    const minute = minuteOn(day.date, bookedAt);
    if (id === undefined || minute < 0 || minute >= MINUTE_SPAN) continue;
    for (const trip of day.stops.get(id * MINUTE_SPAN + minute) ?? []) found.push({ date: day.date, trip });
  }
  return found;
}

/**
 * The trip's calls as Darwin would give them. A station that CORPUS gives no place for is left out, since nothing
 * could be drawn there, and is counted so that the gap is visible.
 */
export function callsOf(
  { date, trip }: TimetableMatch,
  reference: RailReference,
): { readonly calls: readonly DarwinCall[]; readonly unplaced: number } {
  const calls: DarwinCall[] = [];
  let unplaced = 0;
  const last = trip.calls.length - 1;
  trip.calls.forEach((call, index) => {
    const tiploc = reference.tiplocOfCrs(call.crs);
    if (tiploc === null) {
      unplaced++;
      return;
    }
    const arrives = index === 0 ? null : epochOf(date, call.arrives);
    const departs = index === last ? null : epochOf(date, call.departs);
    calls.push({
      key: `${tiploc}|${arrives ?? ""}|${departs ?? ""}|`,
      tiploc,
      isPublic: call.canBoard || call.canAlight,
      arrives,
      departs,
      passes: null,
      publicArrives: call.canAlight ? arrives : null,
      publicDeparts: call.canBoard ? departs : null,
      cancelled: false,
      formationId: null,
    });
  });
  return { calls, unplaced };
}
