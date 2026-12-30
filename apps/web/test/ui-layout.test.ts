/**
 * Layout, accessibility and keyboard checks in real Chrome against the built web Worker.
 *
 * Uses the existing `cf build` output when there is one, so rebuild before running it locally:
 *   bun run build:cf && bun test test/ui-layout.test.ts
 * Needs an installed Google Chrome. Without one the suite is skipped locally and fails in CI.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import axe from "axe-core";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { startTopology, type TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { SKIN_LABELS, SKIN_NAMES, type SkinName } from "../src/lib/sibylline-skin-names.ts";
import { NAV_ROUTES } from "../src/lib/nav.ts";

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1280, height: 840 },
] as const;

/** A phone held upright, and the same phone once its keyboard has taken the bottom of the page. */
const PHONE = { viewport: VIEWPORTS[0], hasTouch: true, isMobile: true } as const;
const KEYBOARD_OPEN = { width: 375, height: 420 } as const;

/** Within the modelled timetable whatever day the suite runs. */
const TRAVEL_DATE = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const SEARCH = `from=PAD&to=PNZ&date=${TRAVEL_DATE}&time=10:00&adults=2&children=1&railcard=2TR`;
const PATHS = [
  ...NAV_ROUTES.map((route) => route.href),
  `/results?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`,
  `/checkout?${SEARCH}&type=single`,
  "/no-such-page",
];
const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;

