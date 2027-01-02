/** The live page in a real browser, against a live service whose clock and faults the test controls. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { CLEAN, defects, defectsBySkin, dismissBackfill, launchBrowser, leave, startWebTopology, watched } from "./browser.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { badge, connect, DESKTOP, EN, main, map, mapReport, openLivePage, panel, PHONE, T0 } from "./live-page.ts";
import { createLiveService, type LiveService } from "./live-service.ts";

const TIMEOUT_MS = 60_000;

const browser = await launchBrowser();
let topology: TopologyHandle;
const openLive = (path: string, service: LiveService, device?: Parameters<typeof openLivePage>[4], onStream?: (url: string) => void) =>
  openLivePage(browser!, topology.url, path, service, device, onStream);

/** A train that runs somewhere the area's own view does not reach, found as the test above finds it. */
const farTrain = async (service: LiveService, page: Page, asked: readonly string[]) => {
  await main(page).getByRole("region", { name: EN["trains.heading"] }).getByText(EN["trains.part"]).waitFor();
  const box = asked.findLast((url) => url.includes("/stream"))!;
  const [west, south, east, north] = new URL(box).searchParams.get("bbox")!.split(",").map(Number);
  const isInBox = ({ lat, lon }: { lat: number; lon: number }) => lon >= west! && lon <= east! && lat >= south! && lat <= north!;
  return service.snapshot().trains.find(({ segment }) => segment !== null && !isInBox(segment.from) && !isInBox(segment.to ?? segment.from) && segment.from.lat > 54)!;
};


