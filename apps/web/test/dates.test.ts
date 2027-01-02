import { describe, expect, test } from "bun:test";
import { formatLocaleDate, formatLocaleDateTime, formatLocaleShortDate, formatLocaleWeekdayTime } from "../src/lib/dates.ts";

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

  // admits: algorithmic: headless Chromium omits cy-GB ICU data and falls back to English weekdays/months; pins all 7 CLDR Welsh weekdays, DST midnight h23 rollover (00:30 not 24:30), en-GB parity, and invalid-date fallback.
  test("formats Welsh short dates, date-times, and weekday-times without relying on cy-GB ICU data", () => {
    // 2027-01-03 is a Sunday (index 0).
    const expectedWeekdays = ["Sul", "Llun", "Maw", "Mer", "Iau", "Gwe", "Sad"];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = new Date(Date.UTC(2027, 0, 3 + offset, 12, 0, 0));
      expect(formatLocaleShortDate(date, "cy-GB", "UTC")).toBe(`${expectedWeekdays[offset]}, ${3 + offset} Ion`);
      expect(formatLocaleWeekdayTime(date, "cy-GB", "UTC")).toBe(`${expectedWeekdays[offset]}, 12:00`);
      expect(formatLocaleShortDate(date, "en-GB", "UTC")).toBe(
        new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(date),
      );
      expect(formatLocaleWeekdayTime(date, "en-GB", "UTC")).toBe(
        new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(date),
      );
    }

    // 23:30 UTC on 31 July 2027 is Sunday 1 Aug 2027 00:30 BST in Europe/London (must format as 00:30, never 24:30).
    const summerMidnight = "2027-07-31T23:30:00Z";
    expect(formatLocaleDateTime(summerMidnight, "cy-GB", "Europe/London")).toBe("1 Awst 2027, 00:30");
    expect(formatLocaleWeekdayTime(summerMidnight, "cy-GB", "Europe/London")).toBe("Sul, 00:30");
    expect(formatLocaleShortDate(summerMidnight, "cy-GB", "Europe/London")).toBe("Sul, 1 Awst");
    expect(formatLocaleDateTime("2027-01-02T12:00:00Z", "cy-GB", "Europe/London")).toBe("2 Ion 2027, 12:00");
    expect(formatLocaleDateTime("2027-01-02T12:00:00Z", "en-GB", "Europe/London")).toBe(
      new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }).format(
        new Date("2027-01-02T12:00:00Z"),
      ),
    );

    expect(formatLocaleShortDate("bad", "cy-GB")).toBe("bad");
    expect(formatLocaleDateTime("bad", "cy-GB")).toBe("bad");
    expect(formatLocaleWeekdayTime("bad", "cy-GB")).toBe("bad");
    expect(formatLocaleShortDate(new Date("bad"), "cy-GB")).toBe("");
    expect(formatLocaleDateTime(new Date("bad"), "cy-GB")).toBe("");
    expect(formatLocaleWeekdayTime(new Date("bad"), "cy-GB")).toBe("");
  });
});
