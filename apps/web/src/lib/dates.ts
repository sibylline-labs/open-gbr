import type { Locale } from "./i18n.ts";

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

const CY_WEEKDAYS_SHORT = ["Sul", "Llun", "Maw", "Mer", "Iau", "Gwe", "Sad"] as const;

type DateTimeZone = "UTC" | "Europe/London";

export interface FormatDateOptions {
  readonly month?: "long" | "short";
  readonly timeZone?: DateTimeZone;
}

function calendarParts(date: Date, timeZone: DateTimeZone | undefined) {
  const tz = timeZone === undefined ? {} : { timeZone };
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...tz,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  const day = Number(pick("day"));
  const monthIndex = Number(pick("month")) - 1;
  const year = Number(pick("year"));
  const hour = pick("hour");
  const minute = pick("minute");
  if (!Number.isInteger(day) || day <= 0 || !Number.isInteger(monthIndex) || !Number.isInteger(year) || hour === undefined || minute === undefined) {
    return null;
  }
  const weekdayIndex = new Date(Date.UTC(year, monthIndex, day)).getUTCDay();
  return { day, monthIndex, year, weekdayIndex, hour, minute };
}

function parseDate(value: Date | string): Date {
  return typeof value === "string" ? new Date(value) : value;
}

/**
 * Formats a calendar date in English or Welsh using explicit CLDR Welsh month names, because headless Chromium builds
 * may omit `cy-GB` ICU data and fall back to English month names.
 */
export function formatLocaleDate(value: Date | string, locale: Locale, options: FormatDateOptions = {}): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value.slice(0, 10) : "";
  const month = options.month ?? "long";
  const tz = options.timeZone === undefined ? {} : { timeZone: options.timeZone };
  if (locale === "cy-GB") {
    const parts = calendarParts(date, options.timeZone);
    const name = parts === null ? undefined : (month === "short" ? CY_MONTHS_SHORT : CY_MONTHS_LONG)[parts.monthIndex];
    if (parts !== null && name !== undefined) {
      return `${parts.day} ${name} ${parts.year}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month, year: "numeric", ...tz }).format(date);
}

/** Formats a short weekday and calendar date (e.g. "Sat 2 Jan" / "Sad, 2 Ion") without relying on `cy-GB` ICU data. */
export function formatLocaleShortDate(value: Date | string, locale: Locale, timeZone: DateTimeZone = "UTC"): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  if (locale === "cy-GB") {
    const parts = calendarParts(date, timeZone);
    const weekday = parts === null ? undefined : CY_WEEKDAYS_SHORT[parts.weekdayIndex];
    const month = parts === null ? undefined : CY_MONTHS_SHORT[parts.monthIndex];
    if (parts !== null && weekday !== undefined && month !== undefined) {
      return `${weekday}, ${parts.day} ${month}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone }).format(date);
}

/** Formats a medium date and 24-hour time (e.g. "2 Jan 2027, 12:00" / "2 Ion 2027, 12:00") without relying on `cy-GB` ICU data. */
export function formatLocaleDateTime(value: Date | string, locale: Locale, timeZone: DateTimeZone = "Europe/London"): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  if (locale === "cy-GB") {
    const parts = calendarParts(date, timeZone);
    const month = parts === null ? undefined : CY_MONTHS_SHORT[parts.monthIndex];
    if (parts !== null && month !== undefined) {
      return `${parts.day} ${month} ${parts.year}, ${parts.hour}:${parts.minute}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
}

/** Formats a short weekday and 24-hour time (e.g. "Sat 12:00" / "Sad, 12:00") without relying on `cy-GB` ICU data. */
export function formatLocaleWeekdayTime(value: Date | string, locale: Locale, timeZone: DateTimeZone = "Europe/London"): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  if (locale === "cy-GB") {
    const parts = calendarParts(date, timeZone);
    const weekday = parts === null ? undefined : CY_WEEKDAYS_SHORT[parts.weekdayIndex];
    if (parts !== null && weekday !== undefined) {
      return `${weekday}, ${parts.hour}:${parts.minute}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone }).format(date);
}
