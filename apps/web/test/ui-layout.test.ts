/**
 * Layout, accessibility and keyboard checks in real Chrome against the built web Worker.
 *
 * Uses the existing `cf build` output when there is one, so rebuild before running it locally:
 *   bun run build:cf && bun test test/ui-layout.test.ts
 * Needs an installed Google Chrome. Without one the suite is skipped locally and fails in CI.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { formatLocaleShortDate } from "../src/lib/dates.ts";
import { FILM_OFFERED_KEY, FILM_SRC } from "../src/lib/film.ts";
import { SKIN_LABELS, SKIN_NAMES, type SkinName } from "../src/lib/sibylline-skin-names.ts";
import { NAV_ROUTES } from "../src/lib/nav.ts";
import { createWebFetchHandler } from "../src/server/gateway.ts";
import { addDevice, ALL_CLEAN, CLEAN, defects, defectsBySkin, defectsByWidth, dismissBackfill, launchBrowser, leave, listen, settled, startWebTopology, watched } from "./browser.ts";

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
/** A weekday peak train in the seed timetable, with a Railcard that First Class walk-up fares refuse. */
const PEAK_WITH_RAILCARD = "/results?from=PAD&to=CDF&date=2027-01-12&time=08:00&adults=1&children=0&railcard=TSU&type=single";
const PATHS = [
  ...NAV_ROUTES.map((route) => route.href),
  "/docs/quickstart",
  "/docs/guides/split-ticket-pricing",
  "/docs/developers/reference/oauth-scopes",
  "/live?station=PAD",
  "/live?view=map",
  "/live?view=signals",
  "/live?view=signals&area=R1",
  `/results?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`,
  PEAK_WITH_RAILCARD,
  `/checkout?${SEARCH}&type=single`,
  "/support",
  "/no-such-page",
];
const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;

const browser = await launchBrowser();

let topology: TopologyHandle;
/** A device whose wallet holds a ticket the ticketing system really issued. */
let wallet: Awaited<ReturnType<BrowserContext["storageState"]>>;

/** On a phone a closed station field is a button, named by its label and what it holds. */
const phoneField = (page: Page, label: string) => main(page).getByRole("button", { name: new RegExp(`^${RegExp.escape(label)}`) });

const main = (page: Page) => page.getByRole("main");

/** Buys a ticket from the results of a search, confirming the demonstrator modal and ending on the wallet page. */
async function buyTicket(page: Page, search: string, button: string = EN["checkout.test"]): Promise<void> {
  await page.goto(`${topology.url}/results?${search}`);
  await main(page).getByRole("link", { name: EN["results.continue"] }).click();
  await main(page).getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog", { name: EN["demo.modalTitle"] });
  await dialog.waitFor({ state: "visible" });
  await dialog.getByRole("button", { name: EN["demo.confirm"] }).click();
  await page.waitForURL("**/tickets");
  await main(page).getByRole("article").first().waitFor();
}

async function openPage(
  path: string,
  viewport: { readonly width: number; readonly height: number },
  locale: "en-GB" | "cy-GB" = "en-GB",
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser!.newContext({ viewport, reducedMotion: "reduce", storageState: wallet });
  await dismissBackfill(context);
  await context.addInitScript((saved) => {
    localStorage.setItem("open-gbr:locale:v1", saved);
  }, locale);
  const page = await watched(context);
  const response = await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
  expect(response?.status()).toBe(path === "/no-such-page" ? 404 : 200);
  await page.evaluate(() => document.fonts.ready);
  if (path === "/proofs") {
    await page.getByText("ALLOWED — Mandate covers this purchase").waitFor();
  }
  if (path === "/live?view=map") await page.locator("[data-map-report]").waitFor();
  if (path === "/live?view=signals") await main(page).locator("li a").first().waitFor();
  if (path.includes("&area=")) await main(page).locator("[data-berth]").first().waitFor();
  return { page, context };
}

