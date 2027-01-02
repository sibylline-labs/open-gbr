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

export interface FormatDateOptions {
  readonly month?: "long" | "short";
  readonly timeZone?: "UTC" | "Europe/London";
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
    const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", year: "numeric", ...tz }).formatToParts(date);
    const day = Number(parts.find((part) => part.type === "day")?.value);
    const monthIndex = Number(parts.find((part) => part.type === "month")?.value) - 1;
    const year = parts.find((part) => part.type === "year")?.value;
    const name = (month === "short" ? CY_MONTHS_SHORT : CY_MONTHS_LONG)[monthIndex];
    if (Number.isInteger(day) && day > 0 && name !== undefined && year !== undefined) {
      return `${day} ${name} ${year}`;
    }
  }
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month, year: "numeric", ...tz }).format(date);
}