describe.skipIf(browser === null)("the live page in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: the feed's own health, the page's clock and the words on screen have to agree through an outage and the recovery from it.
  test(
    "a frozen feed is called stale until two fresh heartbeats have come in",
    async () => {
      const service = createLiveService(T0, "live");
      const { context, page, noise, step } = await openLive(`/live?train=${service.snapshot().trains[0]!.rid}`, service);
      await badge(page).getByText(EN["feed.fresh"], { exact: true }).waitFor();
      await mapReport(page).waitFor();
      const warning = main(page).getByRole("status").filter({ hasText: EN["feed.stale"] });
      expect(await warning.count()).toBe(0);

      step(60_000, true);
      await badge(page).getByText("Refreshing · 1m", { exact: true }).waitFor();
      expect(await warning.innerText()).toContain("reported at 12:00");
      expect(await panel(page).getByText("reported at 12:00").count()).toBe(1);
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      // On a phone the header and the panel leave no room for the page's own warning, so the panel has to give it.
      await page.setViewportSize(PHONE.viewport);
      const isInSight = await panel(page).getByText("Refreshing · 1m", { exact: true }).evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      expect(isInSight).toBe(true);
      expect(await defects(page)).toEqual([]);

      // One heartbeat is not enough to be called live again.
      step(20_000);
      await Bun.sleep(300);
      expect(await badge(page).getAttribute("data-feed")).toBe("stale");
      expect(await badge(page).innerText()).toBe(EN["feed.refreshingNow"]);
      step(20_000);
      await badge(page).getByText(EN["feed.fresh"], { exact: true }).waitFor();
      expect(await warning.count()).toBe(0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: whichever side runs the replay, the word "Live" must never stand beside an invented train.
  test(
    "simulated trains are never called live, from the service or from the browser",
    async () => {
      const service = createLiveService(T0, "simulated");
      expect(service.snapshot().feed.health).toBe("fresh");
      const served = await openLive("/live?view=map", service);
      await badge(served.page).getByText(EN["feed.simulated"], { exact: true }).waitFor();

      const context = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(context);
      const page = await watched(context);
      await page.goto(`${topology.url}/live?view=map`);
      await badge(page).getByText(EN["feed.simulated"], { exact: true }).waitFor();
      for (const each of [served.page, page]) {
        await each.getByRole("region", { name: EN["trains.heading"] }).getByRole("listitem").first().waitFor();
        expect(await badge(each).getByText(EN["feed.fresh"], { exact: true }).count()).toBe(0);
        expect(await each.getByText(EN["feed.simulatedNote"]).count()).toBe(1);
      }

      // Not even when it has gone stale.
      served.step(60_000, true);
      await main(served.page).getByText(EN["feed.replayStopped"]).waitFor();
      expect(await served.page.getByText(EN["feed.stale"]).count()).toBe(0);
      await leave(served.context);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  for (const [name, device] of [["a desktop", { viewport: DESKTOP }], ["a phone", PHONE]] as const) {
    // admits: integration: the marker drawn on a canvas, the panel, the refund and the search link only join up in a browser.
    test(
      `on ${name}, a train pressed on the map opens with its exact refund and a way to change`,
      async () => {
        const service = createLiveService(T0, "live");
        // Between two stops, with two more to come, so there is somewhere to change.
        const train = service.snapshot().trains.find(({ origin, destination, segment }) => origin === "London Paddington" && destination === "Cardiff Central" && segment?.from.crs === "RDG")!;
        service.delay(train.id, 19);
        const { context, page, noise } = await openLive(`/live?train=${train.headcode}`, service, device);
        const heading = panel(page).getByRole("heading", { level: 2, name: `${train.headcode} to Cardiff Central` });
        await heading.waitFor();
        await mapReport(page).getByText("Nearest station").waitFor();
        // The map keeps the train in the middle of the part the panel and window leave clear.
        const [shown, cover] = [(await map(page).boundingBox())!, (await panel(page).boundingBox())!];
        const mastheadBottom = await page.evaluate(() => document.querySelector<HTMLElement>(".site-masthead")?.getBoundingClientRect().bottom ?? 0);
        const visibleTop = Math.max(shown.y, mastheadBottom);
        const visibleBottom = Math.min(shown.y + shown.height, ("isMobile" in device ? PHONE.viewport : DESKTOP).height);
        const middle =
          "isMobile" in device
            ? { x: shown.width / 2, y: (cover.y - shown.y) / 2 }
            : { x: (Math.min(cover.x, shown.x + shown.width) - shown.x) / 2, y: (visibleTop + visibleBottom) / 2 - shown.y };
        await panel(page).getByRole("button", { name: EN["train.close"] }).click();
        await panel(page).waitFor({ state: "hidden" });
        expect(new URL(page.url()).searchParams.has("train")).toBe(false);

        await ("isMobile" in device ? map(page).tap({ position: middle }) : map(page).click({ position: middle }));
        await heading.waitFor();
        expect(new URL(page.url()).search).toBe(`?view=map&train=${train.rid}`);
        expect(await panel(page).getByRole("button", { name: EN["train.follow"] }).getAttribute("aria-pressed")).toBe("false");

        await panel(page).getByLabel(EN["live.fare"]).fill("149.51");
        const refunds = panel(page).locator("[data-refunds]");
        await refunds.getByText("£37.38 due").waitFor();
        expect((await refunds.innerText()).split("\n").filter((line) => line.trim() !== "")).toEqual([
          EN["live.from15"],
          "£37.38 due",
          EN["live.from30"],
          "No claim. £74.76 from 30 min late.",
        ]);
        expect(await defects(page)).toEqual([]);

        const others = panel(page).getByRole("link", { name: "Other trains from Swindon" });
        const { searchParams } = new URL((await others.getAttribute("href"))!, topology.url);
        expect(Object.fromEntries(searchParams)).toMatchObject({ from: "SWI", to: "CDF", date: "2026-12-30", type: "single" });
        expect(noise).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: only a page that leaves the feed and comes back to it can lose what the feed knew.
  test(
    "an outage never brings in invented trains, on whichever tab it is seen",
    async () => {
      const service = createLiveService(T0, "live");
      const { context, page } = await openLive("/live?view=map", service);
      const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
      await badge(page).getByText(EN["feed.fresh"], { exact: true }).waitFor();
      await page.route("**/api/live/**", (route) => route.fulfill({ status: 503, json: { code: "live_ingest_disabled", detail: "Switched off" } }));

      await tab(EN["live.viewBoard"]);
      await main(page).getByRole("table").waitFor();
      await tab(EN["live.viewMap"]);
      await badge(page).getByText(EN["feed.fresh"], { exact: true }).waitFor();
      expect(await main(page).getByRole("region", { name: EN["trains.heading"] }).getByRole("listitem").count()).toBeGreaterThan(0);
      await tab(EN["live.viewSignals"]);
      await main(page).getByRole("link", { name: /^Reading/ }).click();
      await badge(page).getByText(EN["feed.unavailable"], { exact: true }).waitFor();
      expect(await main(page).getByText(EN["feed.connecting"]).count()).toBe(0);
      expect(await page.getByText(EN["feed.simulated"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the camera, the feed's clock and a train that changes signalling area only meet in a browser.
  test(
    "a shared link follows its train from one signalling area into the next, until the map is moved",
    async () => {
      const service = createLiveService(T0, "live");
      const later = createLiveService(T0, "live");
      later.advance(15 * 60_000);
      const areaThen = new Map(later.snapshot().trains.map(({ id, berths }) => [id, berths[0]?.area]));
      // `1E23` is also a number, so an address has to carry it through as text.
      const before = service.snapshot().trains.find(
        ({ id, headcode, berths }) => headcode.startsWith("1E") && areaThen.get(id) !== undefined && berths[0]?.area !== areaThen.get(id),
      )!;
      const { context, page, step } = await openLive(`/live?train=${before.headcode}`, service);
      const follow = panel(page).getByRole("button", { name: EN["train.following"] });
      await follow.waitFor();
      expect(await follow.getAttribute("aria-pressed")).toBe("true");
      const nearest = async () => /station: (.*)\./.exec(await mapReport(page).innerText())?.[1];
      await mapReport(page).getByText("Nearest station").waitFor();
      const start = await nearest();

      for (let minute = 0; minute < 15; minute++) step(60_000);
      const after = service.snapshot().trains.find(({ id }) => id === before.id)!;
      expect(after.berths[0]!.area).not.toBe(before.berths[0]!.area);
      while ((await nearest()) === start) await Bun.sleep(50);
      expect(await follow.getAttribute("aria-pressed")).toBe("true");

      const box = (await map(page).boundingBox())!;
      await page.mouse.move(box.x + 200, box.y + 300);
      await page.mouse.down();
      await page.mouse.move(box.x + 320, box.y + 200, { steps: 5 });
      await page.mouse.up();
      const unfollowed = panel(page).getByRole("button", { name: EN["train.follow"] });
      expect(await unfollowed.getAttribute("aria-pressed")).toBe("false");
      await unfollowed.click();
      expect(await follow.getAttribute("aria-pressed")).toBe("true");
      await map(page).focus();
      await page.keyboard.press("ArrowLeft");
      expect(await unfollowed.getAttribute("aria-pressed")).toBe("false");
      await panel(page).getByRole("button", { name: EN["train.signals"] }).click();
      await main(page).getByRole("heading", { level: 2, name: `Area ${after.berths[0]!.area}` }).waitFor();
      await main(page).getByRole("cell", { name: before.headcode, exact: true }).waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the map's own view decides what is asked for, and the list, the search and a chosen train all have to live with it.
  test(
    "a closer map asks for its own part of the country, and a search or a chosen train still reaches the rest",
    async () => {
      const service = createLiveService(T0, "live");
      const asked: string[] = [];
      const { context, page, noise } = await openLive("/live?view=map&area=D1", service, undefined, (url) => asked.push(url));
      const list = main(page).getByRole("region", { name: EN["trains.heading"] });
      await list.getByText(EN["trains.part"]).waitFor();
      const box = asked.findLast((url) => url.includes("/stream"))!;
      expect(box).toMatch(/\/stream\?bbox=[-\d.,]+&frames=gzip-compact$/);
      expect(await badge(page).innerText()).toBe(EN["feed.fresh"]);

      const [west, south, east, north] = new URL(box).searchParams.get("bbox")!.split(",").map(Number);
      const isInBox = ({ lat, lon }: { lat: number; lon: number }) => lon >= west! && lon <= east! && lat >= south! && lat <= north!;
      const far = service.snapshot().trains.find(({ segment }) => segment !== null && !isInBox(segment.from) && !isInBox(segment.to ?? segment.from) && segment.from.lat > 54)!;
      const row = list.getByRole("button", { name: new RegExp(`^${far.headcode}`) });
      expect(await row.count()).toBe(0);
      await list.getByLabel(EN["trains.search"]).fill(far.headcode);
      await row.click();
      await panel(page).getByRole("heading", { level: 2, name: `${far.headcode} to ${far.destination}` }).waitFor();
      expect(await list.getByText(EN["trains.part"]).count()).toBe(0);

      // With the search gone the map goes back to its own part, and the chosen train stays open from there.
      await list.getByLabel(EN["trains.search"]).fill("");
      await list.getByText(EN["trains.part"]).waitFor();
      expect(await panel(page).getByRole("heading", { level: 2, name: `${far.headcode} to ${far.destination}` }).count()).toBe(1);
      expect(await row.count()).toBe(1);
      await panel(page).getByRole("button", { name: EN["train.follow"] }).click();
      while (asked.findLast((url) => url.includes("/stream")) === box || !(await mapReport(page).innerText()).includes("Nearest station")) await Bun.sleep(50);
      expect(asked.findLast((url) => url.includes("/stream"))).toContain("bbox=");
      expect(await defects(page)).toEqual([]);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the search, the camera and the message only meet in a browser; an empty map must say where the trains went and be able to go there.
  test(
    "a search whose trains are off the map says so, and the button takes the map to them",
    async () => {
      const service = createLiveService(T0, "live");
      const asked: string[] = [];
      const { context, page, noise } = await openLive("/live?view=map&area=D1", service, undefined, (url) => asked.push(url));
      const far = await farTrain(service, page, asked);
      await mapReport(page).getByText("Nearest station").waitFor();
      await main(page).getByLabel(EN["trains.search"]).fill(far.headcode);
      const off = main(page).locator("[data-map-off]");
      await mapReport(page).getByText("Trains in view: 0").waitFor();
      await off.getByRole("button", { name: EN["map.showThem"] }).click();
      await mapReport(page).getByText(/Trains in view: [1-9]/).waitFor();
      expect(await off.count()).toBe(0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: choosing from the list while the train is elsewhere must say so on the map, and the button must reach it, which only the real canvas and camera show.
  test(
    "a train chosen from the list while it is off the map is explained, and the map can be taken to it",
    async () => {
      const service = createLiveService(T0, "live");
      const asked: string[] = [];
      const { context, page, noise } = await openLive("/live?view=map&area=D1", service, undefined, (url) => asked.push(url));
      const far = await farTrain(service, page, asked);
      const list = main(page).getByRole("region", { name: EN["trains.heading"] });
      await mapReport(page).getByText("Nearest station").waitFor();
      await list.getByLabel(EN["trains.search"]).fill(far.headcode);
      await list.getByRole("button", { name: new RegExp(`^${far.headcode}`) }).click();
      await panel(page).getByRole("heading", { level: 2, name: `${far.headcode} to ${far.destination}` }).waitFor();
      const off = main(page).locator("[data-map-off]");
      await off.getByText(EN["map.offChosen"].replace("{headcode}", far.headcode)).waitFor();
      await off.getByRole("button", { name: EN["map.showIt"] }).click();
      await mapReport(page).getByText(/Trains in view: [1-9]/).waitFor();
      expect(await off.count()).toBe(0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the legend's words, the mark beside them and the row's own delay text only agree when they are read from one page.
  test(
    "a train 3 minutes late has a mark whose legend entry says so",
    async () => {
      const service = createLiveService(T0, "live");
      const [train] = service.snapshot().trains;
      service.delay(train!.id, 3);
      const { context, page } = await openLive("/live?view=map", service);
      const row = main(page).getByRole("region", { name: EN["trains.heading"] }).getByRole("button", { name: new RegExp(`^${train!.headcode}`) });
      await row.waitFor();
      expect(await row.innerText()).toContain("3 min late");
      const band = await row.locator("svg[data-band]").getAttribute("data-band");
      const entry = main(page).getByRole("list", { name: EN["map.key"] }).locator("li").filter({ has: page.locator(`svg[data-band="${band}"]`) });
      expect(await entry.innerText()).toMatch(/up to 4 min late/i);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the list cap, the show-more button, the custom search clear button, and the total count only agree inside a live browser page.
  test(
    "the train list reveals rows past 60 and clears search with the design-system button",
    async () => {
      const service = createLiveService(T0, "live");
      const total = service.snapshot().trains.length;
      expect(total).toBeGreaterThan(60);
      const { context, page, noise } = await openLive("/live?view=map", service);
      await mapReport(page).getByText(`Trains in view: ${total}.`).waitFor();
      const list = main(page).getByRole("region", { name: EN["trains.heading"] });
      await list.getByText(EN["trains.shown"].replace("{shown}", "60").replace("{total}", String(total))).waitFor();
      expect(await list.getByRole("listitem").count()).toBe(60);
      const more = list.getByRole("button", { name: EN["trains.showMore"].replace("{count}", String(Math.min(60, total - 60))) });
      await more.click();
      await list.getByText(EN["trains.shown"].replace("{shown}", String(Math.min(120, total))).replace("{total}", String(total))).waitFor();
      expect(await list.getByRole("listitem").count()).toBe(Math.min(120, total));

      const search = list.getByLabel(EN["trains.search"]);
      const searchBoxEl = list.locator("[data-search-box]").first();
      const operatorSelect = list.getByRole("combobox", { name: EN["trains.operator"] });
      expect(await list.locator("[data-scroll-fade]").count()).toBe(1);
      await search.fill("1A");
      const clear = list.getByRole("button", { name: EN["search.clearStation"] });
      const [wrapperBox, inputBox, selectBox, clearBox] = [
        (await searchBoxEl.boundingBox())!,
        (await search.boundingBox())!,
        (await operatorSelect.boundingBox())!,
        (await clear.boundingBox())!,
      ];
      expect(Math.abs(wrapperBox.x + wrapperBox.width - (selectBox.x + selectBox.width))).toBeLessThanOrEqual(1);
      expect(clearBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width - 0.5);
      expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width + 0.5);
      expect(clearBox.width).toBeGreaterThanOrEqual(43);
      expect(clearBox.height).toBeGreaterThanOrEqual(42);
      await clear.click();
      expect(await search.inputValue()).toBe("");
      expect(await clear.count()).toBe(0);
      expect(await list.getByRole("listitem").count()).toBe(60);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: live feeds emit English station text, so Welsh localization must hold end-to-end on the rendered list and panel.
  test(
    "in Welsh, Cardiff Central appears as Caerdydd Canolog in the train list and panel",
    async () => {
      const service = createLiveService(T0, "live");
      const cy = DICTIONARIES["cy-GB"];
      const train = service.snapshot().trains.find(({ origin, destination }) => origin === "London Paddington" && destination === "Cardiff Central")!;
      const context = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript(() => {
        localStorage.setItem("open-gbr:locale:v1", "cy-GB");
      });
      const page = await watched(context);
      const noise: string[] = [];
      page.on("pageerror", (error) => noise.push(error.message));
      await connect(page, service);
      await page.goto(`${topology.url}/live?view=map&train=${train.rid}`);
      await page.evaluate(() => document.fonts.ready);
      await mapReport(page).waitFor();
      await panel(page).getByRole("heading", { level: 2, name: `${train.headcode} i Caerdydd Canolog` }).waitFor();
      const row = main(page).getByRole("region", { name: cy["trains.heading"] }).getByRole("button", { name: new RegExp(`^${train.headcode}`) });
      await row.waitFor();
      expect(await row.innerText()).toContain("Caerdydd Canolog");
      expect(await row.innerText()).not.toContain("Cardiff Central");
      expect(await panel(page).getByRole("button", { name: cy["train.following"] }).getAttribute("aria-pressed")).toBe("true");
      // The Welsh desktop nav links stay on one row and sit cleanly below the upper-row brand mark at 1280px.
      const navTops = await page.locator("header nav a").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height)));
      expect(Math.max(...navTops) - Math.min(...navTops)).toBeLessThanOrEqual(2);
      const [brandBox, firstNavBox] = [
        (await page.getByRole("link", { name: cy["nav.brand"], exact: true }).boundingBox())!,
        (await page.locator("header nav a").first().boundingBox())!,
      ];
      expect(firstNavBox.y).toBeGreaterThanOrEqual(brandBox.y + brandBox.height);
      const legendTops = await main(page).getByRole("list", { name: cy["map.key"] }).locator("li").evaluateAll((items) => items.map((li) => Math.round(li.getBoundingClientRect().top)));
      expect(Math.max(...legendTops) - Math.min(...legendTops)).toBeLessThanOrEqual(2);
      // Verify the live delay reason renders in Welsh when present.
      const reason = service.snapshot().trains.find(({ id }) => id === train.id)?.reason;
      if (reason !== null && reason !== undefined) {
        expect(await panel(page).innerText()).not.toContain(reason);
      }
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: viewport fit and focus-ring inset depend on real masthead height, drawer padding, and window dimensions.
  test(
    "on desktop, the map frame fits the viewport and the close button keeps clear room for its focus ring",
    async () => {
      const service = createLiveService(T0, "live");
      const train = service.snapshot().trains.find(({ origin, destination, segment }) => origin === "London Paddington" && destination === "Cardiff Central" && segment?.from.crs === "RDG")!;
      const { context, page, noise } = await openLive(`/live?view=map&train=${train.rid}`, service);
      await mapReport(page).getByText("Nearest station").waitFor();
      const frame = (await page.locator("[data-live-frame]").boundingBox())!;
      expect(frame.height).toBeLessThanOrEqual(DESKTOP.height - 140);
      const close = panel(page).getByRole("button", { name: EN["train.close"] });
      await close.focus();
      const closeBox = (await close.boundingBox())!;
      expect(DESKTOP.width - (closeBox.x + closeBox.width)).toBeGreaterThanOrEqual(12);
      const offset = await close.evaluate((el) => getComputedStyle(el).outlineOffset);
      expect(Number.parseFloat(offset)).toBeLessThan(0);
      await page.locator("footer").scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const p = document.querySelector<HTMLElement>("[data-train-panel]");
        const f = document.querySelector<HTMLElement>("footer");
        return p !== null && f !== null && p.getBoundingClientRect().bottom <= f.getBoundingClientRect().top + 1;
      }, undefined, { timeout: 5_000 });
      const drawerBox = (await panel(page).boundingBox())!;
      const footerBox = (await page.locator("footer").boundingBox())!;
      expect(drawerBox.y + drawerBox.height).toBeLessThanOrEqual(footerBox.y + 1);
      expect(await panel(page).locator("[data-scroll-fade]").count()).toBe(1);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the phone sheet must collapse to a compact bar without dismissing the train, reopen at the same framing without internal scroll, and switch to an adjacent train without losing it behind the sheet.
  test(
    "on a phone, the train panel collapses and expands without dismissing the train",
    async () => {
      const service = createLiveService(T0, "live");
      const [first, second] = service.snapshot().trains;
      const { context, page, noise } = await openLive(`/live?view=map&train=${first!.rid}`, service, PHONE);
      const heading = panel(page).getByRole("heading", { level: 2 });
      await heading.waitFor();
      await mapReport(page).waitFor();
      const measurePanel = () =>
        page.evaluate(() => {
          const p = document.querySelector<HTMLElement>("[data-train-panel]")!;
          const h = p.querySelector("h2")!;
          return {
            top: Math.round(p.getBoundingClientRect().top),
            height: Math.round(p.getBoundingClientRect().height),
            scrollTop: p.scrollTop,
            titleTop: Math.round(h.getBoundingClientRect().top),
          };
        });
      const initial = await measurePanel();
      expect(initial.height).toBeGreaterThan(250);
      expect(initial.scrollTop).toBe(0);

      await panel(page).getByRole("button", { name: EN["train.collapse"] }).tap();
      await page.locator("[data-train-panel][data-collapsed]").waitFor();
      const collapsedHeight = (await panel(page).boundingBox())!.height;
      expect(collapsedHeight).toBeLessThan(140);
      expect(await panel(page).getByRole("button", { name: EN["train.expand"] }).getAttribute("aria-expanded")).toBe("false");

      await panel(page).getByRole("button", { name: EN["train.expand"] }).tap();
      expect(await panel(page).getAttribute("data-collapsed")).toBeNull();
      await page.waitForFunction((expectedTop) => {
        const p = document.querySelector<HTMLElement>("[data-train-panel]");
        return p !== null && Math.abs(Math.round(p.getBoundingClientRect().top) - expectedTop) <= 1;
      }, initial.top);
      const reexpanded = await measurePanel();
      expect(reexpanded.height).toBeGreaterThan(250);
      expect(reexpanded.scrollTop).toBe(0);
      expect(Math.abs(reexpanded.titleTop - initial.titleTop)).toBeLessThanOrEqual(1);

      // Collapse again, then switch trains via the list: the new train opens expanded and stays visible above the sheet.
      await panel(page).getByRole("button", { name: EN["train.collapse"] }).tap();
      const list = main(page).getByRole("region", { name: EN["trains.heading"] });
      await list.getByLabel(EN["trains.search"]).fill(second!.headcode);
      await list.getByRole("button", { name: new RegExp(`^${second!.headcode}`) }).first().tap();
      await panel(page).getByRole("heading", { level: 2, name: new RegExp(`^${second!.headcode}`) }).waitFor();
      expect(await panel(page).getAttribute("data-collapsed")).toBeNull();
      await mapReport(page).waitFor();
      expect(await main(page).locator("[data-map-off]").count()).toBe(0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: under reduced motion, filter changes must repaint and refresh Trains in view immediately instead of waiting for a 1Hz tick.
  test(
    "under reduced motion, filtering updates Trains in view right away",
    async () => {
      const service = createLiveService(T0, "live");
      const total = service.snapshot().trains.length;
      const target = service.snapshot().trains[0]!;
      const { context, page, noise } = await openLive("/live?view=map", service);
      await mapReport(page).getByText(`Trains in view: ${total}.`).waitFor();
      const started = performance.now();
      await main(page).getByLabel(EN["trains.search"]).fill(target.headcode);
      await mapReport(page).waitFor({ state: "visible" });
      await page.waitForFunction(
        (all) => {
          const text = document.querySelector("[data-map-report]")?.textContent ?? "";
          const match = /Trains in view: (\d+)/.exec(text);
          return match !== null && Number(match[1]) < all;
        },
        total,
        { timeout: 350 },
      );
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(350);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: only a browser shows every request a map library makes, from the page and from its worker.
  test(
    "the map draws from this site alone, and the list still has every train when it cannot be drawn",
    async () => {
      const service = createLiveService(T0, "live");
      const context = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(context);
      const origins = new Set<string>();
      context.on("request", (request) => void origins.add(new URL(request.url()).origin));
      const page = await watched(context);
      await connect(page, service);
      await page.goto(`${topology.url}/live?view=map`);
      await mapReport(page).getByText(`${service.snapshot().trains.length}`).waitFor();
      await main(page).getByRole("button", { name: EN["map.zoomIn"] }).click();
      expect([...origins]).toEqual([new URL(topology.url).origin]);
      await leave(context);

      const plain = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(plain);
      await plain.addInitScript(() => {
        const { getContext } = HTMLCanvasElement.prototype;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
          return kind.startsWith("webgl") ? null : (getContext as (...args: unknown[]) => unknown).call(this, kind, ...rest);
        } as typeof getContext;
      });
      const list = await watched(plain);
      await connect(list, service);
      await list.goto(`${topology.url}/live?view=map`);
      await main(list).getByText(EN["map.failed"]).waitFor();
      const [first] = service.snapshot().trains;
      await list.getByLabel(EN["trains.search"]).fill(first!.headcode.toLowerCase());
      await list.getByRole("button", { name: new RegExp(`^${first!.headcode}`) }).press("Enter");
      await panel(list).getByRole("heading", { level: 2, name: `${first!.headcode} to ${first!.destination}` }).waitFor();
      expect(await defects(list)).toEqual([]);
      await list.keyboard.press("Escape");
      await panel(list).waitFor({ state: "hidden" });
      await leave(plain);
    },
    TIMEOUT_MS,
  );
});
