/**
 * Pure zero-I/O RSPS5045 2-character restriction code evaluator.
 * Evaluates header date bands (`HD`), time restrictions (`TR`), time date bands (`TD`),
 * departure/arrival/via station targeting and exceptions, weekend/bank-holiday lifting,
 * and `minimumFareOnly` rules. Fails closed on unknown or unverified restriction codes.
 */
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { weekdayIndex, type IsoDate } from "./feeds/fixed-width.ts";
import {
  isCurrent,
  type PeriodMarker,
  type RailcardRestriction,
  type Restriction,
  type RestrictionDateBand,
  type RestrictionPeriod,
  type TimeRestriction,
  type TimeRestrictionDateBand,
} from "./feeds/rsps5045.ts";

const RESTRICTION_CODE_RE = /^[A-Z0-9]{2}$/;
const MINUTES_PER_DAY = 1440;

/** England & Wales statutory bank holidays for 2025–2027 (pure static calendar table). */
export const DEFAULT_UK_BANK_HOLIDAYS: ReadonlySet<IsoDate> = new Set<IsoDate>([
  "2025-01-01" as IsoDate,
  "2025-04-18" as IsoDate,
  "2025-04-21" as IsoDate,
  "2025-05-05" as IsoDate,
  "2025-05-26" as IsoDate,
  "2025-08-25" as IsoDate,
  "2025-12-25" as IsoDate,
  "2025-12-26" as IsoDate,
  "2026-01-01" as IsoDate,
  "2026-04-03" as IsoDate,
  "2026-04-06" as IsoDate,
  "2026-05-04" as IsoDate,
  "2026-05-25" as IsoDate,
  "2026-08-31" as IsoDate,
  "2026-12-25" as IsoDate,
  "2026-12-28" as IsoDate,
  "2027-01-01" as IsoDate,
  "2027-03-26" as IsoDate,
  "2027-03-29" as IsoDate,
  "2027-05-03" as IsoDate,
  "2027-05-31" as IsoDate,
  "2027-08-30" as IsoDate,
  "2027-12-27" as IsoDate,
  "2027-12-28" as IsoDate,
]);

export class InvalidRestrictionCodeError extends HeraError.define("InvalidRestrictionCodeError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Restriction codes must be exactly 2 uppercase alphanumeric characters",
  fields: { restrictionCode: Schema.String },
}) {}

/** A station call along a journey leg (times in minutes past midnight; >1439 for next morning). */
export interface RestrictionCall {
  readonly crs: string;
  readonly arrival: number | null;
  readonly departure: number | null;
}

/**
 * Station-level exception overriding a time restriction (e.g. a general morning restriction
 * that exempts departures from, arrivals at, or trains passing through specific CRS stations).
 */
export interface RestrictionStationException {
  readonly code: string;
  readonly sequence?: string;
  readonly direction?: "outward" | "return";
  readonly appliesTo: "arrival" | "departure" | "via";
  readonly exemptCrs: readonly string[];
}

export interface RestrictionTable {
  readonly periods: readonly RestrictionPeriod[];
  readonly restrictions: readonly Restriction[];
  readonly dateBands: readonly RestrictionDateBand[];
  readonly times: readonly TimeRestriction[];
  readonly timeDateBands: readonly TimeRestrictionDateBand[];
  readonly railcards?: readonly RailcardRestriction[];
  readonly stationExceptions?: readonly RestrictionStationException[];
}

export interface RestrictionEvalInput {
  readonly restrictionCode: string | null;
  readonly date: IsoDate;
  readonly direction?: "outward" | "return";
  readonly calls: readonly RestrictionCall[];
  readonly table: RestrictionTable;
  readonly bankHolidays?: ReadonlySet<IsoDate>;
}

export type RestrictionReason =
  | "unrestricted"
  | "permitted"
  | "weekend_lifted"
  | "bank_holiday_lifted"
  | "date_band_lifted"
  | "station_exception"
  | "minimum_fare_only"
  | "time_restriction"
  | "unknown_restriction_code"
  | "unverified_restriction";

