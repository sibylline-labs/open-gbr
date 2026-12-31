/**
 * Pure zero-I/O UK Railcard discount and minimum-fare evaluator.
 * Supports 16-25 (`YNG`), 26-30 (`TSU`), Two Together (`2TR`), Network (`NEW`),
 * Senior (`SRN`), Family & Friends (`FAM`), and Disabled Persons (`DIS`) in exact integer pence (`Pence`),
 * including the £12.00 morning minimum before 10:00 Mon–Fri and the 16-25 July/August exemption.
 */
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import type { IsoDate } from "./feeds/fixed-width.ts";
import {
  isCurrent,
  type Railcard,
  type RailcardMinimumFare,
  type RailcardRestriction,
  type StatusDiscount,
} from "./feeds/rsps5045.ts";
import {
  ZERO_PENCE,
  applyPermilleDiscount,
  clampMinimumFare,
  subtractPence,
  type Pence,
  pence,
} from "./money.ts";
import { DEFAULT_UK_BANK_HOLIDAYS, isBankHoliday, isWeekend } from "./restrictions.ts";

/** Canonical 3-character RSP Railcard codes supported by Open GBR. */
export const RAILCARD_CODES = ["YNG", "TSU", "2TR", "NEW", "SRN", "FAM", "DIS"] as const;
export type RailcardCode = (typeof RAILCARD_CODES)[number];

export const RailcardCodeSchema = Schema.Literals(RAILCARD_CODES);

export class InvalidRailcardError extends HeraError.define("InvalidRailcardError", {
  code: "invalid_request",
  status: 400,
  publicMessage:
    "Unsupported railcard code; expected YNG (16-25), TSU (26-30), 2TR (two-together), NEW (network), SRN (senior), FAM (family-and-friends), or DIS (disabled-persons)",
  fields: { railcard: Schema.String },
}) {}

const RAILCARD_ALIASES: Readonly<Record<string, RailcardCode>> = {
  YNG: "YNG",
  "16-25": "YNG",
  "16_25": "YNG",
  TSU: "TSU",
  "26-30": "TSU",
  "26_30": "TSU",
  "2TR": "2TR",
  "TWO-TOGETHER": "2TR",
  TWO_TOGETHER: "2TR",
  NEW: "NEW",
  NETWORK: "NEW",
  SRN: "SRN",
  SENIOR: "SRN",
  FAM: "FAM",
  "FAMILY-AND-FRIENDS": "FAM",
  FAMILY_AND_FRIENDS: "FAM",
  FAMILY: "FAM",
  DIS: "DIS",
  "DISABLED-PERSONS": "DIS",
  DISABLED_PERSONS: "DIS",
  DISABLED: "DIS",
};

/** Normalises RSP 3-char codes and human aliases to a canonical `RailcardCode`, or `null`. */
export function normalizeRailcardCode(raw: string): RailcardCode | null {
  return RAILCARD_ALIASES[raw.trim().toUpperCase()] ?? null;
}

/** Effect Schema accepting either RSP railcard codes (`YNG`) or aliases (`16-25`). */
export const RailcardQuerySchema = Schema.String.check(
  Schema.makeFilter((text: string) => normalizeRailcardCode(text) !== null, {
    expected: "a valid UK railcard code (YNG, TSU, 2TR, NEW, SRN, FAM, DIS, 16-25, 26-30, ...)",
  }),
);

interface RailcardRule {
  readonly code: RailcardCode;
  readonly name: string;
  readonly adultPermille: number;
  readonly childPermille: number;
  readonly allowsFirstClassWalkUp: boolean;
  /** Earliest Mon–Fri departure minute (inclusive) when railcard is valid; null = any time. */
  readonly weekdayStartMinutes: number | null;
  /** Mon–Fri morning minimum fare cutoff (exclusive, e.g. 600 = before 10:00). */
  readonly morningMinimumBeforeMinutes: number | null;
  /** Statutory minimum fare in integer pence when active. */
  readonly minimumFarePence: Pence | null;
  /** True when the morning minimum applies all day Mon–Fri (e.g. Network £13 from 10:00). */
  readonly weekdayAllDayMinimum: boolean;
  /** True when the morning minimum is lifted during July & August (16-25 Railcard). */
  readonly julyAugustExempt: boolean;
  /** True when restricted to the London & South East Network area. */
  readonly networkAreaOnly: boolean;
  /** True when morning peak travel wholly within London & South East is barred before 09:30. */
  readonly lsePeakBarBefore0930: boolean;
}