describe.skipIf(browser === null)("web UI in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
    const context = await browser!.newContext();
    await dismissBackfill(context);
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
          const found: Record<number, Record<SkinName, string[]>> = {};
          await Promise.all(
            VIEWPORTS.map(async (viewport) => {
              const { page, context } = await openPage(path, viewport, locale);
              const masthead = page.locator(".site-masthead");
              expect(await page.getByRole("heading", { level: 1 }).count()).toBe(1);
              const closed = main(page).locator('[class*="group/disclosure"][aria-expanded=false]');
              while ((await closed.count()) > 0) await closed.first().click({ timeout: 5_000 });
              await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              expect((await masthead.boundingBox())?.y).toBe(0);
              found[viewport.width] = await defectsBySkin(page);
              await leave(context);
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
      `${path} unpins its masthead cleanly when a phone keyboard opens`,
      async () => {
        const context = await browser!.newContext({ ...PHONE, reducedMotion: "reduce", storageState: wallet });
        await dismissBackfill(context);
        const page = await watched(context);
        const noise = listen(page);
        await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        const heading = page.getByRole("heading", { level: 1 });
        const before = await heading.boundingBox();
        await page.setViewportSize(KEYBOARD_OPEN);
        expect(await heading.boundingBox()).toEqual(before);

        const masthead = page.locator(".site-masthead");
        expect(await masthead.evaluate((el) => getComputedStyle(el).position)).toBe("static");
        expect(await defects(page)).toEqual([]);
        expect(noise).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  for (const [path, labels] of [
    ["/", [EN["search.fromLabel"], EN["search.toLabel"]]],
    ["/live?view=board", [EN["live.station"], EN["live.callingAt"]]],
  ] as const) {
    // admits: integration: focus, the top layer and the boxes of a form under a full-screen picker exist only in a browser.
    test(
      `the station picker on ${path} opens in one tap, clears the keyboard and moves nothing`,
      async () => {
        const context = await browser!.newContext({ ...PHONE, reducedMotion: "reduce" });
        await dismissBackfill(context);
        const page = await watched(context);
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
          // Only a journey search can take a whole city.
          expect(seen.names[0]).toBe(path === "/" ? "London" : "London Paddington");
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
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: the board's words, order, controls and refunds as assistive technology reads them come from the Worker, the fare maths and the page together.
  test(
    "the departure board and its calculator keep saying exactly what they said",
    async () => {
      // The seed timetable answers the same on any day, and through the same code a live board takes.
      const seed = createWebFetchHandler(() => new Response(null, { status: 404 }));
      const read = async (path: string, locale: "en-GB" | "cy-GB", choose: Partial<Record<"fare" | "ticket" | "scheme", string>> = {}) => {
        const context = await browser!.newContext({ viewport: VIEWPORTS[2], reducedMotion: "reduce" });
        await dismissBackfill(context);
        await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
        const page = await watched(context);
        await page.route("**/api/stations/**", async (route) => {
          const reply = await seed.fetch(new Request(route.request().url()), {}, { waitUntil() {} });
          await route.fulfill({ status: reply.status, contentType: "application/json", body: await reply.text() });
        });
        await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
        const copy = DICTIONARIES[locale];
        const board = page.getByRole("region", { name: copy["live.departures"] });
        const settle = async (change: () => Promise<unknown>) => {
          await Promise.all([page.waitForResponse("**/delay-repay?**"), change()]);
          await board.getByRole("row").nth(1).waitFor();
        };
        if (choose.fare) await settle(() => page.getByLabel(copy["live.fare"]).fill(choose.fare!));
        for (const name of [choose.ticket, choose.scheme]) {
          if (name) await settle(() => page.getByRole("radio", { name, exact: true }).click());
        }
        const spoken = await main(page).locator("div:has(> section)").last().ariaSnapshot();
        await leave(context);
        return spoken;
      };

      expect(await read("/live?station=PAD", "en-GB")).toMatchSnapshot("Paddington, £50.00 single, from 15 min");
      expect(
        await read("/live?station=PAD&to=CDF", "en-GB", { fare: "149.51", scheme: EN["live.from30"] }),
      ).toMatchSnapshot("Paddington to Cardiff, £149.51 single, from 30 min");
      const cy = DICTIONARIES["cy-GB"];
      expect(
        await read("/live?station=PAD", "cy-GB", { fare: "33.33", ticket: cy["live.halfReturn"], scheme: cy["live.from30"] }),
      ).toMatchSnapshot("Paddington in Welsh, £33.33 half return, from 30 min");
    },
    TIMEOUT_MS,
  );

  // admits: integration: whether two controls overlap, and how far apart they stand, is decided by real CSS layout.
  test(
    "on a phone Swap touches neither station field and adds no row between them",
    async () => {
      const context = await browser!.newContext(PHONE);
      await dismissBackfill(context);
      const page = await watched(context);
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
      await leave(context);
    },
    TIMEOUT_MS,
  );

  for (const locale of ["en-GB", "cy-GB"] as const) {
    // admits: integration: the fare a passenger sees and the name a screen reader says are built from the planner, the Railcard rules and the page together.
    test(
      `a Railcard's saving, its refusals and a missing Advance quota are each said plainly in ${locale}`,
      async () => {
        const copy = DICTIONARIES[locale];
        const { page, context } = await openPage(PEAK_WITH_RAILCARD, VIEWPORTS[2], locale);
        const first = main(page).getByRole("listitem").filter({ has: page.getByRole("table") });
        const button = (name: string) => first.getByRole("button", { name });
        const without = (amount: string) => copy["results.withoutRailcard"].replace("{amount}", amount);

        const split = button(without("£129.10"));
        expect(await split.locator("del").innerText()).toBe("£129.10");
        expect(await split.innerText()).toContain("£85.90");
        const anytime = button(without("£149.50"));
        expect(await anytime.locator("del").innerText()).toBe("£149.50");
        expect(await anytime.innerText()).toContain("£99.55");
        const firstClass = button(copy["results.noRailcardDiscount"]);
        expect(await firstClass.innerText()).toContain("£209.30");
        expect(await firstClass.locator("del").count()).toBe(0);

        const row = (band: "fare.advance" | "fare.offPeak") =>
          first.getByRole("row").filter({ has: page.getByRole("rowheader", { name: copy[band], exact: true }) }).getByRole("cell");
        expect(await row("fare.advance").allInnerTexts()).toEqual([copy["results.needsQuota"], copy["results.needsQuota"]]);
        expect(await row("fare.offPeak").allInnerTexts()).toEqual([copy["results.notSold"], copy["results.notSold"]]);

        const summary = page.getByRole("complementary", { name: copy["summary.heading"] });
        expect(await summary.innerText()).toContain(copy["railcard.TSU"]);
        expect(await summary.innerText()).not.toContain("TSU");
        // Verify the cheapest split card sits above the fare table with a visible button label.
        const splitCard = first.getByTestId("split-fare-card");
        expect(await splitCard.getAttribute("data-best-deal")).toBe("true");
        expect(await splitCard.getByRole("button").innerText()).toContain(copy["results.splitButton"]);
        await row("fare.advance").first().getByRole("link").click();
        await page.waitForURL("**/architecture#six-walls");
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: a split fare dearer than an Advance fare must sit below the matrix in neutral styling with a visible button label, and Welsh summary prices must stay right-aligned with the total.
  test(
    "dearer split fares are not promoted as the best deal and Welsh journey summary prices stay aligned",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const offPeak = `/results?from=PAD&to=PNZ&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0&type=single`;
      const { page, context } = await openPage(offPeak, VIEWPORTS[2], "cy-GB");
      const first = main(page).getByRole("listitem").filter({ has: page.getByRole("table") }).first();
      const splitCard = first.getByTestId("split-fare-card");
      await splitCard.waitFor();
      expect(await splitCard.getAttribute("data-best-deal")).toBe("false");
      expect(await splitCard.getByRole("button").innerText()).toContain(cy["results.splitButton"]);
      const order = await first.evaluate((item) => {
        const card = item.querySelector("[data-testid=split-fare-card]")!;
        const table = item.querySelector("table")!;
        return {
          afterTable: Boolean(table.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING),
          text: card.textContent ?? "",
        };
      });
      expect(order.afterTable).toBe(true);
      expect(order.text).toContain(cy["results.splitVsWalkUp"].split("{amount}")[0]!);
      expect(order.text).toContain(cy["results.splitCheaperAbove"].split("{amount}")[0]!);

      // In Welsh checkout, the fare price must stay right-aligned with the Total underneath.
      await main(page).getByRole("link", { name: cy["results.continue"] }).click();
      await page.getByTestId("total").waitFor();
      const aligned = await page.evaluate(() => {
        const total = document.querySelector("[data-testid=total]")!.getBoundingClientRect();
        const prices = [...document.querySelectorAll("aside p > span:last-child")].filter((el) =>
          (el.textContent ?? "").trim().startsWith("£"),
        );
        return prices.length > 0 && prices.every((el) => Math.abs(el.getBoundingClientRect().right - total.right) <= 1);
      });
      expect(aligned).toBe(true);
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: ticket details links must use the site accent token (not browser blue) and keep contrast across every skin.
  test(
    "ticket details links use the site link colour rather than default blue",
    async () => {
      const { page, context } = await openPage("/tickets", VIEWPORTS[2]);
      const links = main(page).locator('a[href^="https://"]');
      expect(await links.count()).toBeGreaterThan(0);
      const colors = await links.evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
      for (const color of colors) expect(color).not.toBe("rgb(0, 0, 255)");
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: search, planner, fares, Mandate, ticketing ledger, wallet storage, file rendering and Delay Repay only join up in a browser over all the Workers.
  test(
    "a passenger searches, buys, downloads and claims without a page load or a console error",
    async () => {
      const context = await browser!.newContext({ ...PHONE, acceptDownloads: true });
      await dismissBackfill(context);
      const page = await watched(context);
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
      const demoModal = page.getByRole("dialog", { name: EN["demo.modalTitle"] });
      await demoModal.waitFor({ state: "visible" });
      expect(await demoModal.getByRole("link", { name: EN["demo.why"] }).getAttribute("href")).toBe("/architecture");
      await demoModal.getByRole("button", { name: EN["demo.confirm"] }).click();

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
      // This gateway holds no Google issuer, so the pass is a file and the page says nothing was added.
      const { transitObject } = JSON.parse(await download(EN["wallet.google"]));
      expect(transitObject.barcode).toMatchObject({ type: "AZTEC", alternateText: expect.stringMatching(/^ZZ/) });
      expect(transitObject.ticketLegs[0]).toMatchObject({ originStationCode: "PAD", departureDateTime: expect.stringContaining(TRAVEL_DATE) });
      expect(await ticket.getByRole("status").innerText()).toBe(EN["wallet.googleUnconfigured"]);

      await ticket.getByRole("button", { name: EN["claim.heading"] }).click();
      const claimBtn = ticket.getByRole("button", { name: /^Claim £/ }).first();
      const claimLabel = await claimBtn.innerText();
      const claimReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/delay-repay");
      await claimBtn.click();
      const claimPayload = (await claimReq).postDataJSON();
      await ticket.getByText(/^Paid £.+\. This ticket has now paid back £/).waitFor();
      expect(await ticket.getByRole("button", { name: claimLabel, exact: true }).count()).toBe(0);
      const claimedRow = ticket.locator('[data-claimed="true"]');
      expect(await claimedRow.count()).toBe(1);
      await claimedRow.getByText(/^Paid £[\d.]+$/).waitFor();
      const replay = await page.request.post(`${new URL(page.url()).origin}/api/tickets/delay-repay`, {
        headers: { origin: new URL(page.url()).origin },
        data: claimPayload,
      });
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toMatchObject({ data: { duplicate: true } });

      expect({ documents, noise }).toEqual({ documents: 1, noise: [] });
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: boundary-io: the service worker, its caches and a cold load without a network exist only in a browser.
  test(
    "the wallet opens in full with no signal",
    async () => {
      const context = await browser!.newContext();
      await dismissBackfill(context);
      const page = await watched(context);
      await buyTicket(page, `${SEARCH}&type=single`);
      const stored = () =>
        page.evaluate(async () => {
          const cache = await caches.open("open-gbr-wallet-v1");
          return navigator.serviceWorker.controller !== null && (await cache.match("/tickets")) !== undefined;
        });
      while (!(await stored())) await Bun.sleep(50);
      await context.setOffline(true);
      await page.reload();
      const barcodes = main(page).getByRole("article").getByRole("img");
      await barcodes.nth(2).waitFor();
      expect(await barcodes.count()).toBe(3);
      expect(await barcodes.first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await page.getByRole("status").filter({ hasText: EN["nav.offlineBadge"] }).first().waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: boundary-io: the browser's own WebAuthn output, not a fake of it, has to verify at the gateway.
  test(
    "one passkey approval issues both halves of a return",
    async () => {
      const context = await browser!.newContext();
      await dismissBackfill(context);
      const page = await watched(context);
      await addDevice(context, page);
      // A passkey needs a host name, and an IP address is not one.
      const { port } = new URL(topology.url);
      await page.goto(
        `http://localhost:${port}/checkout?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`,
      );
      await main(page).getByRole("button", { name: EN["checkout.passkey"] }).click();
      const demoModal = page.getByRole("dialog", { name: EN["demo.modalTitle"] });
      await demoModal.waitFor({ state: "visible" });
      await demoModal.getByRole("button", { name: EN["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(5).waitFor();
      expect(await main(page).getByRole("article").getByRole("heading", { level: 2 }).allInnerTexts()).toEqual([
        "London Paddington to Penzance",
        "London Paddington to Penzance",
        "London Paddington to Penzance",
        "Penzance to London Paddington",
        "Penzance to London Paddington",
        "Penzance to London Paddington",
      ]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: real browser checkout, multi-passenger wallet rendering, OUT/RET coupon downloads, and single-payout Delay Repay across all Workers.
  test(
    "2 adults and 1 child on an open return produce 3 tickets (1 CHILD) with swapped OUT/RET coupons and single-payout Delay Repay",
    async () => {
      const context = await browser!.newContext({ acceptDownloads: true });
      await dismissBackfill(context);
      const page = await watched(context);
      const noise = listen(page);
      await buyTicket(page, `${SEARCH}&type=open_return`);
      const articles = main(page).getByRole("article");
      await articles.nth(2).waitFor();
      expect(await articles.count()).toBe(3);

      const cardTexts = await articles.allInnerTexts();
      const childCards = cardTexts.filter((text) => text.includes("CHILD") && !text.includes("Adults: 0"));
      const adultCards = cardTexts.filter((text) => text.includes("ADULT") && !text.includes("CHILD"));
      expect(childCards).toHaveLength(1);
      expect(adultCards).toHaveLength(2);
      for (const text of cardTexts) {
        expect(text).toContain("OUT: PAD \u2013 PNZ");
        expect(text).toContain("RET: PNZ \u2013 PAD");
      }

      const first = articles.first();
      const outCoupon = first.locator('[data-coupon="outward"]');
      const retCoupon = first.locator('[data-coupon="return"]');
      await outCoupon.getByRole("img").waitFor();
      await retCoupon.getByRole("img").waitFor();
      const [outFile] = await Promise.all([
        page.waitForEvent("download"),
        outCoupon.getByRole("button", { name: EN["wallet.pkpass"] }).click(),
      ]);
      const [retFile] = await Promise.all([
        page.waitForEvent("download"),
        retCoupon.getByRole("button", { name: EN["wallet.pkpass"] }).click(),
      ]);
      expect(outFile.suggestedFilename()).toEndWith("-out.pkpass");
      expect(retFile.suggestedFilename()).toEndWith("-ret.pkpass");
      expect(await Bun.file(await outFile.path()).text()).toStartWith("PK");
      expect(await Bun.file(await retFile.path()).text()).toStartWith("PK");

      await first.getByRole("button", { name: EN["claim.heading"] }).click();
      const claimBtn = first.getByRole("button", { name: /^Claim £/ }).first();
      const claimLabel = await claimBtn.innerText();
      const claimReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/delay-repay");
      await claimBtn.click();
      const claimPayload = (await claimReq).postDataJSON();
      await first.getByText(/^Paid £.+\. This ticket has now paid back £/).first().waitFor();
      expect(await first.getByRole("button", { name: claimLabel, exact: true }).count()).toBe(0);
      const claimedRow = first.locator('[data-claimed="true"]');
      expect(await claimedRow.count()).toBe(1);
      await claimedRow.getByText(/^Paid £[\d.]+$/).waitFor();
      const replay = await page.request.post(`${new URL(page.url()).origin}/api/tickets/delay-repay`, {
        headers: { origin: new URL(page.url()).origin },
        data: claimPayload,
      });
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toMatchObject({ data: { duplicate: true } });

      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: real CSS layout, sticky masthead clearance, SVG marker resolution, dark-panel wrapping, tap scroll-into-view, and receipt toggle sync exist only in Chrome against the built Workers.
  test(
    "the architecture graph shows every service and keeps details and receipt labels in sync on phone and desktop",
    async () => {
      for (const spec of [
        { name: "phone", mode: "mobile", options: { ...PHONE, reducedMotion: "reduce" as const } },
        { name: "desktop", mode: "desktop", options: { viewport: VIEWPORTS[2], reducedMotion: "reduce" as const } },
      ]) {
        const context = await browser!.newContext({ ...spec.options, storageState: wallet });
        await dismissBackfill(context);
        const page = await watched(context);
        const noise = listen(page);
        const response = await page.goto(`${topology.url}/architecture`, { waitUntil: "networkidle" });
        expect(response?.status(), spec.name).toBe(200);
        await page.evaluate(() => document.fonts.ready);

        // Every service box fits inside the visible SVG with zero horizontal scrolling, plain door/client labels, and valid markers.
        const initial = await page.evaluate((mode) => {
          const svg = document.querySelector(`svg[data-pragma-svg="${mode}"]`) as SVGSVGElement | null;
          if (!svg) return null;
          const svgRect = svg.getBoundingClientRect();
          const holder = svg.parentElement!;
          const nodes = [...svg.querySelectorAll("[data-service-node]")];
          const allInside = nodes.every((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.left >= svgRect.left - 1 &&
              box.right <= svgRect.right + 1 &&
              box.top >= svgRect.top - 1 &&
              box.bottom <= svgRect.bottom + 1
            );
          });
          const hasShorthand = nodes.some((node) => /\b\d+d\s*\/\s*\d+c\b/.test(node.textContent ?? ""));
          const markers = new Set([...svg.querySelectorAll("defs marker")].map((m) => m.id));
          const edges = [...svg.querySelectorAll("path[data-edge]")];
          const allMarkersValid = edges.every((path) => {
            const ref = path.getAttribute("marker-end") ?? "";
            const match = /^url\(#(.+)\)$/.exec(ref);
            return match !== null && markers.has(match[1]!);
          });
          const pre = document.querySelector('[data-testid="pragma-inspect"] pre')!;
          return {
            nodesCount: nodes.length,
            allInside,
            hasShorthand,
            horizontalScroll: holder.scrollWidth > holder.clientWidth + 1,
            edgesCount: edges.length,
            allMarkersValid,
            preHorizontalOverflow: pre.scrollWidth > pre.clientWidth + 1,
          };
        }, spec.mode);

        expect(initial, spec.name).toEqual({
          nodesCount: 10,
          allInside: true,
          hasShorthand: false,
          horizontalScroll: false,
          edgesCount: 14,
          allMarkersValid: true,
          preHorizontalOverflow: false,
        });

        // Tapping/clicking both upper and lower services brings the updated detail panel cleanly into view with wrapped lines.
        for (const serviceId of ["open-gbr-tis", "open-gbr-campaign"] as const) {
          const target = page.locator(`svg[data-pragma-svg="${spec.mode}"] [data-service-node="${serviceId}"]`);
          await target.click();
          await settled(page);
          expect(await target.getAttribute("aria-pressed"), `${spec.name} ${serviceId}`).toBe("true");
          const inspect = await page.evaluate((id) => {
            const mastheadBottom = document.querySelector(".site-masthead")?.getBoundingClientRect().bottom ?? 0;
            const panel = document.querySelector('[data-testid="pragma-inspect"]')!;
            const rect = panel.getBoundingClientRect();
            const pre = panel.querySelector("pre")!;
            return {
              hasService: (pre.textContent ?? "").includes(`service ${id}`),
              inView: rect.top >= mastheadBottom && rect.bottom <= window.innerHeight + 1,
              preHorizontalOverflow: pre.scrollWidth > pre.clientWidth + 1,
            };
          }, serviceId);
          expect(inspect, `${spec.name} ${serviceId}`).toEqual({
            hasService: true,
            inView: true,
            preHorizontalOverflow: false,
          });
        }

        // Injecting a boundary violation renders the dashed red bypass edge visibly inside the same SVG.
        await page.getByRole("radio", { name: EN["pragma.mutBffTis"] }).click();
        await settled(page);
        const violated = page.locator(`svg[data-pragma-svg="${spec.mode}"] path[data-edge="open-gbr-web->open-gbr-tis"][data-violated="true"]`);
        expect(await violated.count(), `${spec.name} bypass edge`).toBe(1);

        // Cost receipt breakdown toggle keeps its label synced with its open/closed state.
        const receipt = page.getByRole("region", { name: EN["receipt.eyebrow"] });
        const hideButton = receipt.getByRole("button", { name: EN["receipt.hide"], exact: true });
        expect(await hideButton.getAttribute("aria-expanded"), `${spec.name} receipt initial`).toBe("true");
        await hideButton.click();
        await settled(page);
        const showButton = receipt.getByRole("button", { name: EN["receipt.show"], exact: true });
        expect(await showButton.getAttribute("aria-expanded"), `${spec.name} receipt collapsed`).toBe("false");
        await showButton.click();
        await settled(page);
        expect(await hideButton.getAttribute("aria-expanded"), `${spec.name} receipt reopened`).toBe("true");

        expect(noise, spec.name).toEqual([]);
        await leave(context);
      }
    },
    TIMEOUT_MS * 2,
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
      await leave(context);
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
      await page.getByRole("heading", { level: 1, name: EN["aztec.heading"] }).waitFor();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.id === "main-content");
      await leave(context);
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
      const fromList = await page.evaluate((labelText) => {
        const label = [...document.querySelectorAll("label")].find((el) => el.textContent?.trim() === labelText)!;
        const popup = document.querySelector("[data-slot=combobox-content][data-open]")!;
        const lb = label.getBoundingClientRect();
        const pb = popup.getBoundingClientRect();
        return {
          side: popup.getAttribute("data-side"),
          coversLabel: pb.top < lb.bottom && pb.bottom > lb.top,
        };
      }, EN["search.fromLabel"]);
      expect(fromList).toEqual({ side: "bottom", coversLabel: false });
      await from.fill("thurso");
      await from.press("Enter");
      expect(await from.inputValue()).toBe("Thurso (THS)");
      await from.fill("zzz");
      await page.getByText(EN["search.noStation"]).waitFor();
      await from.press("Escape");
      await from.blur();
      expect(await from.inputValue()).toBe("Thurso (THS)");

      await page.goto(`${topology.url}/live`, { waitUntil: "networkidle" });
      await page.getByRole("tab", { name: EN["live.viewMap"] }).press("ArrowRight");
      const second = page.getByRole("tab", { name: EN["live.viewSignals"] });
      expect(await second.getAttribute("aria-selected")).toBe("true");
      expect(await second.evaluate((el) => el === document.activeElement)).toBe(true);
      await leave(context);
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
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: hydration, localStorage and contrast across skins exist only in a browser.
  test(
    "the film is offered once to a new visitor, fetches nothing until it is played, and stays dismissed",
    async () => {
      const context = await browser!.newContext({ viewport: VIEWPORTS[2], reducedMotion: "reduce" });
      const page = await watched(context);
      const noise = listen(page);
      const fetched: string[] = [];
      await page.route(FILM_SRC, (route) => {
        fetched.push(route.request().url());
        return route.fulfill({ contentType: "video/mp4", body: "" });
      });
      await page.goto(topology.url, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);

      const dialog = page.getByRole("dialog", { name: EN["film.title"] });
      await dialog.getByRole("button", { name: EN["film.play"], exact: true }).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      expect(fetched).toEqual([]);

      // Asked for again at once, while the first dialog is still fading.
      await dialog.getByRole("button", { name: EN["film.dismiss"], exact: true }).click();
      const asked = page.waitForRequest(FILM_SRC);
      await page.getByRole("button", { name: EN["film.watch"], exact: true }).click();
      await asked;
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await page.evaluate((key) => localStorage.getItem(key), FILM_OFFERED_KEY)).toBe("1");

      await page.goto(`${topology.url}/live`, { waitUntil: "networkidle" });
      expect(await dialog.count()).toBe(0);

      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the page's own security policy decides whether the browser may ask for the film at all.
  test.each(["en-GB", "cy-GB"] as const)(
    "the header's film button fits every width and plays the film (%s)",
    async (locale) => {
      const words = DICTIONARIES[locale];
      const { page, context } = await openPage("/", VIEWPORTS[0], locale);
      await page.route(FILM_SRC, (route) => route.fulfill({ contentType: "video/mp4", body: "" }));
      const open = page.getByRole("button", { name: words["film.watch"], exact: true });
      const wrong: string[] = [];
      for (const width of [375, 640, 767, 768, 1024, 1279, 1280]) {
        await page.setViewportSize({ width, height: 840 });
        await open.waitFor();
        wrong.push(...(await defects(page)).map((defect) => `${width}: ${defect}`));
      }
      expect(wrong).toEqual([]);
      const asked = page.waitForRequest(FILM_SRC);
      await open.click();
      await asked;

      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: words["film.title"] }).waitFor({ state: "hidden" });
      expect(await open.evaluate((button) => button === document.activeElement)).toBe(true);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: switching cost-of-ownership postures updates the live receipt figures and every un-tabbed receipt section renders cleanly across all skins in a real browser.
  test(
    "the cost-of-ownership posture toggle and all receipt sections pass layout and contrast checks",
    async () => {
      const { page, context } = await openPage("/cost-of-ownership", VIEWPORTS[2]);
      for (const headingKey of ["tco.tabScale", "tco.tabUptime", "tco.tabBloat"] as const) {
        expect(await page.getByRole("heading", { level: 2, name: EN[headingKey], exact: true }).count()).toBe(1);
      }
      const postureGroup = page.getByRole("radiogroup", { name: EN["tco.postureLabel"] });
      await postureGroup.getByRole("radio", { name: "Multi-Cloud Prod", exact: true }).click();
      await page.getByText("£315k \u2013 £520k / yr").first().waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: proves /proofs lets a real visitor mutate a Spend Mandate across every corridor (+1p and Swap route -> live HTTP 403 not_covered, valid -> HTTP 200) and double-dip Delay Repay across all skins with zero layout or contrast defects.
  test(
    "the interactive proofs sandboxes let users break a Spend Mandate and Delay Repay ledger cleanly",
    async () => {
      const { page, context } = await openPage("/proofs", VIEWPORTS[2]);
      await page.getByText("ALLOWED — Mandate covers this purchase").waitFor();

      const sendLive = async () => {
        const [response] = await Promise.all([
          page.waitForResponse((res) => res.url().endsWith("/api/tickets/issue") && res.request().method() === "POST"),
          page.getByRole("button", { name: "Send live POST /api/tickets/issue" }).click(),
        ]);
        const body = (await response.json()) as { readonly code?: string; readonly reason?: string };
        return { status: response.status(), code: body.code, reason: body.reason };
      };

      const corridors = [
        "PAD → CDF (Cardiff)",
        "PAD → EDB (Edinburgh)",
        "KGX → EDB (Edinburgh)",
        "EUS → MAN (Manchester)",
      ] as const;

      for (const label of corridors) {
        if (label !== corridors[0]) {
          await page.getByRole("combobox", { name: "Signed route" }).click();
          await page.getByRole("option", { name: label }).click();
        }
        await page.getByText("ALLOWED — Mandate covers this purchase").waitFor();
        expect(await sendLive(), `${label} valid`).toMatchObject({ status: 200 });
        await page.getByText("HTTP 200", { exact: true }).waitFor();

        await page.getByRole("button", { name: /Over cap by \+1p/ }).click();
        await page.getByText(/BLOCKED \(not_covered\)/).waitFor();
        expect(await sendLive(), `${label} +1p`).toEqual({ status: 403, code: "forbidden", reason: "not_covered" });
        await page.getByText("HTTP 403", { exact: true }).waitFor();

        await page.getByRole("button", { name: "Swap route" }).click();
        await page.getByText(/BLOCKED \(not_covered\)/).waitFor();
        expect(await sendLive(), `${label} swap`).toEqual({ status: 403, code: "forbidden", reason: "not_covered" });
        await page.getByText("HTTP 403", { exact: true }).waitFor();

        // Verify Swap route -> +1p snaps the fare back to the signed route (no 404 no_such_fare), then reset for the next corridor.
        await page.getByRole("button", { name: /Over cap by \+1p/ }).click();
        await page.getByText(/BLOCKED \(not_covered\)/).waitFor();
        expect(await sendLive(), `${label} swap then +1p`).toEqual({ status: 403, code: "forbidden", reason: "not_covered" });
        await page.getByText("HTTP 403", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Reset to valid" }).click();
      }

      await page.getByRole("button", { name: "Escalate to 60m" }).click();
      await page.getByText(/Total paid: £40\.00 \/ £40\.00 max cap/).waitFor();

      const guardrails = page.getByRole("radiogroup", { name: "Delay Repay ledger guardrails" });
      await guardrails.getByRole("radio", { name: "Remove Guard (Broken)", exact: true }).click();
      await page.getByText(/Function Under Test \(settleDelayRepay\.ts\)/).waitFor();
      await page.getByRole("button", { name: "Run Test & View Results" }).click();
      await page.getByText(/INVARIANT BROKEN: Paid £60\.00 on a £40\.00 ticket/).waitFor();

      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await leave(context);
    },
    TIMEOUT_MS * 2,
  );

  // admits: integration: proves every docs page with a Mermaid fence renders a token-themed SVG diagram (never raw Mermaid source) across all skins on phone and desktop.
  test(
    "every docs page with a Mermaid diagram renders an SVG cleanly on phone and desktop across all skins",
    async () => {
      const diagramRoutes = [
        "/docs/ticketing",
        "/docs/guides/split-ticket-pricing",
        "/docs/guides/passenger-accounts",
        "/docs/agents",
        "/docs/developers",
        "/docs/guides/stream-live-trains",
        "/docs/live-rail",
        "/docs/platform/architecture",
        "/docs/guides/build-browser-app",
      ] as const;

      for (const mode of [
        { name: "desktop", options: { viewport: VIEWPORTS[2], reducedMotion: "reduce" as const } },
        { name: "phone", options: { ...PHONE, reducedMotion: "reduce" as const } },
      ]) {
        const context = await browser!.newContext(mode.options);
        await dismissBackfill(context);
        const page = await watched(context);
        const noise = listen(page);

        for (const route of diagramRoutes) {
          const response = await page.goto(`${topology.url}${route}`, { waitUntil: "networkidle" });
          expect(response?.status(), `${mode.name} ${route}`).toBe(200);
          await page.evaluate(() => document.fonts.ready);

          const svg = main(page).locator("svg[data-mermaid-diagram] >> visible=true").first();
          await svg.waitFor({ state: "visible" });
          const box = await svg.boundingBox();
          expect(box?.width ?? 0, `${mode.name} ${route} svg width`).toBeGreaterThan(200);
          expect(box?.height ?? 0, `${mode.name} ${route} svg height`).toBeGreaterThan(80);
          if (mode.name === "phone") {
            expect(box?.width ?? 999, `${mode.name} ${route} fits phone viewport`).toBeLessThanOrEqual(343);
          }

          const rawMermaidBlocks = await main(page)
            .locator("pre")
            .evaluateAll((els) => els.filter((el) => /^\s*(flowchart|graph|sequenceDiagram)\b/.test(el.textContent ?? "")).length);
          expect(rawMermaidBlocks, `${mode.name} ${route} raw mermaid`).toBe(0);

          expect(await defectsBySkin(page), `${mode.name} ${route}`).toEqual(CLEAN);
        }

        expect(noise).toEqual([]);
        await leave(context);
      }
    },
    TIMEOUT_MS * 2,
  );

  // admits: integration: pins Welsh date formatting without cy-GB ICU data, ACHREDIAD footer spelling, localized footer links/specs, 375px equal-width modal buttons, and Frame-1 reduced-motion SVG stroke parity across all three skins.
  test(
    "Welsh dates, footer copy, modal buttons, and reduced-motion hover icons hold across all three skins",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const expectedShortDate = formatLocaleShortDate(`${TRAVEL_DATE}T00:00:00Z`, "cy-GB", "UTC");

      // 1. Welsh checkout date, footer spelling & translations, and 375px stacked modal buttons.
      const { page: phonePage, context: phoneCtx } = await openPage(`/checkout?${SEARCH}&type=single`, VIEWPORTS[0], "cy-GB");
      expect(await phonePage.getByRole("complementary", { name: cy["summary.heading"] }).innerText()).toContain(expectedShortDate);

      const footerText = await phonePage.getByRole("contentinfo").innerText();
      expect(footerText).toContain("ACHREDIAD");
      expect(footerText).not.toContain("ACHREDAD");
      expect(footerText).toContain(cy["footer.linkHera"]);
      expect(footerText).toContain(cy["footer.specFares"]);
      expect(footerText).toContain(cy["footer.specNrcot"]);

      await phonePage.getByRole("button", { name: cy["checkout.test"] }).click();
      const dialog = phonePage.getByRole("dialog", { name: cy["demo.modalTitle"] });
      await dialog.waitFor();
      const actionRects = await dialog.locator("div:last-of-type button").evaluateAll((els) =>
        els.map((b) => b.getBoundingClientRect().toJSON()),
      );
      expect(actionRects).toHaveLength(2);
      expect(Math.abs(actionRects[0]!.width - actionRects[1]!.width)).toBeLessThanOrEqual(1);
      expect(actionRects[1]!.bottom).toBeLessThanOrEqual(actionRects[0]!.top);
      await leave(phoneCtx);

      // 2. Desktop Welsh dialog sits side-by-side; reduced-motion button icons match parent text on Frame 1 across all skins.
      const { page, context } = await openPage(`/checkout?${SEARCH}&type=single`, VIEWPORTS[2], "cy-GB");
      const assertHoverLockstep = async (button: ReturnType<Page["getByRole"]>, skin: SkinName) => {
        await page.mouse.move(0, 0);
        await button.scrollIntoViewIfNeeded();
        await page.waitForTimeout(40);
        const box = (await button.boundingBox())!;
        const before = await button.evaluate((el) => getComputedStyle(el).color);
        await button.evaluate((el) => {
          const svg = el.querySelector("svg")!;
          const path = svg.querySelector("path")!;
          const log: Array<{ bg: string; btn: string; svg: string; path: string }> = [];
          (window as unknown as { hoverLog: typeof log }).hoverLog = log;
          let frames = 0;
          const tick = () => {
            log.push({
              bg: getComputedStyle(el).backgroundColor,
              btn: getComputedStyle(el).color,
              svg: getComputedStyle(svg).stroke,
              path: getComputedStyle(path).stroke,
            });
            if (++frames < 4) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(100);
        const log = await page.evaluate(() => (window as unknown as { hoverLog: Array<{ bg: string; btn: string; svg: string; path: string }> }).hoverLog);
        for (const frame of log) {
          expect(frame.svg, `${skin} svg stroke`).toBe(frame.btn);
          expect(frame.path, `${skin} path stroke`).toBe(frame.btn);
        }
        expect(log.at(-1)?.btn, `${skin} hover changed colour`).not.toBe(before);
      };

      const passkeyBtn = main(page).getByRole("button", { name: cy["checkout.passkey"] });
      for (const skin of SKIN_NAMES) {
        await page.evaluate((s) => document.documentElement.setAttribute("data-skin", s), skin);
        await assertHoverLockstep(passkeyBtn, skin);
      }

      await page.evaluate((s) => document.documentElement.setAttribute("data-skin", s), "sibylline");
      await main(page).getByRole("button", { name: cy["checkout.test"] }).click();
      const deskDialog = page.getByRole("dialog", { name: cy["demo.modalTitle"] });
      await deskDialog.waitFor();
      const deskRects = await deskDialog.locator("div:last-of-type button").evaluateAll((els) =>
        els.map((b) => b.getBoundingClientRect().toJSON()),
      );
      expect(deskRects).toHaveLength(2);
      expect(Math.abs(deskRects[0]!.top - deskRects[1]!.top)).toBeLessThanOrEqual(1);
      await deskDialog.getByRole("button", { name: cy["demo.cancel"] }).last().click();

      await page.goto(`${topology.url}/tickets`, { waitUntil: "networkidle" });
      const clearBtn = main(page).getByRole("button", { name: cy["wallet.clear"] });
      await clearBtn.waitFor();
      for (const skin of SKIN_NAMES) {
        await page.evaluate((s) => document.documentElement.setAttribute("data-skin", s), skin);
        await assertHoverLockstep(clearBtn, skin);
      }
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: real font metrics and CSS flexbox decide whether desktop nav links wrap or overflow across en-GB/cy-GB and all three skins at 1024x768 and 1280x840; happy-dom computes none of them.
  test.each([
    ["en-GB", { width: 1024, height: 768 }],
    ["cy-GB", { width: 1024, height: 768 }],
    ["en-GB", VIEWPORTS[2]],
    ["cy-GB", VIEWPORTS[2]],
  ] as const)(
    "desktop top navigation stays on one row without overflow (%s at %o)",
    async (locale, viewport) => {
      const words = DICTIONARIES[locale];
      const { page, context } = await openPage("/", viewport, locale);
      for (const skin of SKIN_NAMES) {
        await page.evaluate((id) => {
          document.documentElement.dataset.skin = id;
        }, skin);
        await settled(page);

        const navReport = await page.evaluate(() => {
          const header = document.querySelector<HTMLElement>(".site-masthead header")!;
          const nav = header.querySelector<HTMLElement>("nav")!;
          const links = [...nav.querySelectorAll<HTMLAnchorElement>("a")].map((link) => {
            const rect = link.getBoundingClientRect();
            const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
            let lines = 0;
            let node: Node | null;
            while ((node = walker.nextNode())) {
              if (!node.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              lines += range.getClientRects().length;
            }
            return {
              text: link.textContent?.trim() ?? "",
              lines,
              centerY: rect.top + rect.height / 2,
              right: rect.right,
              left: rect.left,
            };
          });
          return {
            links,
            navOverflow: nav.scrollWidth - nav.clientWidth,
            headerOverflow: header.scrollWidth - header.clientWidth,
            docOverflow: document.documentElement.scrollWidth - window.innerWidth,
            headerRight: header.getBoundingClientRect().right,
          };
        });

        expect(navReport.links).toHaveLength(NAV_ROUTES.length);
        expect(
          navReport.links.filter((link) => link.lines !== 1),
          `${locale} ${skin} wrapped nav links`,
        ).toEqual([]);
        const centers = navReport.links.map((link) => link.centerY);
        expect(Math.max(...centers) - Math.min(...centers), `${locale} ${skin} uneven vertical alignment`).toBeLessThanOrEqual(1);
        expect(navReport.navOverflow, `${locale} ${skin} nav overflow`).toBeLessThanOrEqual(1);
        expect(navReport.headerOverflow, `${locale} ${skin} header overflow`).toBeLessThanOrEqual(1);
        expect(navReport.docOverflow, `${locale} ${skin} document overflow`).toBeLessThanOrEqual(0);
        expect(Math.max(...navReport.links.map((link) => link.right)), `${locale} ${skin} link clipped`).toBeLessThanOrEqual(
          navReport.headerRight,
        );
        expect(await page.getByRole("link", { name: words["nav.brand"], exact: true }).count(), `${locale} ${skin} visible brand link`).toBe(1);
        expect(await defects(page), `${locale} ${skin} layout/a11y defects`).toEqual([]);
      }
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: SSR hydrates in en-GB before localStorage switches to cy-GB, so desktop combobox query sync and reduced-motion button paint races during modal mount only manifest in a real browser.
  test(
    "Welsh search fields show Welsh names at desktop and phone widths, and clicking Get test ticket leaves Approve with a passkey unchanged",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const welshResults = `/results?from=PAD&to=BGN&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0&type=single`;

      // 1. Desktop /results hydrated from saved cy-GB shows Welsh names in From and To inputs (and after live toggle).
      const { page: deskPage, context: deskCtx } = await openPage(welshResults, VIEWPORTS[2], "cy-GB");
      expect(await deskPage.getByRole("heading", { level: 1 }).innerText()).toBe("Llundain Paddington i Pen-y-bont");
      await deskPage.getByText(cy["results.edit"]).click();
      expect(await deskPage.getByRole("combobox", { name: cy["search.fromLabel"], exact: true }).inputValue()).toBe("Llundain Paddington (PAD)");
      expect(await deskPage.getByRole("combobox", { name: cy["search.toLabel"], exact: true }).inputValue()).toBe("Pen-y-bont (BGN)");
      await deskPage.getByRole("radio", { name: "EN", exact: true }).click();
      expect(await deskPage.getByRole("combobox", { name: EN["search.fromLabel"], exact: true }).inputValue()).toBe("London Paddington (PAD)");
      expect(await deskPage.getByRole("combobox", { name: EN["search.toLabel"], exact: true }).inputValue()).toBe("Bridgend (BGN)");
      await deskPage.getByRole("radio", { name: "CY", exact: true }).click();
      expect(await deskPage.getByRole("combobox", { name: cy["search.fromLabel"], exact: true }).inputValue()).toBe("Llundain Paddington (PAD)");
      expect(await deskPage.getByRole("combobox", { name: cy["search.toLabel"], exact: true }).inputValue()).toBe("Pen-y-bont (BGN)");
      await leave(deskCtx);

      // 2. Phone /results shows Welsh names in the station picker buttons.
      const phoneCtx = await browser!.newContext({ ...PHONE, reducedMotion: "reduce" });
      await dismissBackfill(phoneCtx);
      await phoneCtx.addInitScript(() => localStorage.setItem("open-gbr:locale:v1", "cy-GB"));
      const phonePage = await watched(phoneCtx);
      await phonePage.goto(`${topology.url}${welshResults}`, { waitUntil: "networkidle" });
      await phonePage.getByText(cy["results.edit"]).click();
      expect(await phoneField(phonePage, cy["search.fromLabel"]).locator("span").first().innerText()).toBe("Llundain Paddington (PAD)");
      expect(await phoneField(phonePage, cy["search.toLabel"]).locator("span").first().innerText()).toBe("Pen-y-bont (BGN)");
      await leave(phoneCtx);

      // 3. Clicking Continue then Get test ticket under reduced motion must not leave Approve with a passkey solid black or hide its icon.
      const { page: buyPage, context: buyCtx } = await openPage(
        `/results?from=PAD&to=CDF&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0&type=single`,
        VIEWPORTS[2],
        "en-GB",
      );
      await main(buyPage).getByRole("link", { name: EN["results.continue"] }).click();
      const testBtn = main(buyPage).getByRole("button", { name: EN["checkout.test"] });
      const passkeyBtn = main(buyPage).getByRole("button", { name: EN["checkout.passkey"] });
      await testBtn.waitFor();
      await testBtn.click();
      await buyPage.getByRole("dialog", { name: EN["demo.modalTitle"] }).waitFor({ state: "visible" });
      const state = await passkeyBtn.evaluate((el) => {
        const cs = getComputedStyle(el);
        const svg = el.querySelector("svg")!;
        const scs = getComputedStyle(svg);
        return { bg: cs.backgroundColor, color: cs.color, svgStroke: scs.stroke, svgDisplay: scs.display };
      });
      expect(state).toEqual({ bg: "rgba(0, 0, 0, 0)", color: "rgb(10, 10, 10)", svgStroke: "rgb(10, 10, 10)", svgDisplay: "block" });
      await leave(buyCtx);
    },
    TIMEOUT_MS,
  );

  // admits: integration: CSS Grid track sizing and webfont metrics decide whether summary <dt> labels wrap beside multi-passenger Railcard values and whether <dd> overflows; static checks and happy-dom compute no layout geometry.
  test(
    "Journey summary labels stay on one line with multi-passenger Railcard values in English and Welsh",
    async () => {
      const summaryPaths = [
        `/results?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`,
        `/checkout?${SEARCH}&type=single`,
      ];
      for (const locale of ["en-GB", "cy-GB"] as const) {
        const expectedFee = DICTIONARIES[locale]["search.bookingFee"];
        for (const path of summaryPaths) {
          for (const viewport of VIEWPORTS) {
            const { page, context } = await openPage(path, viewport, locale);
            const dl = page.locator("aside dl").first();
            await dl.waitFor();
            for (const skin of SKIN_NAMES) {
              await page.evaluate((id) => {
                document.documentElement.dataset.skin = id;
              }, skin);
              await settled(page);
              const report = await dl.evaluate((el) => {
                const cells = [...el.querySelectorAll("dt, dd")].map((node) => {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const lines = new Set(
                    [...range.getClientRects()]
                      .filter((rect) => rect.width > 0 && rect.height > 0)
                      .map((rect) => Math.round(rect.top / 4)),
                  ).size;
                  return {
                    tag: node.tagName.toLowerCase(),
                    text: node.textContent?.trim() ?? "",
                    lines,
                    right: node.getBoundingClientRect().right,
                  };
                });
                return {
                  overflow: el.scrollWidth > el.clientWidth + 1,
                  dlRight: el.getBoundingClientRect().right,
                  dts: cells.filter((cell) => cell.tag === "dt"),
                  dds: cells.filter((cell) => cell.tag === "dd"),
                };
              });
              const where = `${locale} ${skin} ${viewport.width}px ${path.split("?")[0]}`;
              expect(report.overflow, `${where} summary dl overflow`).toBe(false);
              expect(
                report.dts.find((dt) => dt.text === expectedFee)?.lines,
                `${where} "${expectedFee}" line count`,
              ).toBe(1);
              expect(
                report.dts.every((dt) => dt.lines === 1),
                `${where} labels: ${JSON.stringify(report.dts)}`,
              ).toBe(true);
              expect(
                report.dds.slice(1).every((dd) => dd.lines === 1),
                `${where} currency values: ${JSON.stringify(report.dds.slice(1))}`,
              ).toBe(true);
              expect(
                report.dds[0]!.right,
                `${where} party value clips right edge`,
              ).toBeLessThanOrEqual(report.dlRight + 1);
            }
            await leave(context);
          }
        }
      }
    },
    TIMEOUT_MS,
  );

  // admits: integration: real webfont metrics, CSS grid track sizing, and disclaimer box alignment across skins and breakpoints exist only in Chrome; happy-dom computes no layout geometry.
  test(
    "footer columns and monospace specs stay inside the container right edge in English and Welsh",
    async () => {
      for (const locale of ["en-GB", "cy-GB"] as const) {
        for (const viewport of VIEWPORTS) {
          const { page, context } = await openPage("/", viewport, locale);
          for (const skin of SKIN_NAMES) {
            await page.evaluate((id) => {
              document.documentElement.dataset.skin = id;
            }, skin);
            await settled(page);

            const report = await page.evaluate(() => {
              const footer = document.querySelector<HTMLElement>("footer")!;
              const container = footer.firstElementChild as HTMLElement;
              const outerGrid = container.firstElementChild as HTMLElement;
              const disclaimer = outerGrid.children[0]!.querySelector<HTMLElement>("p:last-of-type")!;
              const columnsGrid = outerGrid.children[1] as HTMLElement;
              const containerRect = container.getBoundingClientRect();
              const contentRight = containerRect.right - parseFloat(getComputedStyle(container).paddingRight);
              const disclaimerRight = disclaimer.getBoundingClientRect().right;
              const disclaimerPaddingRight = parseFloat(getComputedStyle(disclaimer).paddingRight);
              const disclaimerTextRight = disclaimerRight - disclaimerPaddingRight;
              const columns = [...columnsGrid.children].map((col, index) => {
                const colRect = col.getBoundingClientRect();
                const items = [...col.querySelectorAll<HTMLElement>("h2, a, li")].map((el) => {
                  const range = document.createRange();
                  range.selectNodeContents(el);
                  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
                  const maxRight = rects.length > 0 ? Math.max(...rects.map((r) => r.right)) : el.getBoundingClientRect().right;
                  return {
                    tag: el.tagName.toLowerCase(),
                    text: el.textContent?.trim() ?? "",
                    maxRight,
                  };
                });
                return {
                  index,
                  right: colRect.right,
                  scrollOverflow: col.scrollWidth > col.clientWidth + 1,
                  items,
                };
              });
              return {
                docOverflow: document.documentElement.scrollWidth - window.innerWidth,
                footerOverflow: footer.scrollWidth - footer.clientWidth,
                columnsGridOverflow: columnsGrid.scrollWidth > columnsGrid.clientWidth + 1,
                contentRight,
                disclaimerTextRight,
                columns,
              };
            });

            const where = `${locale} ${skin} ${viewport.width}px`;
            expect(report.docOverflow, `${where} document overflow`).toBeLessThanOrEqual(0);
            expect(report.footerOverflow, `${where} footer overflow`).toBeLessThanOrEqual(1);
            expect(report.columnsGridOverflow, `${where} footer grid overflow`).toBe(false);
            for (const col of report.columns) {
              expect(col.scrollOverflow, `${where} col ${col.index} scroll overflow`).toBe(false);
              expect(col.right, `${where} col ${col.index} right edge`).toBeLessThanOrEqual(report.contentRight + 0.5);
              for (const item of col.items) {
                expect(item.maxRight, `${where} col ${col.index} "${item.text}" past col`).toBeLessThanOrEqual(col.right + 0.5);
                expect(item.maxRight, `${where} col ${col.index} "${item.text}" past container`).toBeLessThanOrEqual(report.contentRight + 0.5);
              }
            }
            if (viewport.width === 768) {
              const specs = report.columns[2]!.items.filter((item) => item.tag === "li");
              expect(specs.length).toBe(5);
              for (const item of specs) {
                expect(
                  item.maxRight,
                  `${where} spec "${item.text}" crowds disclaimer right edge`,
                ).toBeLessThanOrEqual(report.disclaimerTextRight);
              }
            }
          }
          await leave(context);
        }
      }
    },
    TIMEOUT_MS,
  );

  // admits: integration: CSS cascade order (max-lg:pb-0 over py-10), position:sticky viewport docking, and non-overlapping footer/summary geometry exist only in real Chrome against the built Workers.
  test(
    "docked mobile checkout bar sits flush against the footer with no overlap on /results",
    async () => {
      const routes = [
        ["single", `/results?${SEARCH}&type=single`],
        ["return", `/results?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`],
      ] as const;

      for (const [kind, path] of routes) {
        for (const locale of ["en-GB", "cy-GB"] as const) {
          for (const viewport of VIEWPORTS) {
            const { page, context } = await openPage(path, viewport, locale);
            for (const skin of SKIN_NAMES) {
              await page.evaluate((id) => {
                document.documentElement.dataset.skin = id;
              }, skin);
              await settled(page);

              const mid = await page.evaluate(() => {
                const pageEl = document.querySelector<HTMLElement>("main > div")!;
                const aside = document.querySelector<HTMLElement>("main aside")!;
                const grid = aside.parentElement!;
                const bar = document.querySelector<HTMLElement>("main .sticky.bottom-0");
                const gridRect = grid.getBoundingClientRect();
                const gridBottomDoc = gridRect.bottom + window.scrollY;
                const barHeight = bar ? bar.getBoundingClientRect().height : 0;
                const midScroll = Math.max(0, Math.round((gridBottomDoc - barHeight - window.innerHeight) / 2));
                window.scrollTo(0, midScroll);
                const footer = document.querySelector<HTMLElement>("footer")!;
                const bRect = bar?.getBoundingClientRect() ?? null;
                const fRect = footer.getBoundingClientRect();
                const barStyle = bar ? getComputedStyle(bar) : null;
                const visibleCheckoutLinks = [...document.querySelectorAll<HTMLElement>("main a[href^='/checkout']")].filter((el) => {
                  const r = el.getBoundingClientRect();
                  return getComputedStyle(el).display !== "none" && r.width > 0 && r.height > 0;
                }).length;
                return {
                  pageBottomPadding: getComputedStyle(pageEl).paddingBottom,
                  barDisplay: barStyle?.display ?? "none",
                  barBottom: bRect?.bottom ?? 0,
                  innerHeight: window.innerHeight,
                  footerTop: fRect.top,
                  visibleCheckoutLinks,
                  docOverflow: document.documentElement.scrollWidth - window.innerWidth,
                };
              });

              await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              const bottom = await page.evaluate(() => {
                const pageEl = document.querySelector<HTMLElement>("main > div")!;
                const aside = document.querySelector<HTMLElement>("main aside")!;
                const bar = document.querySelector<HTMLElement>("main .sticky.bottom-0");
                const footer = document.querySelector<HTMLElement>("footer")!;
                const aRect = aside.getBoundingClientRect();
                const bRect = bar?.getBoundingClientRect() ?? null;
                const fRect = footer.getBoundingClientRect();
                return {
                  pageBottomPadding: getComputedStyle(pageEl).paddingBottom,
                  barTop: bRect?.top ?? 0,
                  barBottom: bRect?.bottom ?? 0,
                  asideBottom: aRect.bottom,
                  footerTop: fRect.top,
                  gapBarToFooter: bRect ? fRect.top - bRect.bottom : null,
                  gapAsideToFooter: fRect.top - aRect.bottom,
                };
              });

              const where = `${kind} ${locale} ${skin} ${viewport.width}px`;
              expect(mid.visibleCheckoutLinks, `${where} visible checkout links`).toBe(1);
              expect(mid.docOverflow, `${where} horizontal overflow`).toBeLessThanOrEqual(0);

              if (viewport.width < 1024) {
                expect(mid.barDisplay, `${where} bar visible`).not.toBe("none");
                expect(Math.abs(mid.barBottom - mid.innerHeight), `${where} mid-scroll bar docked to viewport`).toBeLessThanOrEqual(1);
                expect(mid.footerTop, `${where} mid-scroll bar clear of footer`).toBeGreaterThanOrEqual(mid.barBottom - 1);
                expect(bottom.pageBottomPadding, `${where} page bottom padding`).toBe("0px");
                expect(Math.abs(bottom.gapBarToFooter ?? Infinity), `${where} bar flush against footer`).toBeLessThanOrEqual(1);
                expect(bottom.barTop, `${where} bar clear of summary card`).toBeGreaterThanOrEqual(bottom.asideBottom - 1);
              } else {
                expect(mid.barDisplay, `${where} bar hidden on desktop`).toBe("none");
                expect(bottom.pageBottomPadding, `${where} desktop page bottom padding`).toBe("40px");
                expect(bottom.gapAsideToFooter, `${where} desktop summary card bottom breathing room`).toBeGreaterThanOrEqual(39);
              }
            }
            await leave(context);
          }
        }
      }

      // Incomplete search shows no docked bar and keeps the standard Page bottom padding.
      const { page: emptyPage, context: emptyCtx } = await openPage("/results", VIEWPORTS[0], "en-GB");
      const emptyState = await emptyPage.evaluate(() => ({
        pageBottomPadding: getComputedStyle(document.querySelector<HTMLElement>("main > div")!).paddingBottom,
        hasStickyBar: document.querySelector("main .sticky.bottom-0") !== null,
      }));
      expect(emptyState).toEqual({ pageBottomPadding: "40px", hasStickyBar: false });
      await leave(emptyCtx);
    },
    TIMEOUT_MS * 2,
  );
});
