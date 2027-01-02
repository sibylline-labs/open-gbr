import type { Locale } from "./i18n.ts";

const CY_WEEKDAYS_SHORT = ["Sul", "Llun", "Maw", "Mer", "Iau", "Gwe", "Sad"] as const;

const CY_MONTHS_LONG = [
  "Ionawr",
  "Chwefror",
  "Mawrth",
  "Ebrill",
  "Mai",
  "Mehefin",
  "Gorffennaf",
  "Awst",
  "Medi",
  "Hydref",
  "Tachwedd",
  "Rhagfyr",
] as const;

const CY_MONTHS_SHORT = [
  "Ion",
  "Chw",
  "Maw",
  "Ebr",
  "Mai",
  "Meh",
  "Gor",
  "Awst",
  "Medi",
  "Hyd",
  "Tach",
  "Rhag",
] as const;

const EN_WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface FormatDateOptions {
  readonly month?: "long" | "short";
  readonly timeZone?: "UTC" | "Europe/London";
}

function cyParts(date: Date, timeZone?: "UTC" | "Europe/London") {
  const tz = timeZone === undefined ? {} : { timeZone };
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...tz,
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  const weekday = EN_WEEKDAY_INDEX[read("weekday") ?? ""];
  const day = Number(read("day"));
  const monthIndex = Number(read("month")) - 1;
  const year = read("year");
  const hour = read("hour");
  const minute = read("minute");
  return { weekday, day, monthIndex, year, hour, minute };
}

/**
 * Formats a calendar date in English or Welsh using explicit CLDR Welsh month names, because headless Chromium builds
 * may omit `cy-GB` ICU data and fall back to English month names.
 */
export function formatLocaleDate(value: Date | string, locale: Locale, options: FormatDateOptions = {}): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value.slice(0, 10) : "";
  const month = options.month ?? "long";
  const tz = options.timeZone === undefined ? {} : { timeZone: options.timeZone };
  if (locale === "cy-GB") {
    const { day, monthIndex, year } = cyParts(date, options.timeZone);
    const name = (month === "short" ? CY_MONTHS_SHORT : CY_MONTHS_LONG)[monthIndex];
    if (Number.isInteger(day) && day > 0 && name !== undefined && year !== undefined) {
      return `${day} ${name} ${year}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month, year: "numeric", ...tz }).format(date);
}

const EN_SHORT_JOURNEY = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** Formats an ISO calendar date (`YYYY-MM-DD`) as a short weekday + day + month (`Tue 12 Jan` / `Maw 12 Ion`). */
export function formatShortJourneyDate(isoDate: string, locale: Locale): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  if (locale === "cy-GB") {
    const { weekday, day, monthIndex } = cyParts(date, "UTC");
    const wk = weekday === undefined ? undefined : CY_WEEKDAYS_SHORT[weekday];
    const mon = CY_MONTHS_SHORT[monthIndex];
    if (wk !== undefined && Number.isInteger(day) && day > 0 && mon !== undefined) {
      return `${wk} ${day} ${mon}`;
    }
  }
  return EN_SHORT_JOURNEY.format(date);
}

const EN_LONDON_DATETIME = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/London",
});

/** Formats an ISO timestamp in `Europe/London` (`12 Jan 2027, 09:15` / `12 Ion 2027, 09:15`). */
export function formatLocaleDateTime(value: Date | string, locale: Locale): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  if (locale === "cy-GB") {
    const { day, monthIndex, year, hour, minute } = cyParts(date, "Europe/London");
    const mon = CY_MONTHS_SHORT[monthIndex];
    if (Number.isInteger(day) && day > 0 && mon !== undefined && year !== undefined && hour !== undefined && minute !== undefined) {
      return `${day} ${mon} ${year}, ${hour}:${minute}`;
    }
  }
  return EN_LONDON_DATETIME.format(date);
}

const EN_LONDON_WEEKDAY_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Formats an ISO timestamp as short weekday + `HH:MM` in `Europe/London` (`Tue 08:00` / `Maw 08:00`). */
export function formatWeekdayTime(value: Date | string, locale: Locale): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  if (locale === "cy-GB") {
    const { weekday, hour, minute } = cyParts(date, "Europe/London");
    const wk = weekday === undefined ? undefined : CY_WEEKDAYS_SHORT[weekday];
    if (wk !== undefined && hour !== undefined && minute !== undefined) {
      return `${wk} ${hour}:${minute}`;
    }
  }
  return EN_LONDON_WEEKDAY_TIME.format(date);
}