export interface RestrictionEvalResult {
  readonly valid: boolean;
  readonly code: string | null;
  readonly reason: RestrictionReason;
  /** True when a matching `TR` has `minimumFareOnly: true` (ticket stays valid with railcard floor). */
  readonly minimumFareApplies: boolean;
  readonly violatedSequence: string | null;
  readonly violatedCrs: string | null;
  readonly description: string;
}

/** True on Saturday (5) or Sunday (6). */
export function isWeekend(date: IsoDate): boolean {
  return weekdayIndex(date) >= 5;
}

/** True when `date` falls in `bankHolidays` (defaults to UK England & Wales bank holidays). */
export function isBankHoliday(
  date: IsoDate,
  bankHolidays: ReadonlySet<IsoDate> = DEFAULT_UK_BANK_HOLIDAYS,
): boolean {
  return bankHolidays.has(date);
}

/** Checks whether a `MMDD` date falls inside `[fromMmdd, toMmdd]` inclusive, supporting year wrap. */
export function mmddInBand(mmdd: string, fromMmdd: string, toMmdd: string): boolean {
  if (fromMmdd <= toMmdd) return mmdd >= fromMmdd && mmdd <= toMmdd;
  return mmdd >= fromMmdd || mmdd <= toMmdd;
}

function bandMatchesDate(band: Pick<RestrictionDateBand, "fromMmdd" | "toMmdd" | "days">, date: IsoDate): boolean {
  const mmdd = `${date.slice(5, 7)}${date.slice(8, 10)}`;
  const day = weekdayIndex(date);
  return mmddInBand(mmdd, band.fromMmdd, band.toMmdd) && band.days[day] === "Y";
}

function isWeekdayOnlyBand(days: string): boolean {
  return days.slice(5, 7) === "NN";
}

function timeInWindow(minutes: number, fromMinutes: number, toMinutes: number): boolean {
  const tod = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (fromMinutes <= toMinutes) return tod >= fromMinutes && tod <= toMinutes;
  return tod >= fromMinutes || tod <= toMinutes;
}

function activePeriods(periods: readonly RestrictionPeriod[], date: IsoDate): readonly PeriodMarker[] {
  const active: PeriodMarker[] = [];
  for (const p of periods) {
    if (isCurrent(p, date) && !active.includes(p.period)) active.push(p.period);
  }
  return active;
}

function isExemptByStationException(
  exceptions: readonly RestrictionStationException[] | undefined,
  tr: TimeRestriction,
  matchedCrs: string,
): boolean {
  if (!exceptions || exceptions.length === 0) return false;
  return exceptions.some(
    (ex) =>
      ex.code === tr.code &&
      ex.appliesTo === tr.appliesTo &&
      (ex.sequence === undefined || ex.sequence === tr.sequence) &&
      (ex.direction === undefined || ex.direction === tr.direction) &&
      ex.exemptCrs.includes(matchedCrs),
  );
}

/**
 * Checks whether a single `TR` record matches any call along the journey.
 * Returns the matched CRS code, or `null` when the journey does not trigger this `TR`.
 */
