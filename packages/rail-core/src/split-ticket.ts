/**
 * Pure zero-I/O NRCoT Condition 14 split-ticketing optimizer.
 * Enforces the Condition 14 calling-point rule (trains must be scheduled to stop at every split
 * station — non-stop pass-through and pick-up/set-down-only stations are excluded), evaluates
 * 2-char restrictions, Railcard discounts (with £12 morning minimum + Jul/Aug exemption), and
 * National Routeing Guide permitted routes, and always guarantees `bookingFeePence: 0` in `Pence`.
 */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { findFares, type FareQuote, type RailDataset } from "./dataset.ts";
import { addDays, type IsoDate } from "./feeds/fixed-width.ts";
import {
  ZERO_PENCE,
  addPence,
  subtractPence,
  type Pence,
} from "./money.ts";
import type { Journey } from "./planner.ts";
import {
  evaluateRailcardDiscount,
  normalizeRailcardCode,
  type RailcardCode,
  type RailcardDiscountResult,
} from "./railcards.ts";
import {
  evaluateRestriction,
  type RestrictionCall,
  type RestrictionEvalResult,
} from "./restrictions.ts";
import { evaluatePermittedRoute, type RouteCheckResult } from "./routeing.ts";
import { getGbStation } from "./stations/index.ts";

function isLseRegion(crs: string): boolean {
  const station = getGbStation(crs);
  return station !== undefined && (station.region === "L" || station.region === "SE" || station.region === "EA");
}

export interface CallingStop {
  readonly crs: string;
  readonly index: number;
}

/** A station along a train's route with explicit Condition 14 stopping metadata. */
export interface SplitCallingPoint {
  readonly crs: string;
  /** True only when the train makes a scheduled stop at this station (non-stop = false). */
  readonly stops: boolean;
  readonly canBoard?: boolean;
  readonly canAlight?: boolean;
}

export interface FareQuoteEdge {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly ticketType: string;
}

export interface SplitItinerary {
  readonly legs: readonly FareQuoteEdge[];
  readonly totalPence: Pence;
  readonly splitPence: Pence;
  readonly throughPence: Pence | null;
  readonly savingsPence: Pence;
  readonly bookingFeePence: Pence;
  readonly splitStations: readonly string[];
}

export interface Condition14SplitResult {
  readonly legs: readonly FareQuoteEdge[];
  readonly totalPence: Pence;
  readonly splitPence: Pence;
  readonly throughPence: Pence | null;
  readonly savingsPence: Pence;
  readonly bookingFeePence: Pence;
  readonly splitStations: readonly string[];
  readonly excludedNonStopStations: readonly string[];
}

/**
 * Pure dynamic-programming Condition 14 (NRCoT) split-ticketing optimizer:
 * finds the minimum-cost sequence of fares across ordered calling points where the train stops.
 * Equal-cost paths tie-break in favour of fewer tickets (preferring a through ticket over a split).
 */
