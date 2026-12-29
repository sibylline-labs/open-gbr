/** Public read-only routes. No `cloudflare:workers` import, so the local server can run them too. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { publicRoute } from "@sibylline-labs/hera/routes";
import {
  CrsCode,
  findFares,
  formatGbp,
  planJourneys,
  searchStations,
  toIsoDate,
  type FareQuote,
  type IsoDate,
  type Journey,
  type RailDataset,
} from "../../../packages/rail-core/src/index.ts";
import { currentDataset } from "./dataset.ts";

const service = "open-gbr-journey";

export class StationNotFoundError extends HeraError.define("StationNotFoundError", {
  code: "not_found",
  status: 404,
  publicMessage: "No station in the loaded timetable has that CRS code",
  fields: { crs: Schema.String },
}) {}

const TravelDate = Schema.String.check(
  Schema.makeFilter((text: string) => toIsoDate(text) !== null, { expected: "a YYYY-MM-DD date" }),
);
const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));
/** 1 to 20. */
const Limit = Schema.String.check(Schema.isPattern(/^([1-9]|1\d|20)$/));

const DEFAULT_JOURNEYS = 5;
const DEFAULT_STATIONS = 10;

const requireStation = heraFn("Journey.requireStation")(function* (
  dataset: RailDataset,
  crs: string,
) {
  const station = dataset.stations.get(crs);
  if (!station) return yield* new StationNotFoundError({ crs });
  return { crs: station.crs, name: station.name };
});

/** The `TravelDate` check has already accepted the text. */
function travelDate(text: string): IsoDate {
  return text as IsoDate;
}

function clock(minutes: number): string {
  const ofDay = ((minutes % 1440) + 1440) % 1440;
  const hours = String(Math.floor(ofDay / 60)).padStart(2, "0");
  return `${hours}:${String(ofDay % 60).padStart(2, "0")}`;
}

/** Local railway time; `dayOffset` is 1 when the time falls on the morning after the search date. */
function moment(minutes: number) {
  return { time: clock(minutes), dayOffset: Math.floor(minutes / 1440) };
}

function optionalMoment(minutes: number | null) {
  return minutes === null ? null : moment(minutes);
}

function fareBody(fare: FareQuote) {
  const { pence, ...rest } = fare;
  return { amountPence: pence, display: formatGbp(pence), ...rest };
}

function journeyBody(dataset: RailDataset, journey: Journey) {
  const name = (crs: string) => ({ crs, name: dataset.stations.get(crs)?.name ?? crs });
  return {
    departure: moment(journey.departure),
    arrival: moment(journey.arrival),
    durationMinutes: journey.arrival - journey.departure,
    changes: journey.changes,
    legs: journey.legs.map((leg) => ({
      trainUid: leg.uid,
      toc: leg.toc,
      from: name(leg.from),
      to: name(leg.to),
      departure: moment(leg.departure),
      arrival: moment(leg.arrival),
      calls: leg.calls.map((call) => ({
        ...name(call.crs),
        arrival: optionalMoment(call.arrival),
        departure: optionalMoment(call.departure),
        platform: call.platform,
      })),
    })),
  };
}

function coverage({ validFrom, validTo }: RailDataset) {
  return { validFrom, validTo };
}

export const stationsRoute = publicRoute({
  name: "Journey.stations",
  method: "GET",
  path: "/v1/stations",
  service,
  strictQuery: true,
  query: Schema.Struct({
    q: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(40)),
    limit: Schema.optionalKey(Limit),
  }),
  handler: ({ query }) =>
    Effect.map(currentDataset, (dataset) => ({
      stations: searchStations(dataset, query.q, Number(query.limit ?? DEFAULT_STATIONS)),
    })),
});

export const faresRoute = publicRoute({
  name: "Journey.fares",
  method: "GET",
  path: "/v1/fares",
  service,
  strictQuery: true,
  query: Schema.Struct({ from: CrsCode, to: CrsCode, date: TravelDate }),
  handler: ({ query }) =>
    heraFn("Journey.findFares")(function* () {
      const dataset = yield* currentDataset;
      const from = yield* requireStation(dataset, query.from);
      const to = yield* requireStation(dataset, query.to);
      const fares = findFares(dataset, from.crs, to.crs, travelDate(query.date));
      return { from, to, date: query.date, fares: fares.map(fareBody) };
    })(),
});

export const journeySearchRoute = publicRoute({
  name: "Journey.search",
  method: "GET",
  path: "/v1/journeys/search",
  service,
  strictQuery: true,
  query: Schema.Struct({
    from: CrsCode,
    to: CrsCode,
    date: TravelDate,
    departAfter: Schema.optionalKey(ClockTime),
    limit: Schema.optionalKey(Limit),
  }),
  handler: ({ query }) =>
    heraFn("Journey.searchJourneys")(function* () {
      const dataset = yield* currentDataset;
      const from = yield* requireStation(dataset, query.from);
      const to = yield* requireStation(dataset, query.to);
      const date = travelDate(query.date);
      const [hours = "0", minutes = "0"] = (query.departAfter ?? "00:00").split(":");
      const journeys = planJourneys(dataset, {
        from: from.crs,
        to: to.crs,
        date,
        departAfter: Number(hours) * 60 + Number(minutes),
        limit: Number(query.limit ?? DEFAULT_JOURNEYS),
      });
      const oneWay = findFares(dataset, from.crs, to.crs, date).filter(
        ({ ticket }) => ticket.kind === "single",
      );
      return {
        from,
        to,
        date: query.date,
        timetable: coverage(dataset),
        journeys: journeys.map((journey) => journeyBody(dataset, journey)),
        fares: oneWay.map(fareBody),
      };
    })(),
});

export const healthRoute = publicRoute({
  name: "Journey.health",
  method: "GET",
  path: "/healthz",
  service,
  handler: () => Effect.succeed({ ok: true, service }),
});

export const journeyRoutes = [healthRoute, stationsRoute, faresRoute, journeySearchRoute];
