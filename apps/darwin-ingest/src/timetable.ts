import type { LiveSnapshot, LiveTrain } from "@open-gbr/live-rail";
import { getGbStation, type GbStation, type StationDeparture } from "@open-gbr/rail-core";
import type { LdbwsBoard, LdbwsCallingPoint, LdbwsService } from "./ldbws.ts";
import { clock } from "./sample.ts";

/** Trains already past their booked time stay on the board while a live report says they are still here. */
export const LOOKBACK_MINUTES = 30;

type Running = ReadonlyMap<string, LiveTrain>;

/** Live trains by `uid|runDate`: the one key the timetable and the live feed share. */
export function runningByRun(snapshot: LiveSnapshot | null): Running {
  const trains = new Map<string, LiveTrain>();
  for (const train of snapshot?.trains ?? []) {
    if (train.uid !== null && train.runDate !== null) trains.set(`${train.uid}|${train.runDate}`, train);
  }
  return trains;
}

/** Darwin's own words for an estimate, so the board logic reads every source the same way. */
function estimate(scheduled: number, train: LiveTrain | undefined): string | null {
  if (train === undefined) return null;
  if (train.status === "cancelled") return "Cancelled";
  if (train.minutesLate === null) return train.isDelayUnknown ? "Delayed" : null;
  return train.minutesLate > 0 ? clock(scheduled + train.minutesLate) : "On time";
}

export function lateMinutes(train: LiveTrain | undefined): number {
  return train === undefined || train.status === "cancelled" ? 0 : Math.max(0, train.minutesLate ?? 0);
}

const nameOf = (crs: string) => getGbStation(crs)?.name ?? crs;

function toService(departure: StationDeparture, train: LiveTrain | undefined): LdbwsService {
  const cancelled = train?.status === "cancelled";
  const calls: LdbwsCallingPoint[] = departure.calls.map((call) => ({
    crs: call.crs,
    locationName: nameOf(call.crs),
    st: clock(call.arrival),
    et: estimate(call.arrival, train),
    isCancelled: cancelled,
  }));
  return {
    serviceID: departure.uid,
    operatorCode: departure.toc,
    origin: [{ locationName: nameOf(departure.origin), crs: departure.origin }],
    destination: [{ locationName: nameOf(departure.destination), crs: departure.destination }],
    std: clock(departure.departure),
    etd: estimate(departure.departure, train),
    platform: departure.platform,
    isCancelled: cancelled,
    cancelReason: cancelled ? (train?.reason ?? null) : null,
    delayReason: !cancelled ? (train?.reason ?? null) : null,
    subsequentCallingPoints: [{ callingPoint: calls }],
  };
}

/**
 * A board of real scheduled trains. A train the live feed has not reported carries no estimate: the
 * board never claims it is on time without a report saying so.
 */
export function toTimetableBoard(
  departures: readonly StationDeparture[],
  station: GbStation,
  now: { readonly date: string; readonly minutes: number },
  generatedAt: string,
  snapshot: LiveSnapshot | null,
  rows: number,
): LdbwsBoard {
  const running = runningByRun(snapshot);
  const services = departures
    .map((departure) => ({ departure, train: running.get(`${departure.uid}|${now.date}`) }))
    .filter(({ departure, train }) => departure.departure + lateMinutes(train) >= now.minutes)
    .slice(0, rows)
    .map(({ departure, train }) => toService(departure, train));
  return { generatedAt, locationName: station.name, crs: station.crs, trainServices: services };
}
