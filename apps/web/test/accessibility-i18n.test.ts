import { describe, expect, test } from "bun:test";
import axe from "axe-core";
import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toIsoDate, type Pence } from "@open-gbr/rail-core";
import { OpenGbrApp } from "../src/components/OpenGbrApp.tsx";
import { contrastRatio, DESIGN_SYSTEM_CONTRAST_PAIRS } from "../src/lib/contrast.ts";
import {
  evaluateCoreRailcardDiscount,
  formatGbp,
  priceCorridorFromCore,
} from "../src/lib/corridors.ts";
import { ALL_TRANSLATION_KEYS, DICTIONARIES, type Locale } from "../src/lib/i18n.ts";

async function runAxeOnLocale(locale: Locale) {
  const html = renderToStaticMarkup(createElement(OpenGbrApp, { initialLocale: locale }));
  const win = new Window({ url: "https://open-gbr.example/" });
  win.document.write(
    `<!doctype html><html lang="${locale}"><head><title>Open GBR</title></head><body>${html}</body></html>`,
  );
  win.document.close();

  const originalGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    SVGElement: globalThis.SVGElement,
  };

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    SVGElement: win.SVGElement,
  });

  try {
    const results = await axe.run(win.document.documentElement as unknown as Element, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
      rules: {
        // Happy-DOM does not compute external Tailwind v4 stylesheets; contrast pairs are mathematically proven below.
        "color-contrast": { enabled: false },
      },
    });
    return { html, violations: results.violations };
  } finally {
    Object.assign(globalThis, originalGlobals);
    await win.happyDOM.close();
  }
}

describe("WCAG 2.2 AA Accessibility, Contrast & Bilingual (en-GB / cy-GB) Support", () => {
  // admits: algorithmic: verifies every foreground/background pair across paper, bone, sheet, teal, and night registers exceeds WCAG 2.2 AA contrast ratios.
  test("verifies every design-system token pair exceeds WCAG 2.2 AA contrast thresholds", () => {
    expect(DESIGN_SYSTEM_CONTRAST_PAIRS.length).toBeGreaterThanOrEqual(20);
    for (const pair of DESIGN_SYSTEM_CONTRAST_PAIRS) {
      const ratio = contrastRatio(pair.fg, pair.bgHex);
      expect(ratio).toBeGreaterThanOrEqual(pair.minRatio);
    }
  });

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

  // admits: integration: runs real axe-core WCAG 2.2 AA audit on rendered passenger app markup in both en-GB and cy-GB locales.
  test("renders passenger app in en-GB and cy-GB with zero axe-core WCAG 2.2 AA violations", async () => {
    const enAudit = await runAxeOnLocale("en-GB");
    expect(enAudit.violations).toEqual([]);
    expect(enAudit.html).toContain("£299.00");
    expect(enAudit.html).toContain("£804,000,000");
    expect(enAudit.html).toContain("TEST / UNACCREDITED ISSUER");

    const cyAudit = await runAxeOnLocale("cy-GB");
    expect(cyAudit.violations).toEqual([]);
    expect(cyAudit.html).toContain("Caerdydd Canolog");
    expect(cyAudit.html).toContain("Llundain Paddington");
    expect(cyAudit.html).toContain("PRAWF / CYHOEDDWR HEB ACHREDAD");
  });
});
