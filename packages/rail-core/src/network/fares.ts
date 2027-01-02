/**
 * Pure zero-I/O Great Britain nationwide distance-calibrated integer-pence fare engine,
 * Standard/First × Advance/Off-Peak/Anytime/Return fare matrix, real Railcard discount
 * integration, multi-passenger pricing, and NRCoT Condition 14 split-ticket optimizer.
 *
 * Zero floating-point currency math: every fare, discount, split, and group total is
 * computed strictly in exact integer `Pence`.
 */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import type { FareQuote } from "../dataset.ts";
import { addDays, type IsoDate } from "../feeds/fixed-width.ts";
import {
  ZERO_PENCE,
  addPence,
  applyPermilleDiscount,
  formatGbp,
  subtractPence,
  type Pence,
  pence,
} from "../money.ts";
import { trainsOf, type Journey } from "../planner.ts";
import {
  evaluateRailcardDiscount,
  normalizeRailcardCode,
  type RailcardCode,
  type RailcardDiscountReason,
  type RailcardDiscountResult,
} from "../railcards.ts";
import { DEFAULT_UK_BANK_HOLIDAYS, isBankHoliday, isWeekend } from "../restrictions.ts";
import { LONDON_TERMINALS, type RouteCheckResult } from "../routeing.ts";
import type { EvaluatedFareOption, JourneySplitResult } from "../split-ticket.ts";
import { getGbStation, type GbStation } from "../stations/index.ts";
import {
  buildNationalJourneys,
  findNationalRoute,
  railDistanceTenths,
  type PlannedNationalRoute,
} from "./graph.ts";

/** Honest provenance badge emitted on every station, fare, and journey response. */
export type DataSourceProvenance =
  | "rdm-live-snapshot"
  | "exact-corridor-timetable"
  | "published-timetable-modelled-fares"
  | "national-network-model";

/** Trainline-compatible ticket search mode. */
export type TicketSearchType = "single" | "return" | "open_return";

/** Validated passenger party and Railcard selection. */
export interface PassengerSelection {
  readonly adults: number;
  readonly children: number;
  readonly railcards: readonly RailcardCode[];
}

/** What a party's Railcard did to one price. */
export interface RailcardEffect {
  /** The same party with no Railcard. A child still pays the half fare every child pays. */
  readonly undiscountedPartyTotalPence: Pence;
  /** True when the Railcard made the party's total lower. */
  readonly railcardApplied: boolean;
  /** Why a presented Railcard took nothing off, else `null`. */
  readonly railcardExclusion: RailcardDiscountReason | null;
}

/** Integer-pence total breakdown for a multi-passenger party. */
export interface GroupPricing extends RailcardEffect {
  readonly adults: number;
  readonly children: number;
  readonly adultUnitPence: Pence;
  /** One adult at full undiscounted fare (used for adults beyond a Railcard's adult slot count). */
  readonly fullAdultUnitPence: Pence;
  readonly childUnitPence: Pence;
  /** How many adults actually received a Railcard discount on this fare (`0..adults`). */
  readonly coveredAdults: number;
  /** True when a presented Railcard (`FAM`/`NEW`) reduced the child fare below the statutory 50% rate. */
  readonly childRailcardApplied: boolean;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  readonly throughTotalPence: Pence;
  readonly throughTotalDisplay: string;
  readonly savingsTotalPence: Pence;
  readonly savingsTotalDisplay: string;
}

/** One passenger's exact share of a priced party fare. */
export interface PassengerFare {
  readonly passengerType: "adult" | "child";
  readonly farePence: Pence;
  readonly railcard: RailcardCode | null;
}

/** Splits a priced party into one fare per passenger, summing strictly to the party total. */
export function expandPassengerFares(input: {
  readonly adults: number;
  readonly children: number;
  readonly railcard: RailcardCode | null;
  readonly adultUnitPence: Pence;
  readonly fullAdultUnitPence: Pence;
  readonly childUnitPence: Pence;
  readonly coveredAdults: number;
  readonly childRailcardApplied: boolean;
}): readonly PassengerFare[] {
  const adults = Math.max(0, Math.trunc(input.adults));
  const children = Math.max(0, Math.trunc(input.children));
  const covered = Math.max(0, Math.min(adults, Math.trunc(input.coveredAdults)));
  const passengers: PassengerFare[] = [];
  for (let i = 0; i < covered; i++) {
    passengers.push({ passengerType: "adult", farePence: input.adultUnitPence, railcard: input.railcard });
  }
  for (let i = covered; i < adults; i++) {
    passengers.push({ passengerType: "adult", farePence: input.fullAdultUnitPence, railcard: null });
  }
  for (let i = 0; i < children; i++) {
    passengers.push({
      passengerType: "child",
      farePence: input.childUnitPence,
      railcard: input.childRailcardApplied ? input.railcard : null,
    });
  }
  return passengers;
}

/** One priced cell in a journey's Standard / First Class fare matrix. */
export interface FareMatrixTier {
  readonly ticketCode: string;
  readonly description: string;
  readonly travelClass: "standard" | "first";
  readonly kind: "single" | "return";
  readonly amountPence: Pence;
  readonly originalPence: Pence;
  readonly display: string;
  readonly restrictionCode: string | null;
  readonly validForDeparture: boolean;
  readonly railcard: RailcardDiscountResult | null;
}

