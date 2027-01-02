import { describe, expect, test } from "bun:test";
import { formatLocaleDate, formatLocaleDateTime, formatShortJourneyDate, formatWeekdayTime } from "../src/lib/dates.ts";

describe("formatLocaleDate", () => {
  // admits: algorithmic: headless Chromium omits cy-GB ICU data and falls back to English month names; pins all 12 CLDR Welsh full/short month names, en-GB parity, Europe/London vs UTC rollover, and invalid-date fallback.
  test("formats Welsh and English months explicitly across timezones and invalid input", () => {
    const expectedLong = [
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
    ];
    const expectedShort = ["Ion", "Chw", "Maw", "Ebr", "Mai", "Meh", "Gor", "Awst", "Medi", "Hyd", "Tach", "Rhag"];

    for (let month = 0; month < 12; month += 1) {
      const iso = new Date(Date.UTC(2027, month, 1, 12, 0, 0)).toISOString();
      expect(formatLocaleDate(iso, "cy-GB", { month: "long", timeZone: "UTC" })).toBe(`1 ${expectedLong[month]} 2027`);
      expect(formatLocaleDate(iso, "cy-GB", { month: "short", timeZone: "UTC" })).toBe(`1 ${expectedShort[month]} 2027`);
      const enLong = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(iso),
      );
      expect(formatLocaleDate(iso, "en-GB", { month: "long", timeZone: "UTC" })).toBe(enLong);
    }

    // 23:30 UTC on 31 July 2027 is 00:30 BST on 1 August 2027 in Europe/London.
    const summerBoundary = "2027-07-31T23:30:00Z";
    expect(formatLocaleDate(summerBoundary, "cy-GB", { timeZone: "UTC" })).toBe("31 Gorffennaf 2027");
    expect(formatLocaleDate(summerBoundary, "cy-GB", { timeZone: "Europe/London" })).toBe("1 Awst 2027");

    expect(formatLocaleDate("not-a-date", "cy-GB", { month: "short" })).toBe("not-a-date");
    expect(formatLocaleDate("2027-99-99T00:00:00Z", "cy-GB")).toBe("2027-99-99");
  });

  // admits: algorithmic: headless Chromium omits cy-GB ICU weekday/month data; pins explicit CLDR Welsh short journey dates, date-time and weekday-time formatters across all 7 weekdays, BST rollover and invalid input.
  test("formats Welsh short journey dates and London timestamps explicitly", () => {
    const weekdays = ["Sul", "Llun", "Maw", "Mer", "Iau", "Gwe", "Sad"];
    // 2027-01-10 is Sunday through 2027-01-16 Saturday.
    for (let offset = 0; offset < 7; offset += 1) {
      const iso = `2027-01-${String(10 + offset).padStart(2, "0")}`;
      expect(formatShortJourneyDate(iso, "cy-GB")).toBe(`${weekdays[offset]} ${10 + offset} Ion`);
    }
    expect(formatShortJourneyDate("2027-01-12", "en-GB")).toBe("Tue 12 Jan");
    expect(formatShortJourneyDate("not-a-date", "cy-GB")).toBe("not-a-date");

    expect(formatLocaleDateTime("2027-01-12T09:15:00Z", "cy-GB")).toBe("12 Ion 2027, 09:15");
    expect(formatLocaleDateTime("2027-07-31T23:30:00Z", "cy-GB")).toBe("1 Awst 2027, 00:30");
    expect(formatLocaleDateTime("2027-01-12T09:15:00Z", "en-GB")).toBe(
      new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }).format(
        new Date("2027-01-12T09:15:00Z"),
      ),
    );

    expect(formatWeekdayTime("2027-01-12T08:00:00Z", "cy-GB")).toBe("Maw 08:00");
    expect(formatWeekdayTime("2027-07-31T23:30:00Z", "cy-GB")).toBe("Sul 00:30");
    expect(formatWeekdayTime("2027-01-12T08:00:00Z", "en-GB")).toBe("Tue 08:00");
  });
});
