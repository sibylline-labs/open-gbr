/**
 * Layout, accessibility and keyboard checks in real Chrome against the built web Worker.
 *
 * Uses the existing `cf build` output when there is one, so rebuild before running it locally:
 *   bun run build:cf && bun test test/ui-layout.test.ts
 * Needs an installed Google Chrome. Without one the suite is skipped locally and fails in CI.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import axe from "axe-core";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { startTopology, type TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { SKIN_LABELS, SKIN_NAMES, type SkinName } from "../src/lib/sibylline-skin-names.ts";
import { NAV_ROUTES } from "../src/lib/views.ts";

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1280, height: 840 },
] as const;

const PATHS = [...NAV_ROUTES.map((route) => route.href), "/no-such-page"];
const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;

const browser: Browser | null = await chromium
  .launch({ channel: "chrome" })
  .catch((error: unknown) => {
    if (process.env.CI) throw error;
    console.warn("Skipping browser layout checks: Google Chrome is not installed.");
    return null;
  });

let topology: TopologyHandle;

async function openPage(
  path: string,
  viewport: { readonly width: number; readonly height: number },
  locale: "en-GB" | "cy-GB" = "en-GB",
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser!.newContext({ viewport, reducedMotion: "reduce" });
  await context.addInitScript((saved) => {
    localStorage.setItem("open-gbr:locale:v1", saved);
  }, locale);
  const page = await context.newPage();
  await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  if (path === "/" || path === "/proofs") {
    await page.getByText(/^\d+ms$/).first().waitFor();
  }
  return { page, context };
}

/**
 * Waits for a skin change to finish painting. Reduced motion shortens transitions to 0.01ms but does not
 * remove them, and an inherited colour starts a new one at each level of nesting. Transitions inside a
 * closed disclosure finish but stay listed.
 */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let quiet = 0; quiet < 3; ) {
      await new Promise((painted) => requestAnimationFrame(painted));
      const moving = document.getAnimations().some((animation) => animation.playState !== "finished");
      quiet = moving ? 0 : quiet + 1;
    }
  });
}

/** Everything wrong with the page as it is currently rendered; an empty list is a pass. */
async function defects(page: Page): Promise<string[]> {
  // From the top, so the sticky masthead is not covering part of a control when axe measures it.
  await page.evaluate(() => window.scrollTo(0, 0));

  // This callback is serialised into the page, so its helpers have to live inside it.
  /* oxlint-disable unicorn/consistent-function-scoping */
  const layout = await page.evaluate(() => {
    const found: string[] = [];
    const name = (el: Element) =>
      `<${el.tagName.toLowerCase()}> "${(el.textContent ?? "").trim().slice(0, 40)}"`;
    const width = document.documentElement.clientWidth;

    if (document.documentElement.scrollWidth > width) {
      found.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    }

    const scrolls = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };

    for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);

      if ((box.right > width + 1 || box.left < -1) && !scrolls(el)) {
        found.push(`outside the viewport: ${name(el)}`);
      }

      const corner = style.borderTopLeftRadius;
      const radius = corner.endsWith("%")
        ? (Number.parseFloat(corner) / 100) * Math.min(box.width, box.height)
        : Number.parseFloat(corner);
      if (radius > 8 && (box.width > 8 || box.height > 8)) {
        found.push(`pill corner (${corner}): ${name(el)}`);
      }

      if (el.matches("button, select, input") && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== "ellipsis") {
        found.push(`label wider than its control: ${name(el)}`);
      }
    }

    for (const strip of document.querySelectorAll("dl")) {
      const values = [...strip.querySelectorAll("[data-metric]")].map((el) => ({
        cellTop: el.parentElement!.getBoundingClientRect().top,
        box: el.getBoundingClientRect(),
      }));
      for (const { cellTop, box } of values) {
        const neighbour = values.find((other) => Math.abs(other.cellTop - cellTop) < 1)!;
        if (Math.abs(box.bottom - neighbour.box.bottom) > 0.5) {
          found.push(`metric values off baseline: ${box.bottom}, ${neighbour.box.bottom}`);
        }
      }
    }

    for (const control of document.querySelectorAll('[role="tablist"], [role="radiogroup"]')) {
      // Tabs share the width on a phone, and from `sm` each takes the width of its label.
      if (getComputedStyle(control).display !== "grid") continue;
      const cells = [...control.querySelectorAll('[role="tab"], [role="radio"]')].map((cell) => cell.getBoundingClientRect());
      if (cells.some((cell) => Math.abs(cell.width - cells[0]!.width) > 1.5)) {
        found.push(`unequal segments: ${name(control)}`);
      }
    }

    for (const cell of document.querySelectorAll('[role="tab"], [role="radio"]')) {
      const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
      for (const word of text?.textContent?.matchAll(/[^\s-]+/g) ?? []) {
        const range = document.createRange();
        range.setStart(text!, word.index);
        range.setEnd(text!, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((line) => line.top)).size > 1) {
          found.push(`word broken across lines: ${name(cell)}`);
        }
      }
    }

    const boxes = [...document.querySelectorAll("header > div > *, header > div > nav > a")]
      .filter((el) => !el.matches("nav"))
      .map((el) => el.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .toSorted((a, b) => a.left - b.left);
    boxes.forEach((box, i) => {
      const next = boxes[i + 1];
      if (next && next.left < box.right - 0.5) found.push("header controls overlap");
    });
    return found;
  });
  /* oxlint-enable unicorn/consistent-function-scoping */

  await page.evaluate(axe.source);
  const violations = await page.evaluate(async () => {
    const results = await (window as unknown as { axe: typeof axe }).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return results.violations.map(
      (v) => `axe ${v.id}: ${v.nodes.map((node) => node.target.join(" ")).join(" | ")}`,
    );
  });

  return [...layout, ...violations];
}