const STANDARD_RAILCARD_PERMILLE = 334;
const FAMILY_CHILD_PERMILLE = 600;
const MORNING_TEN_AM = 600;
const NINE_THIRTY_AM = 570;
const TWELVE_POUNDS_PENCE = pence(1200);
const THIRTEEN_POUNDS_PENCE = pence(1300);

export const RAILCARD_RULES: Readonly<Record<RailcardCode, RailcardRule>> = {
  YNG: {
    code: "YNG",
    name: "16-25 Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: STANDARD_RAILCARD_PERMILLE,
    allowsFirstClassWalkUp: false,
    weekdayStartMinutes: null,
    morningMinimumBeforeMinutes: MORNING_TEN_AM,
    minimumFarePence: TWELVE_POUNDS_PENCE,
    weekdayAllDayMinimum: false,
    julyAugustExempt: true,
    networkAreaOnly: false,
    lsePeakBarBefore0930: false,
  },
  TSU: {
    code: "TSU",
    name: "26-30 Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: STANDARD_RAILCARD_PERMILLE,
    allowsFirstClassWalkUp: false,
    weekdayStartMinutes: null,
    morningMinimumBeforeMinutes: MORNING_TEN_AM,
    minimumFarePence: TWELVE_POUNDS_PENCE,
    weekdayAllDayMinimum: false,
    julyAugustExempt: false,
    networkAreaOnly: false,
    lsePeakBarBefore0930: false,
  },
  "2TR": {
    code: "2TR",
    name: "Two Together Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: STANDARD_RAILCARD_PERMILLE,
    allowsFirstClassWalkUp: true,
    weekdayStartMinutes: NINE_THIRTY_AM,
    morningMinimumBeforeMinutes: null,
    minimumFarePence: null,
    weekdayAllDayMinimum: false,
    julyAugustExempt: false,
    networkAreaOnly: false,
    lsePeakBarBefore0930: false,
  },
  NEW: {
    code: "NEW",
    name: "Network Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: FAMILY_CHILD_PERMILLE,
    allowsFirstClassWalkUp: false,
    weekdayStartMinutes: MORNING_TEN_AM,
    morningMinimumBeforeMinutes: null,
    minimumFarePence: THIRTEEN_POUNDS_PENCE,
    weekdayAllDayMinimum: true,
    julyAugustExempt: false,
    networkAreaOnly: true,
    lsePeakBarBefore0930: false,
  },
  SRN: {
    code: "SRN",
    name: "Senior Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: STANDARD_RAILCARD_PERMILLE,
    allowsFirstClassWalkUp: true,
    weekdayStartMinutes: null,
    morningMinimumBeforeMinutes: null,
    minimumFarePence: null,
    weekdayAllDayMinimum: false,
    julyAugustExempt: false,
    networkAreaOnly: false,
    lsePeakBarBefore0930: true,
  },
  FAM: {
    code: "FAM",
    name: "Family & Friends Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: FAMILY_CHILD_PERMILLE,
    allowsFirstClassWalkUp: false,
    weekdayStartMinutes: null,
    morningMinimumBeforeMinutes: null,
    minimumFarePence: null,
    weekdayAllDayMinimum: false,
    julyAugustExempt: false,
    networkAreaOnly: false,
    lsePeakBarBefore0930: true,
  },
  DIS: {
    code: "DIS",
    name: "Disabled Persons Railcard",
    adultPermille: STANDARD_RAILCARD_PERMILLE,
    childPermille: STANDARD_RAILCARD_PERMILLE,
    allowsFirstClassWalkUp: true,
    weekdayStartMinutes: null,
    morningMinimumBeforeMinutes: null,
    minimumFarePence: null,
    weekdayAllDayMinimum: false,
    julyAugustExempt: false,
    networkAreaOnly: false,
    lsePeakBarBefore0930: false,
  },
};

export interface RailcardFeedData {
  readonly railcards?: readonly Railcard[];
  readonly minimumFares?: readonly RailcardMinimumFare[];
  readonly statusDiscounts?: readonly StatusDiscount[];
  readonly railcardRestrictions?: readonly RailcardRestriction[];
}