export function findCheapestSplit(
  callingPoints: readonly string[],
  quotes: readonly FareQuoteEdge[],
): SplitItinerary | null {
  const n = callingPoints.length;
  if (n < 2) return null;

  const cheapestEdge = new Map<string, FareQuoteEdge>();
  for (const q of quotes) {
    const key = `${q.from}->${q.to}`;
    const prev = cheapestEdge.get(key);
    if (!prev || q.farePence < prev.farePence) {
      cheapestEdge.set(key, q);
    }
  }

  const dp = Array.from({ length: n }, () => Number.POSITIVE_INFINITY);
  const legCount = Array.from({ length: n }, () => Number.POSITIVE_INFINITY);
  const prevIdx = Array.from({ length: n }, () => -1);
  const prevEdge = Array.from({ length: n }, (): FareQuoteEdge | null => null);
  dp[0] = 0;
  legCount[0] = 0;

  for (let i = 0; i < n; i++) {
    const base = dp[i]!;
    if (!Number.isFinite(base)) continue;
    const from = callingPoints[i]!;
    const baseLegs = legCount[i]!;
    for (let j = i + 1; j < n; j++) {
      const to = callingPoints[j]!;
      const edge = cheapestEdge.get(`${from}->${to}`);
      if (!edge) continue;
      const cand = base + edge.farePence;
      const candLegs = baseLegs + 1;
      if (cand < dp[j]! || (cand === dp[j]! && candLegs < legCount[j]!)) {
        dp[j] = cand;
        legCount[j] = candLegs;
        prevIdx[j] = i;
        prevEdge[j] = edge;
      }
    }
  }

  const total = dp[n - 1]!;
  if (!Number.isFinite(total)) return null;

  const legs: FareQuoteEdge[] = [];
  for (let cur = n - 1; cur > 0; cur = prevIdx[cur]!) {
    const edge = prevEdge[cur];
    if (!edge) return null;
    legs.push(edge);
  }
  legs.reverse();

  const splitPence = legs.reduce(
    (acc, leg) => addPence(acc, leg.farePence),
    ZERO_PENCE,
  );
  const through = cheapestEdge.get(`${callingPoints[0]!}->${callingPoints[n - 1]!}`) ?? null;
  const throughPence = through ? through.farePence : null;
  const savingsPence = throughPence !== null ? subtractPence(throughPence, splitPence) : ZERO_PENCE;
  const splitStations = legs.slice(0, -1).map((leg) => leg.to);

  return {
    legs,
    totalPence: splitPence,
    splitPence,
    throughPence,
    savingsPence,
    bookingFeePence: ZERO_PENCE,
    splitStations,
  };
}

/**
 * Pure Effect v4 NRCoT Condition 14 split-ticket solver that explicitly enforces stopping rules:
 * non-stop pass-through stations and pick-up/set-down-only intermediate stops are excluded from
 * split candidates so tickets are never split where the train does not publicly call.
 */
export const findCheapestCondition14Split = heraFn(
  "RailCore.findCheapestCondition14Split",
  (input: {
    readonly stops: readonly SplitCallingPoint[];
    readonly quotes: readonly FareQuoteEdge[];
  }): Effect.Effect<Condition14SplitResult | null> =>
    Effect.sync(() => {
      const { stops, quotes } = input;
      if (stops.length < 2) return null;

      const origin = stops[0]!;
      const destination = stops[stops.length - 1]!;
      if (!origin.stops || origin.canBoard === false) return null;
      if (!destination.stops || destination.canAlight === false) return null;

      const eligibleCrs: string[] = [origin.crs];
      const excludedNonStopStations: string[] = [];

      for (let i = 1; i < stops.length - 1; i++) {
        const pt = stops[i]!;
        const canSplitHere = pt.stops && pt.canBoard !== false && pt.canAlight !== false;
        if (canSplitHere) {
          eligibleCrs.push(pt.crs);
        } else {
          excludedNonStopStations.push(pt.crs);
        }
      }
      eligibleCrs.push(destination.crs);

      const eligibleSet = new Set(eligibleCrs);
      const legalQuotes = quotes.filter((q) => eligibleSet.has(q.from) && eligibleSet.has(q.to));
      const result = findCheapestSplit(eligibleCrs, legalQuotes);
      if (!result) return null;

      return {
        legs: result.legs,
        totalPence: result.splitPence,
        splitPence: result.splitPence,
        throughPence: result.throughPence,
        savingsPence: result.savingsPence,
        bookingFeePence: ZERO_PENCE,
        splitStations: result.splitStations,
        excludedNonStopStations,
      } satisfies Condition14SplitResult;
    }),
);

export interface EvaluatedFareOption {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly originalPence: Pence;
  readonly ticket: FareQuote["ticket"];
  readonly route: FareQuote["route"];
  readonly toc: string;
  readonly restriction: RestrictionEvalResult;
  readonly railcard: RailcardDiscountResult | null;
  readonly routeing: RouteCheckResult;
}

export interface JourneySplitInput {
  readonly dataset: RailDataset;
  readonly journey: Journey;
  readonly date: IsoDate;
  readonly railcard?: string;
  readonly travelClass?: "standard" | "first" | "any";
  readonly bankHolidays?: ReadonlySet<IsoDate>;
}