function cachedChromiumShell(): string | undefined {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "Library", "Caches", "ms-playwright"),
  ].filter((dir): dir is string => typeof dir === "string" && dir.length > 0 && existsSync(dir));
  for (const root of roots) {
    const dirs = readdirSync(root).filter((name) => name.startsWith("chromium_headless_shell-")).toSorted().toReversed();
    for (const dir of dirs) {
      for (const sub of [
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-headless-shell-mac-x64/chrome-headless-shell",
      ]) {
        const candidate = join(root, dir, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

const browser: Browser | null = await chromium
  .launch({ channel: "chrome" })
  .catch(() => chromium.launch())
  .catch((error: unknown) => {
    const executablePath = cachedChromiumShell();
    if (executablePath) return chromium.launch({ executablePath });
    if (process.env.CI) throw error;
    console.warn("Skipping browser layout checks: Google Chrome is not installed.");
    return null;
  });

let topology: TopologyHandle;
/** A device whose wallet holds a ticket the ticketing system really issued. */
let wallet: Awaited<ReturnType<BrowserContext["storageState"]>>;

/** Collects what the page logs as an error or a warning, and what it throws. */
function listen(page: Page): string[] {
  const noise: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") noise.push(message.text());
  });
  page.on("pageerror", (error) => noise.push(String(error)));
  return noise;
}

/** On a phone a closed station field is a button, named by its label and what it holds. */
const phoneField = (page: Page, label: string) => main(page).getByRole("button", { name: new RegExp(`^${RegExp.escape(label)}`) });

const main = (page: Page) => page.getByRole("main");

/** Buys a ticket from the results of a search, ending on the wallet page. */
async function buyTicket(page: Page, search: string, button: string = EN["checkout.test"]): Promise<void> {
  await page.goto(`${topology.url}/results?${search}`);
  await main(page).getByRole("link", { name: EN["results.continue"] }).click();
  await main(page).getByRole("button", { name: button }).click();
  await page.waitForURL("**/tickets");
  await main(page).getByRole("article").first().waitFor();
}

async function openPage(
  path: string,
  viewport: { readonly width: number; readonly height: number },
  locale: "en-GB" | "cy-GB" = "en-GB",
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser!.newContext({ viewport, reducedMotion: "reduce", storageState: wallet });
  await context.addInitScript((saved) => {
    localStorage.setItem("open-gbr:locale:v1", saved);
  }, locale);
  const page = await context.newPage();
  const response = await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
  expect(response?.status()).toBe(path === "/no-such-page" ? 404 : 200);
  await page.evaluate(() => document.fonts.ready);
  if (path === "/proofs") {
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

    for (const table of document.querySelectorAll("table")) {
      if (table.offsetWidth > table.parentElement!.clientWidth + 1) found.push(`table wider than its box: ${name(table)}`);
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
    topology = await startTopology({
      workers: [
        { appDir: "apps/web" },
        { appDir: "apps/gateway", secrets: { SESSION_SIGNING_KEY: "open-gbr-ui-session-signing-key-32b" } },
        { appDir: "apps/journey" },
        { appDir: "apps/darwin-ingest" },
        {
          appDir: "apps/tis",
          vars: { HERA_LOCAL_WORKERD: "1" },
          secrets: { TIS_ATTESTATION_KEY: "open-gbr-ui-tis-attestation-key-32b" },
        },
      ],
    });
    const context = await browser!.newContext();
    await buyTicket(await context.newPage(), `${SEARCH}&type=open_return`);
    wallet = await context.storageState();
    await context.close();
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const path of PATHS) {
    for (const locale of ["en-GB", "cy-GB"] as const) {
      // admits: integration: real CSS layout and colour decide overflow, corner radii, shared baselines and contrast, and Welsh labels run longer; happy-dom computes none of them.
      test(
        `${path} in ${locale} lays out cleanly at every viewport and skin`,
        async () => {
          const copy = DICTIONARIES[locale];
          const found: Record<number, Record<SkinName, string[]>> = {};
          await Promise.all(
            VIEWPORTS.map(async (viewport) => {
              const { page, context } = await openPage(path, viewport, locale);
              const banner = page.getByRole("complementary", { name: copy["demo.label"] });
              expect(await banner.innerText()).toBe(
                `${copy["demo.lead"]} ${copy["demo.message"]} ${copy["demo.why"]}`,
              );
              expect(await banner.getByRole("link").getAttribute("href")).toBe("/architecture");
              expect(await page.getByRole("heading", { level: 1 }).count()).toBe(1);
              const closed = main(page).locator('[class*="group/disclosure"][aria-expanded=false]');
              while ((await closed.count()) > 0) await closed.first().click({ timeout: 5_000 });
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
  }

  for (const path of PATHS.filter((each) => each !== "/no-such-page")) {
    // admits: integration: sticky position, a page shortened by a keyboard and touch emulation exist only in a browser.
    test(
      `${path} keeps its banner whole when a phone keyboard opens`,
      async () => {
        const context = await browser!.newContext({ ...PHONE, reducedMotion: "reduce", storageState: wallet });
        const page = await context.newPage();
        const noise = listen(page);
        await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        const heading = page.getByRole("heading", { level: 1 });
        const before = await heading.boundingBox();
        await page.setViewportSize(KEYBOARD_OPEN);
        expect(await heading.boundingBox()).toEqual(before);

        const banner = page.getByRole("complementary", { name: EN["demo.label"] });
        for (const top of [0, 30, 90, 400]) {
          await page.evaluate((y) => window.scrollTo(0, y), top);
          expect((await banner.boundingBox())?.y).toBe(0);
        }
        expect(await defects(page)).toEqual([]);
        expect(noise).toEqual([]);
        await context.close();
      },
      TIMEOUT_MS,
    );
  }

  for (const [path, labels] of [
    ["/", [EN["search.fromLabel"], EN["search.toLabel"]]],
    ["/live", [EN["live.station"], EN["live.callingAt"]]],
  ] as const) {
    // admits: integration: focus, the top layer and the boxes of a form under a full-screen picker exist only in a browser.
    test(
      `the station picker on ${path} opens in one tap, clears the keyboard and moves nothing`,
      async () => {
        const context = await browser!.newContext({ ...PHONE, reducedMotion: "reduce" });
        const page = await context.newPage();
        const noise = listen(page);
        await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        const boxes = () =>
          page.evaluate(() =>
            [...document.querySelectorAll("main :is(button, input, label, h1, h2)")]
              .filter((el) => !el.closest("[role=dialog]"))
              .map((el) => {
                const { x, y, width, height } = el.getBoundingClientRect();
                return [x, y + window.scrollY, width, height];
              }),
          );

        for (const label of labels) {
          const field = phoneField(page, label);
          const before = await boxes();
          await field.tap();
          const picker = page.getByRole("dialog", { name: label, exact: true });
          await picker.getByRole("heading", { name: label, exact: true }).waitFor();
          const search = picker.getByRole("combobox", { name: label, exact: true });
          expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
          expect(await search.getAttribute("autocomplete")).toBe("off");
          expect(await boxes()).toEqual(before);

          await page.setViewportSize(KEYBOARD_OPEN);
          await page.waitForFunction(() => document.querySelector("[role=dialog]")!.getBoundingClientRect().height <= window.innerHeight);
          const seen = await picker.evaluate((dialog) => {
            const list = dialog.querySelector("[role=listbox]")!.getBoundingClientRect();
            const { left, top, width, height } = dialog.getBoundingClientRect();
            return {
              frame: [left, top, width, height],
              overBanner: dialog.contains(document.elementFromPoint(20, 5)),
              names: [...dialog.querySelectorAll("[role=option]")]
                .filter((option) => {
                  const box = option.getBoundingClientRect();
                  return box.top >= list.top && box.bottom <= Math.min(list.bottom, window.innerHeight);
                })
                .map((option) => option.querySelector("span")!.textContent),
            };
          });
          expect(seen).toMatchObject({ frame: [0, 0, 375, 420], overBanner: true });
          expect(seen.names.length).toBeGreaterThanOrEqual(4);
          expect(seen.names[0]).toBe("London Paddington");
          expect(await defects(page)).toEqual([]);

          await page.setViewportSize(PHONE.viewport);
          await search.fill("zzz");
          await picker.getByRole("button", { name: EN["search.clearStation"], exact: true }).tap();
          expect(await search.inputValue()).toBe("");
          await picker.getByRole("button", { name: EN["search.closeStations"], exact: true }).tap();
          await picker.waitFor({ state: "hidden" });
          expect(await boxes()).toEqual(before);
        }
        expect(noise).toEqual([]);
        await context.close();
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: whether two controls overlap, and how far apart they stand, is decided by real CSS layout.
  test(
    "on a phone Swap touches neither station field and adds no row between them",
    async () => {
      const context = await browser!.newContext(PHONE);
      const page = await context.newPage();
      await page.goto(topology.url, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      const gaps = async () => {
        const from = (await phoneField(page, EN["search.fromLabel"]).boundingBox())!;
        const to = (await phoneField(page, EN["search.toLabel"]).boundingBox())!;
        const swap = (await page.getByRole("button", { name: EN["search.swap"] }).boundingBox())!;
        return { above: swap.y - (from.y + from.height), below: to.y - (swap.y + swap.height), between: to.y - (from.y + from.height) };
      };
      const closed = await gaps();
      expect(closed.above).toBeGreaterThan(0);
      expect(closed.below).toBeGreaterThan(0);
      expect(closed.between).toBeLessThan(48);
      // An error under the first field pushes Swap down with the second.
      await page.getByRole("button", { name: EN["search.submit"] }).tap();
      const refused = await gaps();
      expect(refused.above).toBeGreaterThan(0);
      expect(refused.below).toBeCloseTo(closed.below, 0);
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: search, planner, fares, Mandate, ticketing ledger, wallet storage, file rendering and Delay Repay only join up in a browser over all five Workers.
  test(
    "a passenger searches, buys, downloads and claims without a page load or a console error",
    async () => {
      const context = await browser!.newContext({ ...PHONE, acceptDownloads: true });
      const page = await context.newPage();
      const noise = listen(page);
      let documents = 0;
      page.on("request", (request) => {
        if (request.resourceType() === "document") documents += 1;
      });

      await page.goto(topology.url, { waitUntil: "networkidle" });
      expect(await main(page).getByRole("heading", { level: 2 }).allInnerTexts()).toEqual([EN["home.popular"]]);
      const from = phoneField(page, EN["search.fromLabel"]);
      const to = phoneField(page, EN["search.toLabel"]);
      const pick = async (field: typeof from, query: string) => {
        await field.tap();
        const typed = page.locator("input:focus");
        await typed.fill(query);
        await typed.press("Enter");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
      };
      await pick(from, "PNZ");
      await pick(to, "padd");
      await page.getByRole("button", { name: EN["search.swap"] }).click();
      expect([await from.locator("span").first().innerText(), await to.locator("span").first().innerText()]).toEqual(["London Paddington (PAD)", "Penzance (PNZ)"]);
      await page.getByLabel(EN["search.outDate"]).fill(TRAVEL_DATE);
      await page.getByLabel(EN["search.outTime"]).fill("10:00");
      await page.getByRole("button", { name: EN["search.submit"] }).click();

      // Choosing a fare puts it in the address, so the same address shows the same choice.
      await main(page).getByRole("button", { name: /^Anytime, First Class/ }).first().click();
      await page.waitForURL(/fare=FOS/);
      await main(page).getByRole("link", { name: EN["results.continue"] }).click();
      const total = await page.getByTestId("total").innerText();
      await page.getByLabel(EN["checkout.name"]).fill("Ada Byron");
      await page.getByRole("checkbox", { name: EN["seat.window"] }).click();
      await page.getByRole("button", { name: EN["checkout.test"] }).click();

      const ticket = page.getByRole("article", { name: "London Paddington to Penzance" });
      await ticket.waitFor();
      const facts = await ticket.innerText();
      for (const fact of [total, "Ada Byron", EN["seat.window"], EN["fare.first"], "Ticket Number ZZ", "PAD \u2013 PNZ", "VALID UNTIL"]) expect(facts).toContain(fact);

      const download = async (name: string) => {
        const [file] = await Promise.all([
          page.waitForEvent("download"),
          ticket.getByRole("button", { name }).click(),
        ]);
        return Bun.file(await file.path()).text();
      };
      expect(await download(EN["wallet.pdf"])).toStartWith("%PDF-1.4");
      expect(await download(EN["wallet.pkpass"])).toStartWith("PK");

      await ticket.getByRole("button", { name: EN["claim.heading"] }).click();
      await ticket.getByRole("button", { name: /^Claim £/ }).first().click();
      await ticket.getByText(/^Paid £/).waitFor();
      await ticket.getByRole("button", { name: /^Claim £/ }).first().click();
      await ticket.getByText(/^Already paid/).waitFor();

      expect({ documents, noise }).toEqual({ documents: 1, noise: [] });
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: boundary-io: the service worker, its caches and a cold load without a network exist only in a browser.
  test(
    "the wallet opens in full with no signal",
    async () => {
      const context = await browser!.newContext();
      const page = await context.newPage();
      await buyTicket(page, `${SEARCH}&type=single`);
      const stored = () =>
        page.evaluate(async () => {
          const cache = await caches.open("open-gbr-wallet-v1");
          return navigator.serviceWorker.controller !== null && (await cache.match("/tickets")) !== undefined;
        });
      while (!(await stored())) await Bun.sleep(50);
      await context.setOffline(true);
      await page.reload();
      const barcode = main(page).getByRole("article").getByRole("img");
      await barcode.waitFor();
      expect(await barcode.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await page.getByRole("status").filter({ hasText: EN["nav.offlineBadge"] }).first().waitFor();
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: boundary-io: the browser's own WebAuthn output, not a fake of it, has to verify at the gateway.
  test(
    "one passkey approval issues both halves of a return",
    async () => {
      const context = await browser!.newContext();
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      // A passkey needs a host name, and an IP address is not one.
      const { port } = new URL(topology.url);
      await page.goto(
        `http://localhost:${port}/checkout?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`,
      );
      await main(page).getByRole("button", { name: EN["checkout.passkey"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(1).waitFor();
      expect(await main(page).getByRole("article").getByRole("heading", { level: 2 }).allInnerTexts()).toEqual([
        "Penzance to London Paddington",
        "London Paddington to Penzance",
      ]);
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: the headline counts and the list below them come from one verdict, and must still agree after each mutation.
  test(
    "the architecture status counts every finding it lists",
    async () => {
      const { page, context } = await openPage("/architecture", VIEWPORTS[2]);
      const status = page.getByTestId("pragma-status");
      const listed = (kind: string) => page.locator("#pragma-graph li").filter({ hasText: new RegExp(`^${kind} \\[`) }).count();
      for (const mutation of ["pragma.mutClean", "pragma.mutBffTis", "pragma.mutCustody"] as const) {
        await page.getByRole("radio", { name: EN[mutation] }).click();
        const errors = await listed(EN["pragma.error"]);
        const advisories = await listed(EN["pragma.advisory"]);
        expect(await status.innerText()).toStartWith(`Errors: ${errors}. Advisories: ${advisories}.`);
        expect({ mutation, broken: errors > 0 }).toEqual({ mutation, broken: mutation !== "pragma.mutClean" });
        expect(advisories).toBeGreaterThan(0);
      }
      await context.close();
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
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.id === "main-content");
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: keyboard events and active-descendant focus run through real components in the browser, and a refused form must say why.
  test(
    "the search form and the tabs work from the keyboard",
    async () => {
      const { page, context } = await openPage("/", VIEWPORTS[2]);
      const from = page.getByRole("combobox", { name: EN["search.fromLabel"], exact: true });
      await page.getByRole("button", { name: EN["search.submit"] }).press("Enter");
      expect(await page.getByText(EN["search.stationNeeded"]).count()).toBe(2);
      expect(await defectsBySkin(page)).toEqual(CLEAN);

      await from.click();
      await from.press("ArrowDown");
      expect(await page.getByRole("option").count()).toBeGreaterThan(1);
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await from.fill("thurso");
      await from.press("Enter");
      expect(await from.inputValue()).toBe("Thurso (THS)");
      await from.fill("zzz");
      await page.getByText(EN["search.noStation"]).waitFor();
      await from.press("Escape");
      await from.blur();
      expect(await from.inputValue()).toBe("Thurso (THS)");

      await page.goto(`${topology.url}/proofs`, { waitUntil: "networkidle" });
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
          const button = document.querySelector("main button[type=submit]")!;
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
