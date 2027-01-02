import * as Effect from "effect/Effect";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import * as Schema from "effect/Schema";
import {
  CrsCode,
  formatGbp,
  isStationGroupId,
  mintPence,
  type Pence,
  StationGroupId,
  type TicketOption,
} from "@open-gbr/rail-core";
import type { RailReadPorts } from "./ports.ts";
import { journeyUnavailable } from "./upstream.ts";

const TOC_CODE_RE = /^[A-Z0-9]{2}$/;

/** Default weekday travel date inside the built-in RSPS5046 seed timetable window when omitted. */
export const DEFAULT_TRAVEL_DATE = "2027-01-12" as const;

/** Maps 3-character RSPS5045 fare-setter codes to 2-character ATOC TOC codes for LENNON journals. */
const FARE_SETTER_TO_ATOC_TOC: Readonly<Record<string, string>> = {
  GWR: "GW",
  IEC: "GR",
  XCC: "XC",
  IWC: "VT",
  LBR: "LN",
};

export interface SplitLegSummary {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly fareDisplay: string;
  readonly ticketType: string;
  readonly tocCode: string;
}

interface StationPlace {
  readonly crs: string;
  readonly name: string;
}

export interface SplitSearchResult {
  readonly source: "open-gbr-journey";
  readonly from: CrsCode;
  readonly fromName: string;
  readonly to: CrsCode;
  readonly toName: string;
  readonly date: string;
  /** Journey's own word for where its timetable and fares came from. */
  readonly dataSource?: string;
  readonly crsRoute: string;
  readonly departureTime: string | null;
  readonly arrivalTime: string | null;
  readonly operatorCode: string;
  /** Where the first train leaves from and the last one arrives. Not `from` or `to` when trains use another terminal. */
  readonly boardAt: StationPlace;
  readonly alightAt: StationPlace;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly isSplit: boolean;
  readonly splitStations: ReadonlyArray<string>;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  readonly throughPence: Pence | null;
  readonly throughDisplay: string | null;
  readonly savingsPence: Pence;
  readonly savingsDisplay: string;
  readonly bookingFeePence: Pence;
  readonly bookingFeeDisplay: string;
  readonly routeing: {
    readonly permitted: boolean;
    readonly reason: string;
    readonly matchedMaps: ReadonlyArray<string>;
  } | null;
  readonly journeysCount: number;
  /** As in the reply to `GET /v1/journeys/search`. */
  readonly advisories?: ReadonlyArray<Record<string, unknown>>;
}

interface JourneySearchWireLeg {
  readonly from: { readonly crs: string; readonly name: string };
  readonly to: { readonly crs: string; readonly name: string };
  readonly amountPence: number;
  readonly ticket: { readonly code: string; readonly description: string };
  readonly route?: { readonly code: string; readonly description: string };
  readonly toc: string;
}

/** One train, as the journey service prices it. */
export interface PricedTrain {
  readonly departure: { readonly time: string; readonly dayOffset: number };
  readonly arrival: { readonly time: string; readonly dayOffset: number };
  /** `toc` is null on the Tube or a walk, which can come first or last. */
  readonly legs: ReadonlyArray<{
    readonly toc: string | null;
    readonly mode?: string;
    readonly from: StationPlace;
    readonly to: StationPlace;
    readonly departure?: { readonly time: string; readonly dayOffset: number };
    readonly arrival?: { readonly time: string; readonly dayOffset: number };
  }>;
  readonly ticketOptions?: ReadonlyArray<TicketOption>;
  readonly groupPricing?: {
    readonly totalPence: number;
    readonly adultUnitPence?: number;
    readonly fullAdultUnitPence?: number;
    readonly childUnitPence?: number;
    readonly coveredAdults?: number;
    readonly childRailcardApplied?: boolean;
  };
  readonly splitTicket: {
    readonly throughPence: number | null;
    readonly splitPence: number | null;
    readonly savingsPence: number;
    readonly bookingFeePence: number;
    readonly isSplit: boolean;
    readonly splitStations: ReadonlyArray<string>;
    readonly routeing: {
      readonly permitted: boolean;
      readonly reason: string;
      readonly matchedMaps: ReadonlyArray<string>;
    };
    readonly legs: ReadonlyArray<JourneySearchWireLeg>;
  };
}

interface JourneySearchWireResponse {
  readonly from: { readonly crs: string; readonly name: string };
  readonly to: { readonly crs: string; readonly name: string };
  readonly date: string;
  readonly dataSource?: string;
  readonly journeys: ReadonlyArray<PricedTrain>;
  readonly advisories?: ReadonlyArray<Record<string, unknown>>;
}