/** Audits the page in every skin, keyed so one assertion reports them all. */
async function defectsBySkin(page: Page): Promise<Record<SkinName, string[]>> {
  const found: Record<SkinName, string[]> = { sibylline: [], gbr: [], govuk: [] };
  for (const skin of SKIN_NAMES) {
    await page.evaluate((id) => {
      document.documentElement.dataset.skin = id;
    }, skin);
    await settled(page);
    found[skin] = await defects(page);
  }
  return found;
}

const CLEAN: Record<SkinName, string[]> = { sibylline: [], gbr: [], govuk: [] };

describe.skipIf(browser === null)("web UI in Chrome", () => {
  beforeAll(async () => {
    topology = await startTopology({ workers: [{ appDir: "apps/web" }] });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const path of PATHS) {
    // admits: integration: real CSS layout and colour decide overflow, corner radii, shared baselines and contrast; happy-dom computes none of them.
    test(
      `${path} lays out cleanly under the demonstrator banner at every viewport and skin`,
      async () => {
        const found: Record<number, Record<SkinName, string[]>> = {};
        await Promise.all(
          VIEWPORTS.map(async (viewport) => {
            const { page, context } = await openPage(path, viewport);
            const banner = page.getByRole("complementary", { name: EN["demo.label"] });
            expect(await banner.innerText()).toBe(
              "DEMONSTRATOR \u2014 These are real RSPS3001 TEST tickets (not valid at station barriers)\u2026 for now. Why?",
            );
            expect(await banner.getByRole("link").getAttribute("href")).toBe("/architecture");
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            expect((await banner.boundingBox())?.y).toBe(0);
            found[viewport.width] = await defectsBySkin(page);
            await context.close();
          }),
        );
        expect(found).toEqual({ 375: CLEAN, 768: CLEAN, 1280: CLEAN });
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: longer Welsh labels and the states behind a click have their own wrapping, contrast and scroll regions.
  test(
    "Welsh copy and the opened states lay out cleanly at every viewport",
    async () => {
      await Promise.all(
        [...VIEWPORTS, { width: 1024, height: 768 }].map(async (viewport) => {
          const { page, context } = await openPage("/", viewport, "cy-GB");
          const cy = DICTIONARIES["cy-GB"];
          await page.getByRole("button", { name: cy["receipt.show"] }).click();
          await page.getByRole("button", { name: cy["aztec.tamperUtn"] }).click();
          await page.getByText(cy["aztec.verifyFail"]).waitFor();
          await page.getByRole("tab", { name: cy["sim.tabDst"] }).click();
          await page.getByRole("radio", { name: cy["sim.dstModeMutant"] }).click();
          await page.getByRole("radio", { name: cy["pragma.mutCustody"] }).click();
          expect({ viewport, defects: await defectsBySkin(page) }).toEqual({ viewport, defects: CLEAN });

          await page.getByRole("button", { name: /^Waled \d/ }).click();
          await page.getByRole("dialog", { name: cy["wallet.title"] }).waitFor();
          expect({ viewport, defects: await defectsBySkin(page) }).toEqual({ viewport, defects: CLEAN });
          await context.close();
        }),
      );
    },
    TIMEOUT_MS,
  );

  // admits: integration: focus movement, the native modal dialog and page navigation exist only in a browser.
  test(
    "the mobile menu reaches every route, closes on Escape and returns focus",
    async () => {
      const { page, context } = await openPage("/", VIEWPORTS[0]);
      const trigger = page.getByRole("button", { name: EN["a11y.menu"], exact: true });
      await trigger.click();
      const menu = page.getByRole("dialog", { name: EN["a11y.menu"] });
      expect(await menu.getByRole("link").allInnerTexts()).toEqual(
        NAV_ROUTES.map((route) => EN[route.labelKey]),
      );
      expect(await defectsBySkin(page)).toEqual(CLEAN);

      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);

      await trigger.click();
      await menu.getByRole("link", { name: EN["nav.proofs"] }).click();
      await page.waitForURL("**/proofs");
      await page.getByRole("heading", { level: 1, name: EN["sim.heading"] }).waitFor();
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: keyboard events, active-descendant focus and the resulting reprice run through real components in the browser.
  test(
    "the station field and the tabs work from the keyboard",
    async () => {
      const { page, context } = await openPage("/", VIEWPORTS[2]);
      const from = page.getByRole("combobox", { name: EN["search.fromLabel"], exact: true });
      await from.click();
      await from.press("ArrowDown");
      expect(await page.getByRole("option").count()).toBeGreaterThan(1);
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await from.fill("eus");
      expect(await page.getByRole("option").allInnerTexts()).toHaveLength(1);
      await from.press("ArrowDown");
      await from.press("Enter");
      expect(await from.inputValue()).toBe("London Euston (EUS)");
      const to = page.getByRole("combobox", { name: EN["search.toLabel"], exact: true });
      expect(await to.inputValue()).toBe("Manchester Piccadilly (MAN)");

      await from.fill("zzz");
      await page.getByText(EN["search.noStation"]).waitFor();
      await from.press("Escape");
      await from.blur();
      expect(await from.inputValue()).toBe("London Euston (EUS)");

      await page.getByRole("tab", { name: EN["sim.tabAttacks"] }).press("ArrowRight");
      const second = page.getByRole("tab", { name: EN["sim.tabDst"] });
      expect(await second.getAttribute("aria-selected")).toBe("true");
      expect(await second.evaluate((el) => el === document.activeElement)).toBe(true);
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: the pre-paint head script, storage, the address bar and computed tokens only meet in a browser.
  test(
    "a shared ?skin= link applies before paint, persists, and the switcher updates it",
    async () => {
      const { page, context } = await openPage("/?skin=govuk", VIEWPORTS[2]);
      const look = () =>
        page.evaluate(() => {
          const button = document.querySelector("main [data-slot=button]")!;
          return {
            skin: document.documentElement.dataset.skin,
            ground: getComputedStyle(document.body).backgroundColor,
            corner: getComputedStyle(button).borderTopLeftRadius,
          };
        });
      const govuk = { skin: "govuk", ground: "rgb(255, 255, 255)", corner: "0px" };
      expect(await look()).toEqual(govuk);

      // With app scripts blocked, only the head script can have applied the skin.
      const bare = await context.newPage();
      await bare.route("**/*.js", (route) => route.abort());
      await bare.goto(`${topology.url}/live`);
      expect(await bare.evaluate(() => document.documentElement.dataset.skin)).toBe("govuk");

      const switcher = page.getByRole("radiogroup", { name: EN["a11y.skinToggle"] });
      expect(await switcher.getByRole("radio").allInnerTexts()).toEqual(Object.values(SKIN_LABELS));
      await switcher.getByRole("radio", { name: "GBR", exact: true }).click();
      await settled(page);
      expect(await look()).toEqual({ skin: "gbr", ground: "rgb(248, 247, 244)", corner: "2px" });
      expect(new URL(page.url()).searchParams.get("skin")).toBe("gbr");
      await page.goto(`${topology.url}/live`);
      expect(await page.evaluate(() => document.documentElement.dataset.skin)).toBe("gbr");

      await page.goto(`${topology.url}/?skin=fluid`);
      expect(await page.evaluate(() => document.documentElement.dataset.skin)).toBe("gbr");
      await context.close();
    },
    TIMEOUT_MS,
  );
});