export interface JourneySplitResult {
  readonly throughPence: Pence | null;
  readonly splitPence: Pence | null;
  readonly savingsPence: Pence;
  readonly bookingFeePence: Pence;
  readonly isSplit: boolean;
  readonly splitStations: readonly string[];
  readonly legs: readonly EvaluatedFareOption[];
  readonly throughFare: EvaluatedFareOption | null;
  readonly railcard: RailcardCode | null;
  readonly routeing: RouteCheckResult;
}

interface FlattenedStop {
  readonly crs: string;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly legIndex: number;
  readonly isInterchange: boolean;
  readonly eligibleSplitPoint: boolean;
}

/**
 * Flattens a multi-leg `Journey` into ordered stops with Condition 14 split eligibility:
 * - Origin, destination, and interchange stations between legs are always eligible.
 * - Intermediate calls on a train leg are eligible only when the train publicly stops
 *   (both arrival and departure advertised, excluding pick-up-only and set-down-only calls).
 */
function flattenJourneyStops(journey: Journey): readonly FlattenedStop[] {
  const flat: FlattenedStop[] = [];
  for (let legIndex = 0; legIndex < journey.legs.length; legIndex++) {
    const leg = journey.legs[legIndex]!;
    for (let c = 0; c < leg.calls.length; c++) {
      const call = leg.calls[c]!;
      const isLegStart = c === 0;
      const isLegEnd = c === leg.calls.length - 1;
      const isJourneyStart = legIndex === 0 && isLegStart;
      const isJourneyEnd = legIndex === journey.legs.length - 1 && isLegEnd;

      // Merge the interchange station shared between end of leg k and start of leg k+1.
      if (legIndex > 0 && isLegStart && flat.length > 0 && flat[flat.length - 1]!.crs === call.crs) {
        const prev = flat[flat.length - 1]!;
        flat[flat.length - 1] = {
          crs: prev.crs,
          arrival: prev.arrival,
          departure: call.departure,
          legIndex,
          isInterchange: true,
          eligibleSplitPoint: true,
        };
        continue;
      }

      const eligibleSplitPoint =
        isJourneyStart ||
        isJourneyEnd ||
        (call.arrival !== null && call.departure !== null);

      flat.push({
        crs: call.crs,
        arrival: call.arrival,
        departure: call.departure,
        legIndex,
        isInterchange: false,
        eligibleSplitPoint,
      });
    }
  }
  return flat;
}

function segmentIsDirect(
  journey: Journey,
  fromStop: FlattenedStop,
  toStop: FlattenedStop,
): boolean {
  const hasFixedLink = journey.legs.some((leg) => leg.mode !== undefined && leg.mode !== "RAIL");
  if (journey.legs.length === 1 && !hasFixedLink) return true;
  if (fromStop.legIndex === toStop.legIndex) {
    const leg = journey.legs[fromStop.legIndex];
    return !leg?.mode || leg.mode === "RAIL";
  }
  // If `fromStop` was merged as an interchange with legIndex = k+1, a segment from it to a stop
  // on leg k+1 has equal legIndex. If `toStop` is an interchange merged with leg k+1 while
  // `fromStop` is on leg k, `toStop.isInterchange && toStop.legIndex === fromStop.legIndex + 1`
  // is still a direct single-train segment on leg k.
  if (toStop.isInterchange && toStop.legIndex === fromStop.legIndex + 1) {
    const leg = journey.legs[fromStop.legIndex];
    return !leg?.mode || leg.mode === "RAIL";
  }
  // Stay-on-board `AA` portion splits/joins across consecutive rail legs count as a direct train.
  if (toStop.legIndex > fromStop.legIndex) {
    const lastLegIdx = toStop.isInterchange ? toStop.legIndex - 1 : toStop.legIndex;
    for (let k = fromStop.legIndex; k <= lastLegIdx; k++) {
      const leg = journey.legs[k];
      if (!leg || (leg.mode && leg.mode !== "RAIL")) return false;
      if (k > fromStop.legIndex && !leg.association) return false;
    }
    return true;
  }
  return false;
}

