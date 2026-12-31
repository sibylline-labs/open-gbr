import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Hera } from "@sibylline-labs/hera";
import {
  getGbStation,
  getTopUkHubs,
  planNationalJourneys,
  toIsoDate,
  type GbStation,
  type JourneyLeg,
} from "@open-gbr/rail-core";
import type { BoardQuery } from "./contract.ts";
import type { LdbwsBoard, LdbwsService } from "./ldbws.ts";

const NEARBY_HUBS = 4;
/** About 25 miles, squared degrees. Closer hubs are other stations in the same city. */
const SAME_CITY = 0.16;
const HUB_POOL = 50;
const LAST_SEARCH_MINUTE = 1439;
/** Minutes late by train, `null` for a cancellation. Covers on time and every Delay Repay band. */
const DELAYS: ReadonlyArray<number | null> = [0, 18, 0, 34, 0, 64, null, 125];

const londonClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function londonNow(epochMs: number) {
  const parts = Object.fromEntries(londonClock.formatToParts(epochMs).map(({ type, value }) => [type, value]));
  return {
    date: toIsoDate(`${parts["year"]}-${parts["month"]}-${parts["day"]}`)!,
    minutes: Number(parts["hour"]) * 60 + Number(parts["minute"]),
  };
}

export function clock(minutes: number): string {
  const ofDay = minutes % 1440;
  return `${String(Math.floor(ofDay / 60)).padStart(2, "0")}:${String(ofDay % 60).padStart(2, "0")}`;
}

function nearestHubs(from: GbStation): readonly GbStation[] {
  const distance = (to: GbStation) => (to.lat - from.lat) ** 2 + ((to.lon - from.lon) * 0.6) ** 2;
  return getTopUkHubs(HUB_POOL)
    .filter((hub) => distance(hub) > SAME_CITY)
    .toSorted((a, b) => distance(a) - distance(b))
    .slice(0, NEARBY_HUBS);
}

function toService(station: GbStation, leg: JourneyLeg): LdbwsService {
  const seed = [...leg.uid].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const late = DELAYS[seed % DELAYS.length]!;
  const estimate = (minutes: number) =>
    late === null ? "Cancelled" : late === 0 ? "On time" : clock(minutes + late);
  const from = leg.calls.findIndex(({ crs }) => crs === station.crs);
  return {
    serviceID: leg.uid,
    operatorCode: leg.toc,
    origin: [{ locationName: station.name, crs: station.crs }],
    destination: [{ locationName: getGbStation(leg.to)?.name ?? leg.to, crs: leg.to }],
    std: clock(leg.departure),
    etd: estimate(leg.departure),
    platform: leg.calls[from]?.platform ?? null,
    isCancelled: late === null,
    subsequentCallingPoints: [
      {
        callingPoint: leg.calls.slice(from + 1).map((call) => {
          const due = call.arrival ?? call.departure ?? leg.arrival;
          return {
            crs: call.crs,
            locationName: getGbStation(call.crs)?.name ?? call.crs,
            st: clock(due),
            et: estimate(due),
            isCancelled: late === null,
          };
        }),
      },
    ],
  };
}

/**
 * A modelled board for a station the fixed fixture does not cover: the next trains the network model
 * runs from it, with invented delays. A train keeps its delay for as long as it is on the board.
 */
export const sampleBoard = Hera.fn("Darwin.sampleBoard")(function* (station: GbStation, query: BoardQuery) {
  const epochMs = yield* Clock.currentTimeMillis;
  const now = londonNow(epochMs);
  const wanted = query.to === undefined ? undefined : getGbStation(query.to);
  const destinations = query.to === undefined ? nearestHubs(station) : wanted ? [wanted] : [];

  const plans = yield* Effect.forEach(destinations, (to) =>
    planNationalJourneys({
      from: station.crs,
      to: to.crs,
      date: now.date,
      departAfter: Math.min(now.minutes, LAST_SEARCH_MINUTE),
      limit: query.rows,
    }),
  );
  const legs = new Map<string, JourneyLeg>();
  for (const plan of plans) {
    for (const { journey } of plan?.journeys ?? []) {
      const first = journey.legs.find(({ mode }) => mode === undefined || mode === "RAIL");
      if (first?.from !== station.crs) continue;
      if (query.to !== undefined && !first.calls.some(({ crs }) => crs === query.to)) continue;
      legs.set(first.uid, first);
    }
  }

  return {
    generatedAt: new Date(epochMs).toISOString(),
    locationName: station.name,
    crs: station.crs,
    trainServices: [...legs.values()]
      .toSorted((a, b) => a.departure - b.departure)
      .slice(0, query.rows)
      .map((leg) => toService(station, leg)),
  } satisfies LdbwsBoard;
});