/** Standard vs First Class × Advance / Off-Peak / Anytime fare matrix for one journey. */
export interface JourneyFareMatrix {
  readonly standard: {
    readonly advance: FareMatrixTier;
    readonly offPeak: FareMatrixTier;
    readonly anytime: FareMatrixTier;
  };
  readonly first: {
    readonly advance: FareMatrixTier;
    readonly offPeak: FareMatrixTier;
    readonly anytime: FareMatrixTier;
  };
}

/** One planned nationwide journey paired with Condition 14 split, fare matrix, and party totals. */
export interface PlannedNationalJourneyItem {
  readonly journey: Journey;
  readonly splitTicket: JourneySplitResult;
  readonly fareMatrix: JourneyFareMatrix;
  readonly groupPricing: GroupPricing;
}

export interface NationalJourneyPlanInput {
  readonly from: string;
  readonly to: string;
  readonly date: IsoDate;
  readonly departAfter: number;
  readonly limit: number;
  readonly ticketType?: TicketSearchType;
  readonly adults?: number;
  readonly children?: number;
  readonly railcards?: readonly string[];
  readonly returnDate?: IsoDate;
  readonly returnTime?: number;
  readonly bankHolidays?: ReadonlySet<IsoDate>;
}

export interface NationalJourneyPlanResult {
  readonly dataSource: "national-network-model";
  readonly from: GbStation;
  readonly to: GbStation;
  readonly route: PlannedNationalRoute;
  readonly ticketType: TicketSearchType;
  readonly passengers: PassengerSelection;
  readonly journeys: readonly PlannedNationalJourneyItem[];
  readonly returnJourneys?: readonly PlannedNationalJourneyItem[];
  readonly fares: readonly FareQuote[];
}

const MIN_WALKUP_PENCE = pence(350);
const MIN_ADVANCE_PENCE = pence(450);
const CROSS_LONDON_ADDON_PENCE = pence(650);
const MORNING_PEAK_END = 570; // 09:30
const SUPER_OFFPEAK_MORNING_END = 600; // 10:00
const EVENING_PEAK_START = 960; // 16:00
const EVENING_PEAK_END = 1110; // 18:30

const INTERCITY_LONDON_TOCS: ReadonlySet<string> = new Set(["GR", "VT", "GW", "EM", "HX"]);
const REGIONAL_LOW_TARIFF_TOCS: ReadonlySet<string> = new Set(["SR", "AW", "NT", "ME", "TP"]);

function floorTo5p(rawPence: number): Pence {
  const safe = Math.max(0, Math.trunc(rawPence));
  return pence(Math.floor(safe / 5) * 5);
}

function scalePermille(amount: Pence, permille: number): Pence {
  return floorTo5p(Math.floor((amount * Math.trunc(permille)) / 1000));
}

function maxPence(a: Pence, b: Pence): Pence {
  return a >= b ? a : b;
}

function tariffPermilleFor(toc: string, touchesLondon: boolean, region: string): number {
  if (INTERCITY_LONDON_TOCS.has(toc) && touchesLondon) return 1220;
  if (toc === "XC") return 1100;
  if (INTERCITY_LONDON_TOCS.has(toc)) return 1020;
  if (REGIONAL_LOW_TARIFF_TOCS.has(toc) || region === "S" || region === "W") return 800;
  return 950;
}

/**
 * Pure integer distance-calibrated Anytime Single fare in `Pence`.
 * Uses integer tenths of a mile (`1 mi = 10`) with tapered mileage bands and regional/TOC permille.
 */
export function computeAnytimeSinglePence(input: {
  readonly distanceTenths: number;
  readonly toc: string;
  readonly touchesLondon: boolean;
  readonly crossLondon: boolean;
  readonly region: string;
}): Pence {
  const d = Math.max(10, Math.trunc(input.distanceTenths));
  const band1 = Math.min(d, 300); // 0..30 mi at 62p/mi
  const band2 = Math.max(0, Math.min(d - 300, 700)); // 30..100 mi at 56p/mi
  const band3 = Math.max(0, Math.min(d - 1000, 1200)); // 100..220 mi at 48p/mi
  const band4 = Math.max(0, d - 2200); // 220+ mi at 36p/mi

  const basePence =
    220 +
    Math.trunc((band1 * 62) / 10) +
    Math.trunc((band2 * 56) / 10) +
    Math.trunc((band3 * 48) / 10) +
    Math.trunc((band4 * 36) / 10);

  const permille = tariffPermilleFor(input.toc, input.touchesLondon, input.region);
  const scaled = floorTo5p(Math.trunc((basePence * permille) / 1000));
  const withCrossLondon = input.crossLondon ? addPence(scaled, CROSS_LONDON_ADDON_PENCE) : scaled;
  return maxPence(withCrossLondon, MIN_WALKUP_PENCE);
}

function isWeekdayOffPeakValid(
  date: IsoDate,
  departureMinutes: number,
  bankHolidays: ReadonlySet<IsoDate>,
): boolean {
  if (isWeekend(date) || isBankHoliday(date, bankHolidays)) return true;
  const tod = ((departureMinutes % 1440) + 1440) % 1440;
  return tod >= MORNING_PEAK_END;
}

function isSuperOffPeakValid(
  date: IsoDate,
  departureMinutes: number,
  bankHolidays: ReadonlySet<IsoDate>,
): boolean {
  if (isWeekend(date) || isBankHoliday(date, bankHolidays)) return true;
  const tod = ((departureMinutes % 1440) + 1440) % 1440;
  return (tod >= SUPER_OFFPEAK_MORNING_END && tod < EVENING_PEAK_START) || tod >= EVENING_PEAK_END;
}