export function normalizeTocCode(raw: string | null | undefined, fallback?: string): string {
  const upper = (raw ?? "").trim().toUpperCase();
  if (TOC_CODE_RE.test(upper)) return upper;
  const mapped = FARE_SETTER_TO_ATOC_TOC[upper];
  if (mapped !== undefined) return mapped;
  const fb = (fallback ?? "").trim().toUpperCase();
  if (TOC_CODE_RE.test(fb)) return fb;
  return "ZZ";
}

/** One station, or a city and so any of its stations. */
export const StationOrGroup = Schema.Union([CrsCode, StationGroupId]);

const realStation = (place: StationPlace | undefined) =>
  HeraSchema.decode(CrsCode, place?.crs).pipe(
    Effect.map((crs) => ({ crs, name: place?.name ?? crs })),
    Effect.mapError(() => HeraError.badGateway("Journey service named no station for that journey")),
  );

interface TrainQuery {
  readonly from: CrsCode | StationGroupId;
  readonly to: CrsCode | StationGroupId;
  readonly date?: string;
  readonly departAfter?: string;
  readonly limit?: number;
  readonly railcard?: string;
  readonly adults?: number;
  readonly children?: number;
  readonly railcards?: ReadonlyArray<string>;
  readonly ticketType?: "single" | "return" | "open_return";
  readonly returnDate?: string;
  readonly returnTime?: string;
}

/** The operator of the first leg by rail. */
export const operatorOf = ({ legs }: Pick<PricedTrain, "legs">): string =>
  normalizeTocCode(legs.find(({ toc }) => toc !== null)?.toc);

/** The tickets a train's split is made of, each for one adult. */
export const splitLegsOf = Hera.fn("RailTools.splitLegsOf")(function* (train: PricedTrain) {
  const legs: SplitLegSummary[] = [];
  for (const leg of train.splitTicket.legs) {
    const farePence = yield* mintPence(leg.amountPence);
    legs.push({
      from: leg.from.crs,
      to: leg.to.crs,
      farePence,
      fareDisplay: formatGbp(farePence),
      ticketType: leg.ticket.code,
      tocCode: normalizeTocCode(leg.toc, operatorOf(train)),
    });
  }
  return legs;
});

/**
 * Asks the real `open-gbr-journey` Worker (`JourneyEntrypoint.handle`) over `Hera.httpRpcClient` for the trains of a
 * trip, at least one, with every fare each sells. Fails closed (`503`) if `JOURNEY` is unbound.
 */
export const searchTrains = Hera.fn("RailTools.searchTrains")(function* (
  { journey }: Pick<RailReadPorts, "journey">,
  input: TrainQuery,
) {
  if (input.from === input.to) {
    return yield* HeraError.notFound("Origin and destination CRS codes must differ");
  }
  if (journey === undefined) return yield* journeyUnavailable();

  const travelDate = input.date ?? DEFAULT_TRAVEL_DATE;
  const params = new URLSearchParams({
    from: input.from,
    to: input.to,
    date: travelDate,
  });
  if (input.departAfter !== undefined) params.set("departAfter", input.departAfter);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.railcard !== undefined) params.set("railcard", input.railcard);
  if (input.railcards !== undefined) params.set("railcards", input.railcards.join(","));
  if (input.adults !== undefined) params.set("adults", String(input.adults));
  if (input.children !== undefined) params.set("children", String(input.children));
  if (input.ticketType !== undefined) params.set("ticketType", input.ticketType);
  if (input.returnDate !== undefined) params.set("returnDate", input.returnDate);
  if (input.returnTime !== undefined) params.set("returnTime", input.returnTime);

  const response = yield* journey.fetch(
    new Request(`https://open-gbr-journey.internal/v1/journeys/search?${params.toString()}`, {
      method: "GET",
    }),
  );

  if (response.status === 404) {
    return yield* HeraError.notFound("No station or corridor timetable found for that station pair");
  }
  if (!response.ok) {
    return yield* new HeraError({
      code: response.status === 400 ? "invalid_request" : "journey_unavailable",
      httpStatus: response.status === 400 ? 400 : 503,
      publicMessage: "Journey planning service refused search request",
    });
  }

  const payload = yield* Effect.tryPromise({
    try: () => response.json() as Promise<JourneySearchWireResponse>,
    catch: () => HeraError.badGateway("Malformed JSON response from Journey service"),
  });

  if (!Array.isArray(payload.journeys) || payload.journeys.length === 0) {
    return yield* HeraError.notFound("No scheduled journeys found for that corridor and date");
  }
  return payload;
});