export interface RailcardDiscountInput {
  readonly railcard: string;
  readonly farePence: Pence;
  readonly date: IsoDate;
  /** Departure time in minutes past midnight (`0`..`1439`; values >= 1440 are normalised). */
  readonly departureMinutes: number;
  readonly ticketCode?: string;
  readonly travelClass?: "first" | "standard" | "undefined";
  readonly isAdvance?: boolean;
  readonly passengerType?: "adult" | "child";
  readonly routeCode?: string;
  readonly originCrs?: string;
  /** Set when a matched RSPS5045 `TR` record flagged `minimumFareOnly: true`. */
  readonly minimumFareTriggeredByRestriction?: boolean;
  /** Network Railcard area membership (defaults to `true` unless caller marks outside area). */
  readonly inNetworkArea?: boolean;
  /** True when the entire journey is inside the London & South East peak zone. */
  readonly whollyInLondonSouthEast?: boolean;
  readonly feedData?: RailcardFeedData;
  readonly bankHolidays?: ReadonlySet<IsoDate>;
}

export type RailcardDiscountReason =
  | "discounted"
  | "minimum_fare_applied"
  | "july_august_minimum_exempt"
  | "weekend_minimum_exempt"
  | "bank_holiday_minimum_exempt"
  | "advance_minimum_exempt"
  | "before_railcard_start_time"
  | "class_not_eligible"
  | "outside_railcard_area"
  | "railcard_banned_by_restriction"
  | "no_discount_category";

export interface RailcardDiscountResult {
  readonly railcard: RailcardCode;
  readonly eligible: boolean;
  readonly reason: RailcardDiscountReason;
  readonly originalPence: Pence;
  readonly discountedPence: Pence;
  readonly discountPence: Pence;
  readonly minimumFarePence: Pence | null;
  readonly minimumFareApplied: boolean;
  readonly julyAugustExempt: boolean;
}

function fullFareResult(
  railcard: RailcardCode,
  originalPence: Pence,
  reason: RailcardDiscountReason,
): RailcardDiscountResult {
  return {
    railcard,
    eligible: false,
    reason,
    originalPence,
    discountedPence: originalPence,
    discountPence: ZERO_PENCE,
    minimumFarePence: null,
    minimumFareApplied: false,
    julyAugustExempt: false,
  };
}

function isJulyOrAugust(date: IsoDate): boolean {
  const month = date.slice(5, 7);
  return month === "07" || month === "08";
}

function resolveFeedPermille(
  code: RailcardCode,
  passengerType: "adult" | "child",
  date: IsoDate,
  feedData: RailcardFeedData | undefined,
): { readonly permille: number | null; readonly banned: boolean } {
  if (!feedData?.railcards || !feedData.statusDiscounts) {
    return { permille: null, banned: false };
  }
  const card = feedData.railcards.find((r) => r.code === code && isCurrent(r, date));
  if (!card) return { permille: null, banned: false };
  const statusCode = passengerType === "child" ? card.childStatus : card.adultStatus;
  if (!statusCode) return { permille: null, banned: false };
  const dis = feedData.statusDiscounts.find((d) => d.statusCode === statusCode && date <= d.to);
  if (!dis) return { permille: null, banned: false };
  if (dis.indicator === "X" || dis.indicator === "N") return { permille: null, banned: true };
  return { permille: dis.permille, banned: false };
}

function resolveFeedMinimumPence(
  code: RailcardCode,
  ticketCode: string | undefined,
  date: IsoDate,
  feedData: RailcardFeedData | undefined,
): Pence | null {
  if (!ticketCode || !feedData?.minimumFares) return null;
  const hit = feedData.minimumFares.find(
    (m) => m.railcardCode === code && m.ticketCode === ticketCode && isCurrent(m, date),
  );
  return hit ? hit.pence : null;
}

function isBannedByRailcardRestriction(
  code: RailcardCode,
  input: RailcardDiscountInput,
): boolean {
  const restrictions = input.feedData?.railcardRestrictions;
  if (!restrictions) return false;
  return restrictions.some(
    (rr) =>
      rr.railcardCode === code &&
      rr.totalBan &&
      (rr.ticketCode === null || rr.ticketCode === input.ticketCode) &&
      (rr.routeCode === null || rr.routeCode === input.routeCode) &&
      (rr.originCrs === null || rr.originCrs === input.originCrs),
  );
}