/** Whether the modelled network's own restriction codes allow a departure. An unknown code is refused. */
export function isNationalRestrictionValid(
  code: string | null,
  date: IsoDate,
  departureMinutes: number,
  bankHolidays: ReadonlySet<IsoDate>,
): boolean {
  if (code === null) return true;
  if (code === "JD") return isWeekdayOffPeakValid(date, departureMinutes, bankHolidays);
  if (code === "YU") return isSuperOffPeakValid(date, departureMinutes, bankHolidays);
  return false;
}

function isLseStation(station: GbStation): boolean {
  return station.region === "L" || station.region === "SE" || station.region === "EA";
}

/** Computes a pure integer-pence UK fare table for any valid GB origin-destination pair. */
export const quoteNationalFares = heraFn(
  "RailCore.quoteNationalFares",
  (input: {
    readonly from: string;
    readonly to: string;
    readonly date: IsoDate;
    readonly ticketType?: TicketSearchType;
  }): Effect.Effect<readonly FareQuote[]> =>
    Effect.sync(() => {
      const from = getGbStation(input.from);
      const to = getGbStation(input.to);
      if (!from || !to || from.crs === to.crs) {
        return [] as readonly FareQuote[];
      }

      const route = findNationalRoute(from.crs, to.crs);
      const distanceTenths = route ? route.totalDistanceTenths : railDistanceTenths(from, to);
      const primaryRail = route?.segments.find((s) => s.mode === "RAIL");
      const toc = primaryRail?.toc ?? from.tocCodes[0] ?? "NT";
      const touchesLondon =
        Boolean(from.londonGroup) ||
        Boolean(to.londonGroup) ||
        Boolean(route?.crossLondonTransfer);
      const crossLondon = Boolean(route?.crossLondonTransfer);

      const anytime = computeAnytimeSinglePence({
        distanceTenths,
        toc,
        touchesLondon,
        crossLondon,
        region: from.region,
      });
      const offPeak = maxPence(applyPermilleDiscount(anytime, 280, true), MIN_WALKUP_PENCE);
      const superOffPeak = maxPence(applyPermilleDiscount(anytime, 420, true), MIN_WALKUP_PENCE);
      const advance = maxPence(applyPermilleDiscount(anytime, 540, true), MIN_ADVANCE_PENCE);

      const firstAdvance = maxPence(scalePermille(advance, 1650), MIN_ADVANCE_PENCE);
      const firstOffPeak = maxPence(scalePermille(offPeak, 1650), MIN_WALKUP_PENCE);
      const firstAnytime = maxPence(scalePermille(anytime, 1680), MIN_WALKUP_PENCE);

      const offPeakReturn = maxPence(scalePermille(offPeak, 1350), offPeak);
      const anytimeReturn = maxPence(scalePermille(anytime, 1900), anytime);
      const firstAnytimeReturn = maxPence(scalePermille(firstAnytime, 1900), firstAnytime);

      const routeDesc = crossLondon ? "+ANY PERMITTED" : "ANY PERMITTED";
      const routeObj = { code: "00000", description: routeDesc };
      const jdRestriction = {
        code: "JD",
        description: "OFF-PEAK",
        outward: "NO DEP PRE 0930 Mon-Fri",
        return: "NO DEP PRE 0930 Mon-Fri",
      };
      const yuRestriction = {
        code: "YU",
        description: "SUPER OFF-PEAK",
        outward: "VALID 1000-1559 & AFTER 1830 Mon-Fri; ANYTIME WEEKENDS",
        return: "VALID 1000-1559 & AFTER 1830 Mon-Fri; ANYTIME WEEKENDS",
      };

      const singleFares: FareQuote[] = [
        {
          pence: advance,
          ticket: { code: "ADV", description: "ADVANCE SINGLE", travelClass: "standard", kind: "single" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: superOffPeak,
          ticket: { code: "SSS", description: "SUPER OFFPEAK S", travelClass: "standard", kind: "single" },
          route: routeObj,
          toc,
          restriction: yuRestriction,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: offPeak,
          ticket: { code: "SVS", description: "OFF-PEAK S", travelClass: "standard", kind: "single" },
          route: routeObj,
          toc,
          restriction: jdRestriction,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: anytime,
          ticket: { code: "SOS", description: "ANYTIME S", travelClass: "standard", kind: "single" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: firstAdvance,
          ticket: { code: "FAP", description: "FIRST ADVANCE S", travelClass: "first", kind: "single" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: firstOffPeak,
          ticket: { code: "FSS", description: "OFF-PEAK 1ST S", travelClass: "first", kind: "single" },
          route: routeObj,
          toc,
          restriction: jdRestriction,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: firstAnytime,
          ticket: { code: "FOS", description: "ANYTIME 1ST S", travelClass: "first", kind: "single" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
      ];

      const returnFares: FareQuote[] = [
        {
          pence: offPeakReturn,
          ticket: { code: "SVR", description: "OFF-PEAK R", travelClass: "standard", kind: "return" },
          route: routeObj,
          toc,
          restriction: jdRestriction,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: anytimeReturn,
          ticket: { code: "SOR", description: "ANYTIME OPEN R", travelClass: "standard", kind: "return" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
        {
          pence: firstAnytimeReturn,
          ticket: { code: "FOR", description: "ANYTIME 1ST R", travelClass: "first", kind: "return" },
          route: routeObj,
          toc,
          restriction: null,
          ...(crossLondon ? { crossLondon: true } : {}),
        },
      ];

      const combined =
        input.ticketType === "single"
          ? singleFares
          : input.ticketType === "return" || input.ticketType === "open_return"
            ? [...returnFares, ...singleFares]
            : [...singleFares, ...returnFares];

      return combined.toSorted((a, b) => a.pence - b.pence);
    }),
);

interface FlatNationalStop {
  readonly crs: string;
  readonly station: GbStation;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly toc: string;
  readonly eligibleSplitPoint: boolean;
}

function flattenNationalJourneyStops(journey: Journey): readonly FlatNationalStop[] {
  const flat: FlatNationalStop[] = [];
  for (let legIdx = 0; legIdx < journey.legs.length; legIdx++) {
    const leg = journey.legs[legIdx]!;
    const legToc = leg.toc ?? journey.legs.find((l) => l.toc !== null)?.toc ?? "NT";
    for (let c = 0; c < leg.calls.length; c++) {
      const call = leg.calls[c]!;
      const st = getGbStation(call.crs);
      if (!st) continue;
      const isLegStart = c === 0;
      const isLegEnd = c === leg.calls.length - 1;
      const isStart = legIdx === 0 && isLegStart;
      const isEnd = legIdx === journey.legs.length - 1 && isLegEnd;

      if (legIdx > 0 && isLegStart && flat.length > 0 && flat[flat.length - 1]!.crs === call.crs) {
        const prev = flat[flat.length - 1]!;
        flat[flat.length - 1] = {
          crs: prev.crs,
          station: prev.station,
          arrival: prev.arrival,
          departure: call.departure,
          toc: legToc,
          eligibleSplitPoint: true,
        };
        continue;
      }

      const eligibleSplitPoint =
        isStart || isEnd || (call.arrival !== null && call.departure !== null);
      flat.push({
        crs: call.crs,
        station: st,
        arrival: call.arrival,
        departure: call.departure,
        toc: legToc,
        eligibleSplitPoint,
      });
    }
  }
  return flat;
}

function segmentDistanceTenths(
  stops: readonly FlatNationalStop[],
  startIdx: number,
  endIdx: number,
): number {
  let total = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const a = stops[i]!.station;
    const b = stops[i + 1]!.station;
    if (LONDON_TERMINALS.has(a.crs) && LONDON_TERMINALS.has(b.crs)) continue;
    total += railDistanceTenths(a, b);
  }
  return total;
}

/** Standard UK statutory child fare: 50% off the adult undiscounted fare, floored to 5p. */
function statutoryChildUnit(undiscountedAdultPence: Pence): Pence {
  return applyPermilleDiscount(undiscountedAdultPence, 500, true);
}

/**
 * Computes exact integer-pence party total for `adults` + `children` + `railcards`.
 * Applies railcard discounts to eligible adults/children using `evaluateRailcardDiscount`.
 */
export const computeGroupPricing = heraFn("RailCore.computeGroupPricing")(function* (input: {
  readonly passengers: PassengerSelection;
  /** How the Railcard was judged on each ticket in `splitUnitPence`; `null` where none was presented. */
  readonly railcardResults: readonly (RailcardDiscountResult | null)[];
  readonly splitUnitPence: Pence;
  readonly throughUnitPence: Pence;
  readonly splitUndiscountedUnitPence: Pence;
  readonly throughUndiscountedUnitPence: Pence;
  readonly date: IsoDate;
  readonly departureMinutes: number;
  readonly ticketCode: string;
  readonly travelClass: "standard" | "first";
  readonly inNetworkArea: boolean;
  readonly whollyInLondonSouthEast: boolean;
  readonly bankHolidays: ReadonlySet<IsoDate>;
}) {
  const { passengers } = input;
  const primaryCard = passengers.railcards[0] ?? null;

  const evalChildUnit = (undiscountedAdultPence: Pence) =>
    Effect.gen(function* () {
      if (primaryCard === "FAM" || primaryCard === "NEW") {
        const res = yield* evaluateRailcardDiscount({
          railcard: primaryCard,
          farePence: undiscountedAdultPence,
          date: input.date,
          departureMinutes: input.departureMinutes,
          ticketCode: input.ticketCode,
          travelClass: input.travelClass,
          passengerType: "child",
          inNetworkArea: input.inNetworkArea,
          whollyInLondonSouthEast: input.whollyInLondonSouthEast,
          bankHolidays: input.bankHolidays,
        });
        if (res.eligible) return res.discountedPence;
      }
      return statutoryChildUnit(undiscountedAdultPence);
    });

  // Count how many adults each presented railcard covers (2TR covers 2, FAM covers up to 4, others 1).
  let discountedAdultSlots = 0;
  for (const rc of passengers.railcards) {
    if (rc === "FAM") discountedAdultSlots += 4;
    else if (rc === "2TR") discountedAdultSlots += 2;
    else discountedAdultSlots += 1;
  }
  const rawCoveredAdults = Math.min(passengers.adults, discountedAdultSlots);
  const rawFullFareAdults = Math.max(0, passengers.adults - rawCoveredAdults);

  const statutoryChildSplit = statutoryChildUnit(input.splitUndiscountedUnitPence);
  const childSplitUnit = yield* evalChildUnit(input.splitUndiscountedUnitPence);
  const childThroughUnit = yield* evalChildUnit(input.throughUndiscountedUnitPence);

  const partyTotal = (
    coveredUnit: Pence,
    fullUnit: Pence,
    childUnit: Pence,
  ): Pence => {
    let total = ZERO_PENCE;
    for (let i = 0; i < rawCoveredAdults; i++) total = addPence(total, coveredUnit);
    for (let i = 0; i < rawFullFareAdults; i++) total = addPence(total, fullUnit);
    for (let i = 0; i < passengers.children; i++) total = addPence(total, childUnit);
    return total;
  };
  const splitFull = input.splitUndiscountedUnitPence;
  const totalPence = partyTotal(input.splitUnitPence, splitFull, childSplitUnit);
  const throughTotalPence = partyTotal(
    input.throughUnitPence,
    input.throughUndiscountedUnitPence,
    childThroughUnit,
  );
  const undiscountedPartyTotalPence = partyTotal(splitFull, splitFull, statutoryChildSplit);
  const railcardApplied = totalPence < undiscountedPartyTotalPence;

  const savingsTotalPence = subtractPence(throughTotalPence, totalPence);
  const coveredAdults = rawCoveredAdults > 0 && input.splitUnitPence < splitFull ? rawCoveredAdults : 0;
  const adultUnitPence = coveredAdults > 0 ? input.splitUnitPence : splitFull;
  const childRailcardApplied =
    passengers.children > 0 &&
    (primaryCard === "FAM" || primaryCard === "NEW") &&
    childSplitUnit < statutoryChildSplit;

  return {
    adults: passengers.adults,
    children: passengers.children,
    adultUnitPence,
    fullAdultUnitPence: splitFull,
    childUnitPence: childSplitUnit,
    coveredAdults,
    childRailcardApplied,
    totalPence,
    totalDisplay: formatGbp(totalPence),
    throughTotalPence,
    throughTotalDisplay: formatGbp(throughTotalPence),
    savingsTotalPence,
    savingsTotalDisplay: formatGbp(savingsTotalPence),
    undiscountedPartyTotalPence,
    railcardApplied,
    railcardExclusion: railcardApplied
      ? null
      : (input.railcardResults.find((result) => result !== null)?.reason ?? null),
  } satisfies GroupPricing;
});

const evaluateNationalJourney = heraFn("RailCore.evaluateNationalJourney")(function* (input: {
  readonly route: PlannedNationalRoute;
  readonly journey: Journey;
  readonly date: IsoDate;
  readonly passengers: PassengerSelection;
  readonly bankHolidays: ReadonlySet<IsoDate>;
}) {
  const { route, journey, date, passengers, bankHolidays } = input;
  const primaryRailcard = passengers.railcards[0] ?? null;
  const flat = flattenNationalJourneyStops(journey);

  const eligibleIndices: number[] = [];
  for (let i = 0; i < flat.length; i++) {
    if (flat[i]!.eligibleSplitPoint) eligibleIndices.push(i);
  }

  const m = eligibleIndices.length;
  const inNetworkArea = isLseStation(route.from) && isLseStation(route.to);
  const whollyInLse = inNetworkArea;

  const wholeRouteing: RouteCheckResult = {
    permitted: true,
    reason: journey.changes === 0 && !route.crossLondonTransfer
      ? "direct_train"
      : route.crossLondonTransfer
        ? "via_london_permitted"
        : "map_chain",
    matchedMaps: route.matchedMaps,
    matchedEasementRef: null,
    crossLondonTransfer: route.crossLondonTransfer,
    malteseCrossRequired: route.crossLondonTransfer,
    journeyDistanceHundredths: route.totalDistanceTenths * 10,
    shortestDistanceHundredths: route.totalDistanceTenths * 10,
  };

  const bestEdge = new Map<string, EvaluatedFareOption>();

  for (let a = 0; a < m; a++) {
    const startIdx = eligibleIndices[a]!;
    const fromStop = flat[startIdx]!;
    for (let b = a + 1; b < m; b++) {
      const endIdx = eligibleIndices[b]!;
      const toStop = flat[endIdx]!;
      const subSlice = flat.slice(startIdx, endIdx + 1);
      const rawDistTenths = segmentDistanceTenths(flat, startIdx, endIdx);
      const isWholeJourney = a === 0 && b === m - 1;
      // Pure inter-terminal transfer legs (e.g. Tube VIC->EUS) are never standalone split rail tickets.
      if (rawDistTenths === 0 && !isWholeJourney) continue;
      const distTenths = Math.max(10, rawDistTenths);

      // Determine effective TOC tariff for this sub-segment: through fares over multiple TOCs
      // inherit the highest-tariff operator on the segment (matching real UK ORCATS fare-setter rules).
      let segToc = fromStop.toc;
      let highestPermille = 0;
      const londonInSeg = new Set<string>();
      for (const s of subSlice) {
        if (LONDON_TERMINALS.has(s.crs)) londonInSeg.add(s.crs);
        const p = tariffPermilleFor(s.toc, londonInSeg.size > 0, s.station.region);
        if (p > highestPermille) {
          highestPermille = p;
          segToc = s.toc;
        }
      }

      const segCrossLondon = londonInSeg.size >= 2;
      const segTouchesLondon = londonInSeg.size >= 1;
      const segDep = fromStop.departure ?? fromStop.arrival ?? journey.departure;
      const segDayOffset = Math.floor(segDep / 1440);
      const segDate = segDayOffset > 0 ? addDays(date, segDayOffset) : date;

      const anytimePence = computeAnytimeSinglePence({
        distanceTenths: distTenths,
        toc: segToc,
        touchesLondon: segTouchesLondon,
        crossLondon: segCrossLondon,
        region: fromStop.station.region,
      });

      const superOk = isSuperOffPeakValid(segDate, segDep, bankHolidays);
      const offPeakOk = isWeekdayOffPeakValid(segDate, segDep, bankHolidays);

      let chosenPence = anytimePence;
      let ticketCode = "SOS";
      let ticketDesc = "ANYTIME S";
      let restrictionCode: string | null = null;
      let restrictionReason: "unrestricted" | "permitted" | "weekend_lifted" | "bank_holiday_lifted" =
        "unrestricted";
      let restrictionDesc = "";

      if (superOk) {
        chosenPence = maxPence(applyPermilleDiscount(anytimePence, 420, true), MIN_WALKUP_PENCE);
        ticketCode = "SSS";
        ticketDesc = "SUPER OFFPEAK S";
        restrictionCode = "YU";
        restrictionReason = isWeekend(segDate)
          ? "weekend_lifted"
          : isBankHoliday(segDate, bankHolidays)
            ? "bank_holiday_lifted"
            : "permitted";
        restrictionDesc = "SUPER OFF-PEAK";
      } else if (offPeakOk) {
        chosenPence = maxPence(applyPermilleDiscount(anytimePence, 280, true), MIN_WALKUP_PENCE);
        ticketCode = "SVS";
        ticketDesc = "OFF-PEAK S";
        restrictionCode = "JD";
        restrictionReason = isWeekend(segDate)
          ? "weekend_lifted"
          : isBankHoliday(segDate, bankHolidays)
            ? "bank_holiday_lifted"
            : "permitted";
        restrictionDesc = "OFF-PEAK";
      }

      let railcardResult: RailcardDiscountResult | null = null;
      let payablePence = chosenPence;
      if (primaryRailcard !== null) {
        railcardResult = yield* evaluateRailcardDiscount({
          railcard: primaryRailcard,
          farePence: chosenPence,
          date: segDate,
          departureMinutes: segDep,
          ticketCode,
          travelClass: "standard",
          originCrs: fromStop.crs,
          inNetworkArea: isLseStation(fromStop.station) && isLseStation(toStop.station),
          whollyInLondonSouthEast: isLseStation(fromStop.station) && isLseStation(toStop.station),
          bankHolidays,
        });
        payablePence = railcardResult.discountedPence;
      }

      const segRouteing: RouteCheckResult = {
        permitted: true,
        reason: segCrossLondon ? "via_london_permitted" : "map_chain",
        matchedMaps: route.matchedMaps,
        matchedEasementRef: null,
        crossLondonTransfer: segCrossLondon,
        malteseCrossRequired: segCrossLondon,
        journeyDistanceHundredths: distTenths * 10,
        shortestDistanceHundredths: distTenths * 10,
      };

      bestEdge.set(`${a}->${b}`, {
        from: fromStop.crs,
        to: toStop.crs,
        farePence: payablePence,
        originalPence: chosenPence,
        ticket: { code: ticketCode, description: ticketDesc, travelClass: "standard", kind: "single" },
        route: { code: "00000", description: segCrossLondon ? "+ANY PERMITTED" : "ANY PERMITTED" },
        toc: segToc,
        restriction: {
          valid: true,
          code: restrictionCode,
          reason: restrictionReason,
          minimumFareApplies: false,
          violatedSequence: null,
          violatedCrs: null,
          description: restrictionDesc,
        },
        railcard: railcardResult,
        routeing: segRouteing,
      });
    }
  }

  // Condition 14 DP over eligible scheduled calling points (ties favour fewer tickets / through).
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
      const opt = bestEdge.get(`${i}->${j}`);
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

  const throughFare = bestEdge.get(`0->${m - 1}`)!;
  const chosenLegs: EvaluatedFareOption[] = [];
  for (let cur = m - 1; cur > 0; cur = prevIdx[cur]!) {
    const opt = prevOpt[cur];
    if (!opt) break;
    chosenLegs.push(opt);
  }
  chosenLegs.reverse();

  const splitPence = chosenLegs.reduce((acc, leg) => addPence(acc, leg.farePence), ZERO_PENCE);
  const splitUndiscounted = chosenLegs.reduce(
    (acc, leg) => addPence(acc, leg.originalPence),
    ZERO_PENCE,
  );
  const throughPence = throughFare.farePence;
  const savingsPence = subtractPence(throughPence, splitPence);
  const splitStations = chosenLegs.slice(0, -1).map((leg) => leg.to);

  const splitTicket: JourneySplitResult = {
    throughPence,
    splitPence,
    savingsPence,
    bookingFeePence: ZERO_PENCE,
    isSplit: chosenLegs.length > 1,
    splitStations,
    legs: chosenLegs,
    throughFare,
    railcard: primaryRailcard,
    routeing: wholeRouteing,
  };

  // Build Standard vs First Class × Advance / Off-Peak / Anytime fare matrix for this departure.
  const depDate =
    Math.floor(journey.departure / 1440) > 0
      ? addDays(date, Math.floor(journey.departure / 1440))
      : date;
  const baseAnytime = computeAnytimeSinglePence({
    distanceTenths: route.totalDistanceTenths,
    toc: throughFare.toc,
    touchesLondon:
      Boolean(route.from.londonGroup) ||
      Boolean(route.to.londonGroup) ||
      route.crossLondonTransfer,
    crossLondon: route.crossLondonTransfer,
    region: route.from.region,
  });
  const baseOffPeak = maxPence(applyPermilleDiscount(baseAnytime, 280, true), MIN_WALKUP_PENCE);
  const baseAdvance = maxPence(applyPermilleDiscount(baseAnytime, 540, true), MIN_ADVANCE_PENCE);
  const firstAdvanceBase = maxPence(scalePermille(baseAdvance, 1650), MIN_ADVANCE_PENCE);
  const firstOffPeakBase = maxPence(scalePermille(baseOffPeak, 1650), MIN_WALKUP_PENCE);
  const firstAnytimeBase = maxPence(scalePermille(baseAnytime, 1680), MIN_WALKUP_PENCE);
  const offPeakAllowed = isWeekdayOffPeakValid(depDate, journey.departure, bankHolidays);

  const makeTier = (spec: {
    readonly code: string;
    readonly desc: string;
    readonly travelClass: "standard" | "first";
    readonly originalPence: Pence;
    readonly restrictionCode: string | null;
    readonly validForDeparture: boolean;
    readonly isAdvance: boolean;
  }) =>
    Effect.gen(function* () {
      let rc: RailcardDiscountResult | null = null;
      let amount = spec.originalPence;
      if (primaryRailcard !== null) {
        rc = yield* evaluateRailcardDiscount({
          railcard: primaryRailcard,
          farePence: spec.originalPence,
          date: depDate,
          departureMinutes: journey.departure,
          ticketCode: spec.code,
          travelClass: spec.travelClass,
          isAdvance: spec.isAdvance,
          originCrs: route.from.crs,
          inNetworkArea,
          whollyInLondonSouthEast: whollyInLse,
          bankHolidays,
        });
        amount = rc.discountedPence;
      }
      return {
        ticketCode: spec.code,
        description: spec.desc,
        travelClass: spec.travelClass,
        kind: "single" as const,
        amountPence: amount,
        originalPence: spec.originalPence,
        display: formatGbp(amount),
        restrictionCode: spec.restrictionCode,
        validForDeparture: spec.validForDeparture,
        railcard: rc,
      } satisfies FareMatrixTier;
    });

  const fareMatrix: JourneyFareMatrix = {
    standard: {
      advance: yield* makeTier({
        code: "ADV",
        desc: "ADVANCE SINGLE",
        travelClass: "standard",
        originalPence: baseAdvance,
        restrictionCode: null,
        validForDeparture: true,
        isAdvance: true,
      }),
      offPeak: yield* makeTier({
        code: "SVS",
        desc: "OFF-PEAK S",
        travelClass: "standard",
        originalPence: baseOffPeak,
        restrictionCode: "JD",
        validForDeparture: offPeakAllowed,
        isAdvance: false,
      }),
      anytime: yield* makeTier({
        code: "SOS",
        desc: "ANYTIME S",
        travelClass: "standard",
        originalPence: baseAnytime,
        restrictionCode: null,
        validForDeparture: true,
        isAdvance: false,
      }),
    },
    first: {
      advance: yield* makeTier({
        code: "FAP",
        desc: "FIRST ADVANCE S",
        travelClass: "first",
        originalPence: firstAdvanceBase,
        restrictionCode: null,
        validForDeparture: true,
        isAdvance: true,
      }),
      offPeak: yield* makeTier({
        code: "FSS",
        desc: "OFF-PEAK 1ST S",
        travelClass: "first",
        originalPence: firstOffPeakBase,
        restrictionCode: "JD",
        validForDeparture: offPeakAllowed,
        isAdvance: false,
      }),
      anytime: yield* makeTier({
        code: "FOS",
        desc: "ANYTIME 1ST S",
        travelClass: "first",
        originalPence: firstAnytimeBase,
        restrictionCode: null,
        validForDeparture: true,
        isAdvance: false,
      }),
    },
  };

  const groupPricing = yield* computeGroupPricing({
    passengers,
    railcardResults: chosenLegs.map((leg) => leg.railcard),
    splitUnitPence: splitPence,
    throughUnitPence: throughPence,
    splitUndiscountedUnitPence: splitUndiscounted,
    throughUndiscountedUnitPence: throughFare.originalPence,
    date: depDate,
    departureMinutes: journey.departure,
    ticketCode: throughFare.ticket.code,
    travelClass: "standard",
    inNetworkArea,
    whollyInLondonSouthEast: whollyInLse,
    bankHolidays,
  });

  return {
    journey,
    splitTicket,
    fareMatrix,
    groupPricing,
  } satisfies PlannedNationalJourneyItem;
});

/**
 * Pure Effect v4 nationwide UK multi-hop journey, fare-matrix, Railcard, and Condition 14
 * split-ticket planner for any valid Great Britain station pair (`dataSource: "national-network-model"`).
 */
export const planNationalJourneys = heraFn("RailCore.planNationalJourneys")(function* (
  input: NationalJourneyPlanInput,
) {
  const from = getGbStation(input.from);
  const to = getGbStation(input.to);
  if (!from || !to || from.crs === to.crs) {
    return null;
  }

  const route = findNationalRoute(from.crs, to.crs);
  if (!route) return null;

  const bankHolidays = input.bankHolidays ?? DEFAULT_UK_BANK_HOLIDAYS;
  const ticketType: TicketSearchType = input.ticketType ?? "single";
  const adults = Math.max(1, Math.min(9, Math.trunc(input.adults ?? 1)));
  const children = Math.max(0, Math.min(9, Math.trunc(input.children ?? 0)));

  const normalizedRailcards: RailcardCode[] = [];
  for (const raw of input.railcards ?? []) {
    const code = normalizeRailcardCode(raw);
    if (!code) {
      // Delegate validation through evaluateRailcardDiscount for consistent InvalidRailcardError.
      yield* evaluateRailcardDiscount({
        railcard: raw,
        farePence: ZERO_PENCE,
        date: input.date,
        departureMinutes: input.departAfter,
      });
    } else {
      normalizedRailcards.push(code);
    }
  }

  const passengers: PassengerSelection = {
    adults,
    children,
    railcards: normalizedRailcards,
  };

  const outboundRaw = buildNationalJourneys(route, input.date, input.departAfter, input.limit);
  const journeys: PlannedNationalJourneyItem[] = [];
  for (const journey of outboundRaw) {
    journeys.push(
      yield* evaluateNationalJourney({
        route,
        journey,
        date: input.date,
        passengers,
        bankHolidays,
      }),
    );
  }

  let returnJourneys: PlannedNationalJourneyItem[] | undefined;
  if (ticketType === "return" || input.returnDate !== undefined) {
    const retDate = input.returnDate ?? input.date;
    const retAfter = input.returnTime ?? Math.min(1380, (outboundRaw[0]?.arrival ?? input.departAfter) + 60);
    const revRoute = findNationalRoute(to.crs, from.crs);
    if (revRoute) {
      const revRaw = buildNationalJourneys(revRoute, retDate, retAfter, input.limit);
      returnJourneys = [];
      for (const revJourney of revRaw) {
        returnJourneys.push(
          yield* evaluateNationalJourney({
            route: revRoute,
            journey: revJourney,
            date: retDate,
            passengers,
            bankHolidays,
          }),
        );
      }
    }
  }

  const fares = yield* quoteNationalFares({
    from: from.crs,
    to: to.crs,
    date: input.date,
    ticketType,
  });

  return {
    dataSource: "national-network-model",
    from,
    to,
    route,
    ticketType,
    passengers,
    journeys,
    ...(returnJourneys !== undefined ? { returnJourneys } : {}),
    fares,
  } satisfies NationalJourneyPlanResult;
});

/**
 * The journey from its first train to its last, as a ticket between `from` and `to` covers it. A ticket names a
 * terminal and is good at any other it is linked to, so the Tube or walk at either end adds nothing to the fare.
 */
function rideBetween(journey: Journey, from: string, to: string): Journey {
  const rides = trainsOf(journey);
  const first = rides[0];
  const last = rides.at(-1);
  if (!first || !last) return journey;
  const links = Number(rides[0] !== journey.legs[0]) + Number(last !== journey.legs.at(-1));
  return {
    departure: first.departure,
    arrival: last.arrival,
    changes: journey.changes - links,
    legs: rides.map((leg) => ({
      ...leg,
      ...(leg === first ? { from } : {}),
      ...(leg === last ? { to } : {}),
      calls: leg.calls.map((call, i) => {
        if (leg === first && i === 0) return { ...call, crs: from };
        return leg === last && i === leg.calls.length - 1 ? { ...call, crs: to } : call;
      }),
    })),
  };
}

/**
 * Prices an externally-supplied real timetable `Journey` (e.g. from a published National Rail
 * timetable snapshot) using the integer-pence fare estimator and Condition 14 split-ticket DP
 * strictly over the real train's own calling points.
 */
export const evaluatePublishedJourneyWithModelFares = heraFn(
  "RailCore.evaluatePublishedJourneyWithModelFares",
)(function* (input: {
  readonly journey: Journey;
  readonly from: GbStation;
  readonly to: GbStation;
  readonly date: IsoDate;
  readonly passengers: PassengerSelection;
  readonly bankHolidays?: ReadonlySet<IsoDate>;
}) {
  const { journey, from, to, date, passengers } = input;
  const bankHolidays = input.bankHolidays ?? DEFAULT_UK_BANK_HOLIDAYS;
  const ride = rideBetween(journey, from.crs, to.crs);
  const flat = flattenNationalJourneyStops(ride);
  const totalDistanceTenths =
    flat.length >= 2 ? segmentDistanceTenths(flat, 0, flat.length - 1) : railDistanceTenths(from, to);

  const londonSeen = new Set<string>();
  for (const leg of ride.legs) {
    if (LONDON_TERMINALS.has(leg.from)) londonSeen.add(leg.from);
    if (LONDON_TERMINALS.has(leg.to)) londonSeen.add(leg.to);
    for (const call of leg.calls) {
      if (LONDON_TERMINALS.has(call.crs)) londonSeen.add(call.crs);
    }
  }

  const route: PlannedNationalRoute = {
    from,
    to,
    segments: [],
    totalDistanceTenths: Math.max(10, totalDistanceTenths),
    matchedMaps: [],
    crossLondonTransfer: londonSeen.size >= 2,
  };

  const priced = yield* evaluateNationalJourney({
    route,
    journey: ride,
    date,
    passengers,
    bankHolidays,
  });
  return { ...priced, journey };
});
