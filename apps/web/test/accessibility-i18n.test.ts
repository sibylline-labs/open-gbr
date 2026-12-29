import { describe, expect, test } from "bun:test";
import axe from "axe-core";
import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenGbrApp } from "../src/components/OpenGbrApp.tsx";
import { contrastRatio, DESIGN_SYSTEM_CONTRAST_PAIRS } from "../src/lib/contrast.ts";
import { applyRailcardPence, formatGbp, priceCorridor } from "../src/lib/corridors.ts";
import { ALL_TRANSLATION_KEYS, DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import type { Pence } from "@open-gbr/rail-core";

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

  // admits: algorithmic: ensures en-GB and cy-GB dictionaries have 100% key parity and distinct non-empty Welsh translations, plus exact Cardiff-Paddington £299 split math and Railcard £12 floor.
  test("maintains complete en-GB/cy-GB key parity and exact integer-pence Cardiff-Paddington split pricing", () => {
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

    const cdfPad = priceCorridor("cdf-pad", "anytime", "none");
    expect(cdfPad.itinerary.throughPence).toBe(29900 as Pence);
    expect(cdfPad.itinerary.totalPence).toBeLessThan(29900);
    expect(cdfPad.itinerary.savingsPence).toBe((29900 - cdfPad.itinerary.totalPence) as Pence);
    expect(formatGbp(cdfPad.bookingFeePence)).toBe("£0.00");

    // 16-25 Railcard minimum £12.00 Anytime floor on a £15.00 leg (2/3 = £10.00 -> floored to £12.00)
    const minFloored = applyRailcardPence(1500 as Pence, "16-25", "anytime");
    expect(minFloored.minFareApplied).toBe(true);
    expect(minFloored.discountedPence).toBe(1200 as Pence);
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
