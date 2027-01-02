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
  readonly legs: ReadonlyArray<{ readonly toc: string | null; readonly from: StationPlace; readonly to: StationPlace }>;
  readonly ticketOptions?: ReadonlyArray<TicketOption>;
  readonly groupPricing?: { readonly totalPence: number };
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

/**
 * Queries the real `open-gbr-journey` Worker (`JourneyEntrypoint.handle`) over `Hera.httpRpcClient`
 * for RSPS5045/5046/5047 timetables, Routeing Guide validation, and £0-fee Condition 14 split tickets.
 * Fails closed (`503`) if `JOURNEY` is unbound.
 */
export const lookUpCorridor = Hera.fn("RailTools.lookUpCorridor")(function* (
  { journey }: Pick<RailReadPorts, "journey">,
  input: {
    readonly from: CrsCode | StationGroupId;
    readonly to: CrsCode | StationGroupId;
    readonly date?: string;
    readonly departAfter?: string;
    readonly limit?: number;
    readonly railcard?: string;
    readonly throughOnly?: boolean;
    readonly adults?: number;
    readonly children?: number;
    readonly railcards?: ReadonlyArray<string>;
    readonly ticketType?: "single" | "return" | "open_return";
    readonly returnDate?: string;
    readonly returnTime?: string;
  },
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

  let bestJourney: PricedTrain | undefined;
  let bestPrice = Number.POSITIVE_INFINITY;
  for (const candidate of payload.journeys) {
    const price = input.throughOnly
      ? candidate.splitTicket.throughPence
      : (candidate.splitTicket.splitPence ?? candidate.splitTicket.throughPence);
    if (price !== null && price < bestPrice) {
      bestPrice = price;
      bestJourney = candidate;
    }
  }

  if (bestJourney === undefined || !Number.isSafeInteger(bestPrice)) {
    return yield* HeraError.notFound("No priced fare found for that corridor and date");
  }

  // A ticket is for real stations, so a search for a city answers with the ones its cheapest journey runs between.
  const from = isStationGroupId(input.from) ? yield* realStation(bestJourney.legs[0]?.from) : { crs: input.from, name: payload.from.name };
  const to = isStationGroupId(input.to) ? yield* realStation(bestJourney.legs.at(-1)?.to) : { crs: input.to, name: payload.to.name };

  const trains = bestJourney.legs.filter(({ toc }) => toc !== null);
  const trainToc = normalizeTocCode(trains[0]?.toc);
  const split = bestJourney.splitTicket;
  const bookingFeePence = yield* mintPence(split.bookingFeePence);
  const throughPence = split.throughPence === null ? null : yield* mintPence(split.throughPence);
  const totalPence = yield* mintPence(bestPrice);
  const savingsPence = input.throughOnly ? yield* mintPence(0) : yield* mintPence(split.savingsPence);

  const legs: SplitLegSummary[] = [];
  if (input.throughOnly) {
    legs.push({
      from: from.crs,
      to: to.crs,
      farePence: totalPence,
      fareDisplay: formatGbp(totalPence),
      ticketType: split.legs[0]?.ticket.code ?? "SVR",
      tocCode: trainToc,
    });
  } else {
    for (const leg of split.legs) {
      const farePence = yield* mintPence(leg.amountPence);
      legs.push({
        from: leg.from.crs,
        to: leg.to.crs,
        farePence,
        fareDisplay: formatGbp(farePence),
        ticketType: leg.ticket.code,
        tocCode: normalizeTocCode(leg.toc, trainToc),
      });
    }
  }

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
    isSplit: !input.throughOnly && split.isSplit,
    splitStations: input.throughOnly ? [] : split.splitStations,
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