/**
 * Pure Effect v4 evaluator for UK Railcard discounts and morning minimum fares.
 */
export const evaluateRailcardDiscount = heraFn("RailCore.evaluateRailcardDiscount")(function* (
  input: RailcardDiscountInput,
) {
  const code = normalizeRailcardCode(input.railcard);
  if (!code) {
    return yield* new InvalidRailcardError({ railcard: input.railcard });
  }

  const rule = RAILCARD_RULES[code];
  const originalPence = input.farePence;
  const travelClass = input.travelClass ?? "standard";
  const passengerType = input.passengerType ?? "adult";
  const isAdvance = input.isAdvance ?? (input.ticketCode?.startsWith("A") ?? false);
  const bankHolidays = input.bankHolidays ?? DEFAULT_UK_BANK_HOLIDAYS;
  const weekend = isWeekend(input.date);
  const holiday = isBankHoliday(input.date, bankHolidays);
  const isWeekday = !weekend && !holiday;
  const tod = ((input.departureMinutes % 1440) + 1440) % 1440;

  if (travelClass === "first" && !rule.allowsFirstClassWalkUp && !isAdvance) {
    return fullFareResult(code, originalPence, "class_not_eligible");
  }

  if (rule.networkAreaOnly && input.inNetworkArea === false) {
    return fullFareResult(code, originalPence, "outside_railcard_area");
  }

  if (isBannedByRailcardRestriction(code, input)) {
    return fullFareResult(code, originalPence, "railcard_banned_by_restriction");
  }

  if (isWeekday && rule.weekdayStartMinutes !== null && tod < rule.weekdayStartMinutes) {
    return fullFareResult(code, originalPence, "before_railcard_start_time");
  }

  if (isWeekday && rule.lsePeakBarBefore0930 && input.whollyInLondonSouthEast && tod < NINE_THIRTY_AM) {
    return fullFareResult(code, originalPence, "before_railcard_start_time");
  }

  const feedDiscount = resolveFeedPermille(code, passengerType, input.date, input.feedData);
  if (feedDiscount.banned) {
    return fullFareResult(code, originalPence, "no_discount_category");
  }

  const permille =
    feedDiscount.permille ??
    (passengerType === "child" ? rule.childPermille : rule.adultPermille);
  const rawDiscounted = applyPermilleDiscount(originalPence, permille, true);

  // Determine whether a minimum fare applies (adult fares only per RSPS5045 §4.15.1.1).
  const feedMinPence = resolveFeedMinimumPence(code, input.ticketCode, input.date, input.feedData);
  const candidateMinPence = feedMinPence ?? rule.minimumFarePence;
  const summer = isJulyOrAugust(input.date);

  let minimumApplies = false;
  let julyAugustExempt = false;
  let reason: RailcardDiscountReason = "discounted";

  if (passengerType === "adult" && candidateMinPence !== null) {
    const inMorningWindow =
      rule.morningMinimumBeforeMinutes !== null && tod < rule.morningMinimumBeforeMinutes;
    const triggered =
      inMorningWindow ||
      (rule.weekdayAllDayMinimum && isWeekday) ||
      input.minimumFareTriggeredByRestriction === true;

    if (triggered) {
      if (isAdvance && !rule.weekdayAllDayMinimum) {
        reason = "advance_minimum_exempt";
      } else if (weekend) {
        reason = "weekend_minimum_exempt";
      } else if (holiday) {
        reason = "bank_holiday_minimum_exempt";
      } else if (rule.julyAugustExempt && summer) {
        julyAugustExempt = true;
        reason = "july_august_minimum_exempt";
      } else {
        minimumApplies = true;
      }
    }
  }

  const finalPence =
    minimumApplies && candidateMinPence !== null
      ? clampMinimumFare(rawDiscounted, originalPence, candidateMinPence)
      : rawDiscounted;

  const minimumFareApplied = minimumApplies && finalPence > rawDiscounted;
  if (minimumFareApplied) {
    reason = "minimum_fare_applied";
  }

  return {
    railcard: code,
    eligible: true,
    reason,
    originalPence,
    discountedPence: finalPence,
    discountPence: subtractPence(originalPence, finalPence),
    minimumFarePence: minimumApplies ? candidateMinPence : null,
    minimumFareApplied,
    julyAugustExempt,
  } satisfies RailcardDiscountResult;
});