function matchTimeRestriction(
  tr: TimeRestriction,
  calls: readonly RestrictionCall[],
  exceptions: readonly RestrictionStationException[] | undefined,
): { readonly matched: boolean; readonly crs: string | null; readonly exempted: boolean } {
  if (calls.length === 0) return { matched: false, crs: null, exempted: false };
  let exempted = false;

  if (tr.appliesTo === "departure") {
    if (tr.crs === null) {
      const origin = calls[0]!;
      const dep = origin.departure ?? origin.arrival;
      if (dep !== null && timeInWindow(dep, tr.fromMinutes, tr.toMinutes)) {
        if (isExemptByStationException(exceptions, tr, origin.crs)) {
          return { matched: false, crs: origin.crs, exempted: true };
        }
        return { matched: true, crs: origin.crs, exempted: false };
      }
      return { matched: false, crs: null, exempted: false };
    }
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i]!;
      if (call.crs !== tr.crs) continue;
      // Only check departure calls (origin or intermediate departure, not final alighting).
      if (i === calls.length - 1 && call.departure === null) continue;
      const dep = call.departure;
      if (dep !== null && timeInWindow(dep, tr.fromMinutes, tr.toMinutes)) {
        if (isExemptByStationException(exceptions, tr, call.crs)) {
          exempted = true;
          continue;
        }
        return { matched: true, crs: call.crs, exempted: false };
      }
    }
    return { matched: false, crs: null, exempted };
  }

  if (tr.appliesTo === "arrival") {
    if (tr.crs === null) {
      const dest = calls[calls.length - 1]!;
      const arr = dest.arrival ?? dest.departure;
      if (arr !== null && timeInWindow(arr, tr.fromMinutes, tr.toMinutes)) {
        if (isExemptByStationException(exceptions, tr, dest.crs)) {
          return { matched: false, crs: dest.crs, exempted: true };
        }
        return { matched: true, crs: dest.crs, exempted: false };
      }
      return { matched: false, crs: null, exempted: false };
    }
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i]!;
      if (call.crs !== tr.crs) continue;
      // Only check arrival calls (intermediate arrival or final destination, not initial origin).
      if (i === 0 && call.arrival === null) continue;
      const arr = call.arrival;
      if (arr !== null && timeInWindow(arr, tr.fromMinutes, tr.toMinutes)) {
        if (isExemptByStationException(exceptions, tr, call.crs)) {
          exempted = true;
          continue;
        }
        return { matched: true, crs: call.crs, exempted: false };
      }
    }
    return { matched: false, crs: null, exempted };
  }

  // appliesTo === "via": applies when passing through or calling at `tr.crs` (or any call if null).
  for (const call of calls) {
    if (tr.crs !== null && call.crs !== tr.crs) continue;
    const hit =
      (call.arrival !== null && timeInWindow(call.arrival, tr.fromMinutes, tr.toMinutes)) ||
      (call.departure !== null && timeInWindow(call.departure, tr.fromMinutes, tr.toMinutes));
    if (hit) {
      if (isExemptByStationException(exceptions, tr, call.crs)) {
        exempted = true;
        continue;
      }
      return { matched: true, crs: call.crs, exempted: false };
    }
  }
  return { matched: false, crs: null, exempted };
}

/**
 * Pure Effect v4 evaluator for RSPS5045 2-character restriction codes.
 */