/**
 * Pure Effect v4 dataset-backed NRCoT Condition 14 split-ticket optimizer for a planned `Journey`.
 * Evaluates restrictions, Routeing Guide permitted routes, and optional Railcard discounts
 * (with £12 morning minimum + Jul/Aug exemption) across every valid calling-point split.
 */
export const optimizeJourneySplit = heraFn("RailCore.optimizeJourneySplit")(function* (
  input: JourneySplitInput,
) {
  const { dataset, journey, date, bankHolidays } = input;
  const travelClass = input.travelClass ?? "standard";
  const railcardCode = input.railcard ? normalizeRailcardCode(input.railcard) : null;
  if (input.railcard && !railcardCode) {
    // Delegate validation error through the railcard evaluator for consistent RFC 7807 error.
    yield* evaluateRailcardDiscount({
      railcard: input.railcard,
      farePence: ZERO_PENCE,
      date,
      departureMinutes: journey.departure,
    });
  }

  const flat = flattenJourneyStops(journey);
  const allStations = flat.map((s) => s.crs);
  const hasFixedLink = journey.legs.some((leg) => leg.mode !== undefined && leg.mode !== "RAIL");
  const wholeRouteing = yield* evaluatePermittedRoute({
    origin: allStations[0] ?? "",
    destination: allStations[allStations.length - 1] ?? "",
    stations: allStations,
    isDirectTrain: journey.changes === 0 && !hasFixedLink,
    date,
    departureMinutes: journey.departure,
    toc: journey.legs[0]?.toc ?? null,
    guide: dataset.routeingGuide,
  });

  const eligibleIndices: number[] = [];
  for (let i = 0; i < flat.length; i++) {
    if (flat[i]!.eligibleSplitPoint) eligibleIndices.push(i);
  }

  const m = eligibleIndices.length;
  if (m < 2) {
    return {
      throughPence: null,
      splitPence: null,
      savingsPence: ZERO_PENCE,
      bookingFeePence: ZERO_PENCE,
      isSplit: false,
      splitStations: [],
      legs: [],
      throughFare: null,
      railcard: railcardCode,
      routeing: wholeRouteing,
    } satisfies JourneySplitResult;
  }

  const bestOption = new Map<string, EvaluatedFareOption>();

  for (let a = 0; a < m; a++) {
    const startIdx = eligibleIndices[a]!;
    const fromStop = flat[startIdx]!;
    for (let b = a + 1; b < m; b++) {
      const endIdx = eligibleIndices[b]!;
      const toStop = flat[endIdx]!;
      const candidates = findFares(dataset, fromStop.crs, toStop.crs, date).filter(
        (q) =>
          q.ticket.kind === "single" &&
          (travelClass === "any" || q.ticket.travelClass === travelClass),
      );
      if (candidates.length === 0) continue;

      const subStops = flat.slice(startIdx, endIdx + 1);
      const subCalls: readonly RestrictionCall[] = subStops.map((s, idx) => ({
        crs: s.crs,
        arrival: idx === 0 ? null : s.arrival,
        departure: idx === subStops.length - 1 ? null : s.departure,
      }));
      const subStations = subStops.map((s) => s.crs);
      const direct = segmentIsDirect(journey, fromStop, toStop);
      const segDeparture = fromStop.departure ?? fromStop.arrival ?? journey.departure;
      const segDayOffset = Math.floor(segDeparture / 1440);
      const segDate = segDayOffset > 0 ? addDays(date, segDayOffset) : date;
      const inLse = isLseRegion(fromStop.crs) && isLseRegion(toStop.crs);

      let chosen: EvaluatedFareOption | null = null;
      for (const fare of candidates) {
        const restriction = yield* evaluateRestriction({
          restrictionCode: fare.restriction?.code ?? null,
          date: segDate,
          direction: "outward",
          calls: subCalls,
          table: dataset.restrictionTable,
          ...(bankHolidays ? { bankHolidays } : {}),
        });
        if (!restriction.valid) continue;

        const routeing = yield* evaluatePermittedRoute({
          origin: fromStop.crs,
          destination: toStop.crs,
          stations: subStations,
          isDirectTrain: direct,
          date: segDate,
          departureMinutes: segDeparture,
          toc: fare.toc,
          ticketCode: fare.ticket.code,
          routeCode: fare.route.code,
          routeDescription: fare.route.description,
          ...(fare.crossLondon ? { crossLondonMarker: true } : {}),
          guide: dataset.routeingGuide,
        });
        if (!routeing.permitted) continue;

        let railcardResult: RailcardDiscountResult | null = null;
        let payablePence = fare.pence;
        if (railcardCode) {
          railcardResult = yield* evaluateRailcardDiscount({
            railcard: railcardCode,
            farePence: fare.pence,
            date: segDate,
            departureMinutes: segDeparture,
            ticketCode: fare.ticket.code,
            travelClass: fare.ticket.travelClass,
            routeCode: fare.route.code,
            originCrs: fromStop.crs,
            inNetworkArea: inLse,
            whollyInLondonSouthEast: inLse,
            minimumFareTriggeredByRestriction: restriction.minimumFareApplies,
            feedData: dataset.railcardData,
            ...(bankHolidays ? { bankHolidays } : {}),
          });
          payablePence = railcardResult.discountedPence;
        }

        if (!chosen || payablePence < chosen.farePence) {
          chosen = {
            from: fromStop.crs,
            to: toStop.crs,
            farePence: payablePence,
            originalPence: fare.pence,
            ticket: fare.ticket,
            route: fare.route,
            toc: fare.toc,
            restriction,
            railcard: railcardResult,
            routeing,
          };
        }
      }

      if (chosen) bestOption.set(`${a}->${b}`, chosen);
    }
  }

  const dp = Array.from({ length: m }, () => Number.POSITIVE_INFINITY);
  const legCount = Array.from({ length: m }, () => Number.POSITIVE_INFINITY);
  const prevIdx = Array.from({ length: m }, () => -1);
  const prevOpt = Array.from({ length: m }, (): EvaluatedFareOption | null => null);
  dp[0] = 0;
  legCount[0] = 0;

  for (let i = 0; i < m; i++) {
    const base = dp[i]!;
    if (!Number.isFinite(base)) continue;
    const baseLegs = legCount[i]!;
    for (let j = i + 1; j < m; j++) {
      const opt = bestOption.get(`${i}->${j}`);
      if (!opt) continue;
      const cand = base + opt.farePence;
      const candLegs = baseLegs + 1;
      if (cand < dp[j]! || (cand === dp[j]! && candLegs < legCount[j]!)) {
        dp[j] = cand;
        legCount[j] = candLegs;
        prevIdx[j] = i;
        prevOpt[j] = opt;
      }
    }
  }

  const throughFare = bestOption.get(`0->${m - 1}`) ?? null;
  const throughPence = throughFare ? throughFare.farePence : null;

  if (!Number.isFinite(dp[m - 1]!)) {
    return {
      throughPence,
      splitPence: null,
      savingsPence: ZERO_PENCE,
      bookingFeePence: ZERO_PENCE,
      isSplit: false,
      splitStations: [],
      legs: [],
      throughFare,
      railcard: railcardCode,
      routeing: wholeRouteing,
    } satisfies JourneySplitResult;
  }

  const legs: EvaluatedFareOption[] = [];
  for (let cur = m - 1; cur > 0; cur = prevIdx[cur]!) {
    const opt = prevOpt[cur];
    if (!opt) break;
    legs.push(opt);
  }
  legs.reverse();

  const splitPence = legs.reduce((acc, leg) => addPence(acc, leg.farePence), ZERO_PENCE);
  const savingsPence = throughPence !== null ? subtractPence(throughPence, splitPence) : ZERO_PENCE;
  const splitStations = legs.slice(0, -1).map((leg) => leg.to);

  return {
    throughPence,
    splitPence,
    savingsPence,
    bookingFeePence: ZERO_PENCE,
    isSplit: legs.length > 1,
    splitStations,
    legs,
    throughFare,
    railcard: railcardCode,
    routeing: throughFare?.routeing ?? wholeRouteing,
  } satisfies JourneySplitResult;
});
