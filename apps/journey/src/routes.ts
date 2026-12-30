/** Public read-only routes. No `cloudflare:workers` import, so the local server can run them too. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { publicRoute } from "@sibylline-labs/hera/routes";
import {
  CrsCode,
  RailcardQuerySchema,
  evaluateRailcardDiscount,
  findFares,
  formatGbp,
  normalizeRailcardCode,
  optimizeJourneySplit,
  planJourneys,
  searchStations,
  toIsoDate,
  type FareQuote,
  type IsoDate,
  type Journey,
  type JourneySplitResult,
  type Minted,
  type Pence,
  type RailDataset,
  type RailcardDiscountResult,
} from "@open-gbr/rail-core";
import { seedJourneySource, type JourneyDatasetSource } from "./dataset.ts";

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
const DEFAULT_FARES_DEPART_MINUTES = 600;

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

function parseClockMinutes(text: string): number {
  const [hours = "0", minutes = "0"] = text.split(":");
  return Number(hours) * 60 + Number(minutes);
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

function fareBody(fare: FareQuote, discount?: RailcardDiscountResult) {
  const { pence, ...rest } = fare;
  if (!discount) {
    return { amountPence: pence, display: formatGbp(pence), ...rest };
  }
  return {
    amountPence: discount.discountedPence,
    display: formatGbp(discount.discountedPence),
    originalPence: discount.originalPence,
    discountPence: discount.discountPence,
    railcard: {
      code: discount.railcard,
      eligible: discount.eligible,
      reason: discount.reason,
      minimumFarePence: discount.minimumFarePence,
      minimumFareApplied: discount.minimumFareApplied,
      julyAugustExempt: discount.julyAugustExempt,
    },
    ...rest,
  };
}

function splitTicketBody(dataset: RailDataset, split: JourneySplitResult) {
  const name = (crs: string) => ({ crs, name: dataset.stations.get(crs)?.name ?? crs });
  const throughPence: Minted<Pence> | null = split.throughPence;
  const splitPence: Minted<Pence> | null = split.splitPence;
  const savingsPence: Minted<Pence> = split.savingsPence;
  const bookingFeePence: Minted<Pence> = split.bookingFeePence;

  return {
    throughPence,
    throughDisplay: throughPence !== null ? formatGbp(throughPence) : null,
    splitPence,
    splitDisplay: splitPence !== null ? formatGbp(splitPence) : null,
    savingsPence,
    savingsDisplay: formatGbp(savingsPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    isSplit: split.isSplit,
    splitStations: split.splitStations,
    railcard: split.railcard,
    routeing: {
      permitted: split.routeing.permitted,
      reason: split.routeing.reason,
      matchedMaps: split.routeing.matchedMaps,
      crossLondonTransfer: split.routeing.crossLondonTransfer,
      malteseCrossRequired: split.routeing.malteseCrossRequired,
    },
    legs: split.legs.map((leg) => ({
      from: name(leg.from),
      to: name(leg.to),
      amountPence: leg.farePence,
      originalPence: leg.originalPence,
      display: formatGbp(leg.farePence),
      ticket: leg.ticket,
      route: leg.route,
      toc: leg.toc,
      restriction: {
        code: leg.restriction.code,
        valid: leg.restriction.valid,
        reason: leg.restriction.reason,
        description: leg.restriction.description,
      },
      railcard: leg.railcard
        ? {
            code: leg.railcard.railcard,
            eligible: leg.railcard.eligible,
            reason: leg.railcard.reason,
            discountPence: leg.railcard.discountPence,
            minimumFarePence: leg.railcard.minimumFarePence,
            minimumFareApplied: leg.railcard.minimumFareApplied,
            julyAugustExempt: leg.railcard.julyAugustExempt,
          }
        : null,
    })),
  };
}

function journeyBody(dataset: RailDataset, journey: Journey, split: JourneySplitResult) {
  const name = (crs: string) => ({ crs, name: dataset.stations.get(crs)?.name ?? crs });
  return {
    departure: moment(journey.departure),
    arrival: moment(journey.arrival),
    durationMinutes: journey.arrival - journey.departure,
    changes: journey.changes,
    legs: journey.legs.map((leg) => ({
      trainUid: leg.uid,
      toc: leg.toc,
      ...(leg.mode && leg.mode !== "RAIL" ? { mode: leg.mode } : {}),
      ...(leg.association ? { association: leg.association } : {}),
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
    splitTicket: splitTicketBody(dataset, split),
  };
}

function coverage({ validFrom, validTo }: RailDataset) {
  return { validFrom, validTo };
}

/** Builds the public read-only journey routes bound to a zero-key seed or live snapshot source. */
export function makeJourneyRoutes(getSource: () => JourneyDatasetSource) {
  const stations = publicRoute({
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
      Effect.map(getSource().stationsDataset(), (dataset) => ({
        stations: searchStations(dataset, query.q, Number(query.limit ?? DEFAULT_STATIONS)),
      })),
  });

  const fares = publicRoute({
    name: "Journey.fares",
    method: "GET",
    path: "/v1/fares",
    service,
    strictQuery: true,
    query: Schema.Struct({
      from: CrsCode,
      to: CrsCode,
      date: TravelDate,
      railcard: Schema.optionalKey(RailcardQuerySchema),
      departAt: Schema.optionalKey(ClockTime),
    }),
    handler: ({ query }) =>
      heraFn("Journey.findFares")(function* () {
        const date = travelDate(query.date);
        const dataset = yield* getSource().faresDataset(query.from, date);
        const from = yield* requireStation(dataset, query.from);
        const to = yield* requireStation(dataset, query.to);
        const rawFares = findFares(dataset, from.crs, to.crs, date);
        if (!query.railcard) {
          return { from, to, date: query.date, fares: rawFares.map((fare) => fareBody(fare)) };
        }
        const departureMinutes = query.departAt
          ? parseClockMinutes(query.departAt)
          : DEFAULT_FARES_DEPART_MINUTES;
        const priced = [];
        for (const fare of rawFares) {
          const discount = yield* evaluateRailcardDiscount({
            railcard: query.railcard,
            farePence: fare.pence,
            date,
            departureMinutes,
            ticketCode: fare.ticket.code,
            travelClass: fare.ticket.travelClass,
            routeCode: fare.route.code,
            originCrs: from.crs,
            feedData: dataset.railcardData,
          });
          priced.push(fareBody(fare, discount));
        }
        return {
          from,
          to,
          date: query.date,
          railcard: normalizeRailcardCode(query.railcard),
          fares: priced,
        };
      })(),
  });

  const search = publicRoute({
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
      railcard: Schema.optionalKey(RailcardQuerySchema),
    }),
    handler: ({ query }) =>
      heraFn("Journey.searchJourneys")(function* () {
        const source = getSource();
        const date = travelDate(query.date);
        const ttDataset = yield* source.timetableDataset(date);
        const from = yield* requireStation(ttDataset, query.from);
        const to = yield* requireStation(ttDataset, query.to);
        const departAfterMinutes = parseClockMinutes(query.departAfter ?? "00:00");
        const journeys = planJourneys(ttDataset, {
          from: from.crs,
          to: to.crs,
          date,
          departAfter: departAfterMinutes,
          limit: Number(query.limit ?? DEFAULT_JOURNEYS),
        });

        // Load only the fare shards needed for the journey origin and its planned calling stops.
        const fareOrigins = new Set<string>([from.crs]);
        for (const journey of journeys) {
          for (const leg of journey.legs) {
            for (const call of leg.calls) fareOrigins.add(call.crs);
          }
        }
        const dataset = yield* source.journeyFaresDataset(date, [...fareOrigins]);

        const evaluatedJourneys = [];
        for (const journey of journeys) {
          const split = yield* optimizeJourneySplit({
            dataset,
            journey,
            date,
            ...(query.railcard ? { railcard: query.railcard } : {}),
          });
          evaluatedJourneys.push(journeyBody(dataset, journey, split));
        }

        const oneWay = findFares(dataset, from.crs, to.crs, date).filter(
          ({ ticket }) => ticket.kind === "single",
        );
        const fareList = [];
        if (query.railcard) {
          const refDeparture = journeys[0]?.departure ?? departAfterMinutes;
          for (const fare of oneWay) {
            const discount = yield* evaluateRailcardDiscount({
              railcard: query.railcard,
              farePence: fare.pence,
              date,
              departureMinutes: refDeparture,
              ticketCode: fare.ticket.code,
              travelClass: fare.ticket.travelClass,
              routeCode: fare.route.code,
              originCrs: from.crs,
              feedData: dataset.railcardData,
            });
            fareList.push(fareBody(fare, discount));
          }
        } else {
          for (const fare of oneWay) fareList.push(fareBody(fare));
        }

        return {
          from,
          to,
          date: query.date,
          timetable: coverage(dataset),
          journeys: evaluatedJourneys,
          fares: fareList,
        };
      })(),
  });

  const health = publicRoute({
    name: "Journey.health",
    method: "GET",
    path: "/healthz",
    service,
    handler: () =>
      Effect.map(getSource().snapshotMeta(), (snapshot) => ({
        ok: true,
        service,
        snapshot,
      })),
  });

  return {
    healthRoute: health,
    stationsRoute: stations,
    faresRoute: fares,
    journeySearchRoute: search,
    routes: [health, stations, fares, search] as const,
  };
}

const defaultRoutes = makeJourneyRoutes(() => seedJourneySource);
export const healthRoute = defaultRoutes.healthRoute;
export const stationsRoute = defaultRoutes.stationsRoute;
export const faresRoute = defaultRoutes.faresRoute;
export const journeySearchRoute = defaultRoutes.journeySearchRoute;
export const journeyRoutes = [...defaultRoutes.routes];