export const evaluateRestriction = heraFn("RailCore.evaluateRestriction")(function* (
  input: RestrictionEvalInput,
) {
  const { restrictionCode, date, calls, table } = input;
  const direction = input.direction ?? "outward";
  const bankHolidays = input.bankHolidays ?? DEFAULT_UK_BANK_HOLIDAYS;

  if (restrictionCode === null) {
    return {
      valid: true,
      code: null,
      reason: "unrestricted",
      minimumFareApplies: false,
      violatedSequence: null,
      violatedCrs: null,
      description: "",
    } satisfies RestrictionEvalResult;
  }

  if (!RESTRICTION_CODE_RE.test(restrictionCode)) {
    return yield* new InvalidRestrictionCodeError({ restrictionCode });
  }

  const periods = activePeriods(table.periods, date);
  const header = table.restrictions.find(
    (r) => r.code === restrictionCode && periods.includes(r.period),
  );
  if (!header) {
    return {
      valid: false,
      code: restrictionCode,
      reason: "unknown_restriction_code",
      minimumFareApplies: false,
      violatedSequence: null,
      violatedCrs: null,
      description: "",
    } satisfies RestrictionEvalResult;
  }

  const weekend = isWeekend(date);
  const holiday = isBankHoliday(date, bankHolidays);

  // Header-level date bands (HD). If present, the restriction only applies when a band matches.
  const headerBands = table.dateBands.filter(
    (b) => b.code === restrictionCode && b.period === header.period,
  );
  if (headerBands.length > 0) {
    const matchingHeaderBands = headerBands.filter((b) => bandMatchesDate(b, date));
    if (matchingHeaderBands.length === 0) {
      return {
        valid: true,
        code: restrictionCode,
        reason: weekend ? "weekend_lifted" : "date_band_lifted",
        minimumFareApplies: false,
        violatedSequence: null,
        violatedCrs: null,
        description: header.description,
      } satisfies RestrictionEvalResult;
    }
    if (holiday && matchingHeaderBands.every((b) => isWeekdayOnlyBand(b.days))) {
      return {
        valid: true,
        code: restrictionCode,
        reason: "bank_holiday_lifted",
        minimumFareApplies: false,
        violatedSequence: null,
        violatedCrs: null,
        description: header.description,
      } satisfies RestrictionEvalResult;
    }
  }

  const allTimesForCode = table.times.filter(
    (t) => t.code === restrictionCode && t.period === header.period,
  );
  if (allTimesForCode.length === 0) {
    // Fail closed when a restriction header carries no machine-readable time records.
    return {
      valid: false,
      code: restrictionCode,
      reason: "unverified_restriction",
      minimumFareApplies: false,
      violatedSequence: null,
      violatedCrs: null,
      description: header.description,
    } satisfies RestrictionEvalResult;
  }

  const directionalTimes = allTimesForCode.filter((t) => t.direction === direction);
  let minimumFareApplies = false;
  let weekendLifted = false;
  let bankHolidayLifted = false;
  let dateBandLifted = false;
  let stationExceptionApplied = false;

  for (const tr of directionalTimes) {
    const tdBands = table.timeDateBands.filter(
      (b) =>
        b.code === tr.code &&
        b.period === tr.period &&
        b.sequence === tr.sequence &&
        b.direction === tr.direction,
    );

    if (tdBands.length > 0) {
      const matchedTd = tdBands.filter((b) => bandMatchesDate(b, date));
      if (matchedTd.length === 0) {
        if (weekend) weekendLifted = true;
        else dateBandLifted = true;
        continue;
      }
      if (holiday && matchedTd.every((b) => isWeekdayOnlyBand(b.days))) {
        bankHolidayLifted = true;
        continue;
      }
    } else if (headerBands.length === 0) {
      // Standard RSPS5045 weekday time restriction with no explicit HD/TD lifts on weekends & bank holidays.
      if (weekend) {
        weekendLifted = true;
        continue;
      }
      if (holiday) {
        bankHolidayLifted = true;
        continue;
      }
    }

    const match = matchTimeRestriction(tr, calls, table.stationExceptions);
    if (match.exempted) stationExceptionApplied = true;
    if (!match.matched) continue;

    if (tr.minimumFareOnly) {
      minimumFareApplies = true;
      continue;
    }

    return {
      valid: false,
      code: restrictionCode,
      reason: "time_restriction",
      minimumFareApplies: false,
      violatedSequence: tr.sequence,
      violatedCrs: match.crs,
      description: header.description,
    } satisfies RestrictionEvalResult;
  }

  const reason: RestrictionReason = minimumFareApplies
    ? "minimum_fare_only"
    : stationExceptionApplied
      ? "station_exception"
      : bankHolidayLifted
        ? "bank_holiday_lifted"
        : weekendLifted
          ? "weekend_lifted"
          : dateBandLifted
            ? "date_band_lifted"
            : "permitted";

  return {
    valid: true,
    code: restrictionCode,
    reason,
    minimumFareApplies,
    violatedSequence: null,
    violatedCrs: null,
    description: header.description,
  } satisfies RestrictionEvalResult;
});