/** Cheapest standard single the train actually allows a passenger to board with, or undefined if none. */
function cheapestValidSingle(train: PricedTrain): TicketOption | undefined {
  let best: TicketOption | undefined;
  for (const option of train.ticketOptions ?? []) {
    if (!option.validForDeparture || option.kind !== "single" || option.travelClass !== "standard") continue;
    if (best === undefined || option.amountPence < best.amountPence) {
      best = option;
    }
  }
  return best;
}

/**
 * The train with the cheapest £0-fee Condition 14 split, from RSPS5045/5046/5047 timetables and Routeing Guide
 * validation, or, when a train has no split price, its cheapest valid standard single from `ticketOptions`.
 * Barred fares (`validForDeparture: false`) are never offered.
 */
export const lookUpCorridor = Hera.fn("RailTools.lookUpCorridor")(function* (
  ports: Pick<RailReadPorts, "journey">,
  input: TrainQuery & { readonly throughOnly?: boolean },
) {
  const payload = yield* searchTrains(ports, input);

  let bestJourney: PricedTrain | undefined;
  let bestFallback: TicketOption | undefined;
  let bestPrice = Number.POSITIVE_INFINITY;
  for (const candidate of payload.journeys) {
    const splitPrice = input.throughOnly
      ? candidate.splitTicket.throughPence
      : (candidate.splitTicket.splitPence ?? candidate.splitTicket.throughPence);
    const fallback = splitPrice === null ? cheapestValidSingle(candidate) : undefined;
    const price = splitPrice ?? fallback?.amountPence ?? null;
    if (price !== null && price < bestPrice) {
      bestPrice = price;
      bestJourney = candidate;
      bestFallback = fallback;
    }
  }

  if (bestJourney === undefined || !Number.isSafeInteger(bestPrice)) {
    return yield* HeraError.notFound("No priced fare found for that corridor and date");
  }

  // A ticket is for real stations, so a search for a city answers with the ones its cheapest journey runs between.
  const from = isStationGroupId(input.from) ? yield* realStation(bestJourney.legs[0]?.from) : { crs: input.from, name: payload.from.name };
  const to = isStationGroupId(input.to) ? yield* realStation(bestJourney.legs.at(-1)?.to) : { crs: input.to, name: payload.to.name };

  const trains = bestJourney.legs.filter(({ toc }) => toc !== null);
  const trainToc = operatorOf(bestJourney);
  const split = bestJourney.splitTicket;
  const useThroughLeg = input.throughOnly || bestFallback !== undefined;
  const bookingFeePence = yield* mintPence(split.bookingFeePence);
  const totalPence = yield* mintPence(bestPrice);
  const throughPence =
    bestFallback !== undefined
      ? totalPence
      : split.throughPence === null
        ? null
        : yield* mintPence(split.throughPence);
  const savingsPence = useThroughLeg ? yield* mintPence(0) : yield* mintPence(split.savingsPence);

  const legs: readonly SplitLegSummary[] = useThroughLeg
    ? [
        {
          from: from.crs,
          to: to.crs,
          farePence: totalPence,
          fareDisplay: formatGbp(totalPence),
          ticketType: bestFallback?.ticketCode ?? split.legs[0]?.ticket.code ?? "SVR",
          tocCode: trainToc,
        },
      ]
    : yield* splitLegsOf(bestJourney);

  const summary: SplitSearchResult = {
    source: "open-gbr-journey",
    from: from.crs,
    fromName: from.name,
    to: to.crs,
    toName: to.name,
    date: payload.date,
    ...(payload.dataSource === undefined ? {} : { dataSource: payload.dataSource }),
    crsRoute: `${from.crs}-${to.crs}`,
    departureTime: bestJourney.departure.time,
    arrivalTime: bestJourney.arrival.time,
    operatorCode: trainToc,
    boardAt: trains[0]?.from ?? from,
    alightAt: trains.at(-1)?.to ?? to,
    legs,
    isSplit: !useThroughLeg && split.isSplit,
    splitStations: useThroughLeg ? [] : split.splitStations,
    totalPence,
    totalDisplay: formatGbp(totalPence),
    throughPence,
    throughDisplay: throughPence === null ? null : formatGbp(throughPence),
    savingsPence,
    savingsDisplay: formatGbp(savingsPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    routeing: split.routeing,
    journeysCount: payload.journeys.length,
    ...(payload.advisories === undefined ? {} : { advisories: payload.advisories }),
  };
  return { split: summary, train: bestJourney };
});

/** The cheapest way to make the trip, as callers see it. */
export const queryCorridorSplit = (...asked: Parameters<typeof lookUpCorridor>) =>
  Effect.map(lookUpCorridor(...asked), ({ split }) => split);
