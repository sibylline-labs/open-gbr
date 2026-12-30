import { describe, expect, test } from "bun:test";
import { toIsoDate, type Pence } from "@open-gbr/rail-core";
import {
  evaluateCoreRailcardDiscount,
  formatGbp,
  priceCorridorFromCore,
} from "../src/lib/corridors.ts";
import { ALL_TRANSLATION_KEYS, DICTIONARIES } from "../src/lib/i18n.ts";

describe("bilingual copy and corridor pricing", () => {
  // admits: algorithmic: ensures en-GB and cy-GB dictionaries have 100% key parity and distinct Welsh translations, plus real @open-gbr/rail-core Paddington-Cardiff split math and 16-25 £12 morning floor + July/August exemption.
  test("maintains complete en-GB/cy-GB key parity and real @open-gbr/rail-core split & Railcard math", () => {
    const enKeys = Object.keys(DICTIONARIES["en-GB"]).toSorted();
    const cyKeys = Object.keys(DICTIONARIES["cy-GB"]).toSorted();
    expect(cyKeys).toEqual(enKeys);
    expect(ALL_TRANSLATION_KEYS.length).toBeGreaterThan(80);

    let translatedCount = 0;
    for (const key of ALL_TRANSLATION_KEYS) {
      expect(DICTIONARIES["en-GB"][key].trim().length).toBeGreaterThan(0);
      expect(DICTIONARIES["cy-GB"][key].trim().length).toBeGreaterThan(0);
      if (DICTIONARIES["cy-GB"][key] !== DICTIONARIES["en-GB"][key]) {
        translatedCount++;
      }
    }
    expect(translatedCount).toBeGreaterThanOrEqual(ALL_TRANSLATION_KEYS.length - 5);

    const padCdf = priceCorridorFromCore("pad-cdf", "offpeak", "none");
    expect(padCdf.anytimeReturnBenchmarkPence).toBe(29900 as Pence);
    expect(padCdf.throughPence).toBe(14950 as Pence);
    expect(padCdf.splitTotalPence).toBe(11200 as Pence);
    expect(padCdf.savingsPence).toBe(3750 as Pence);
    expect(padCdf.splitStations).toEqual(["SWI"]);
    expect(formatGbp(padCdf.bookingFeePence)).toBe("£0.00");

    // Real @open-gbr/rail-core 16-25 Railcard £12.00 morning minimum in Jan vs July exemption
    const winterMin = evaluateCoreRailcardDiscount({
      railcard: "YNG",
      farePence: 1500 as Pence,
      date: toIsoDate("2027-01-12")!,
      departureMinutes: 510,
      ticketCode: "SDS",
    });
    expect(winterMin.minimumFareApplied).toBe(true);
    expect(Number(winterMin.discountedPence)).toBe(1200);

    const summerExempt = evaluateCoreRailcardDiscount({
      railcard: "YNG",
      farePence: 1500 as Pence,
      date: toIsoDate("2027-07-14")!,
      departureMinutes: 510,
      ticketCode: "SDS",
    });
    expect(summerExempt.julyAugustExempt).toBe(true);
    expect(summerExempt.minimumFareApplied).toBe(false);
    expect(Number(summerExempt.discountedPence)).toBe(995);
  });
});
