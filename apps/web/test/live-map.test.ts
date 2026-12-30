/** The live page in a real browser, against a live service whose clock and faults the test controls. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { scopeDelta, type LiveScope } from "@open-gbr/live-rail";
import type { BrowserContext, Page, WebSocketRoute } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { BACKFILL_DISMISSED_KEY } from "../src/components/BackfillNoticeModal.tsx";
import { CLEAN, defects, defectsBySkin, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";
import { createLiveService, type LiveService } from "./live-service.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;
const T0 = Date.UTC(2026, 11, 30, 12);
const DESKTOP = { width: 1280, height: 840 } as const;
const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;

const browser = await launchBrowser();
let topology: TopologyHandle;

function scopeOf(url: string): LiveScope {
  const area = new URL(url).searchParams.get("area");
  return area === null ? { kind: "gb" } : { kind: "area", area };
}

/** Puts `service` behind the page's `/api/live/*`. The result moves its clock on and streams what changed. */
async function connect(page: Page, service: LiveService): Promise<(ms: number, isFrozen?: boolean) => void> {
  const sockets = new Map<WebSocketRoute, LiveScope>();
  await page.route("**/api/live/snapshot*", (route) => route.fulfill({ json: service.snapshot(scopeOf(route.request().url())) }));
  await page.route("**/api/live/trains/*", (route) => {
    const train = service.train(decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!));
    return route.fulfill(train ? { json: train } : { status: 404, json: { code: "not_found", detail: "Not running" } });
  });
  await page.routeWebSocket("**/api/live/stream*", (socket) => {
    const scope = scopeOf(socket.url());
    sockets.set(socket, scope);
    socket.onClose(() => void sockets.delete(socket));
    socket.send(JSON.stringify(service.snapshot(scope)));
  });
  return (ms, isFrozen) => {
    const delta = service.advance(ms, isFrozen);
    for (const [socket, scope] of sockets) socket.send(JSON.stringify(scopeDelta(delta, scope)));
  };
}

const main = (page: Page) => page.getByRole("main");
const badge = (page: Page) => page.getByRole("tabpanel").locator("[data-feed]");
const panel = (page: Page) => page.getByRole("dialog");
const map = (page: Page) => page.getByRole("region", { name: EN["map.label"] });
const mapReport = (page: Page) => page.locator("[data-map-report]");

async function dismissBackfill(context: BrowserContext): Promise<void> {
  await context.addInitScript((key) => {
    localStorage.setItem(key, "1");
  }, BACKFILL_DISMISSED_KEY);
}

async function openLive(path: string, service: LiveService, device: Parameters<NonNullable<typeof browser>["newContext"]>[0] = { viewport: DESKTOP }) {
  const context: BrowserContext = await browser!.newContext({ ...device, reducedMotion: "reduce" });
  await dismissBackfill(context);
  const page = await watched(context);
  const noise = listen(page);
  const step = await connect(page, service);
  await page.goto(`${topology.url}${path}`);
  await page.evaluate(() => document.fonts.ready);
  return { context, page, noise, step };
}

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
      await badge(page).getByText(/^Live · \d+s ago$/).waitFor();
      await mapReport(page).waitFor();
      const warning = main(page).getByRole("status").filter({ hasText: EN["feed.stale"] });
      expect(await warning.count()).toBe(0);

      step(60_000, true);
      await badge(page).getByText(EN["feed.stale"], { exact: true }).waitFor();
      expect(await warning.innerText()).toContain("reported at 12:00");
      expect(await panel(page).getByText("reported at 12:00").count()).toBe(1);
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      // On a phone the header and the panel leave no room for the page's own warning, so the panel has to give it.
      await page.setViewportSize(PHONE.viewport);
      const isInSight = await panel(page).getByText(EN["feed.stale"], { exact: true }).evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      expect(isInSight).toBe(true);
      expect(await defects(page)).toEqual([]);

      // One heartbeat is not enough to be called live again.
      step(20_000);
      await Bun.sleep(300);
      expect(await badge(page).innerText()).toBe(EN["feed.stale"]);
      step(20_000);
      await badge(page).getByText(/^Live · \d+s ago$/).waitFor();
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
      const served = await openLive("/live", service);
      await badge(served.page).getByText(EN["feed.simulated"], { exact: true }).waitFor();

      const context = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(context);
      const page = await watched(context);
      await page.goto(`${topology.url}/live`);
      await badge(page).getByText(EN["feed.simulated"], { exact: true }).waitFor();
      for (const each of [served.page, page]) {
        await each.getByRole("region", { name: EN["trains.heading"] }).getByRole("listitem").first().waitFor();
        expect(await each.getByText(/Live ·/).count()).toBe(0);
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
        // The map keeps the train in the middle of the part the panel leaves clear.
        const [shown, cover] = [(await map(page).boundingBox())!, (await panel(page).boundingBox())!];
        const middle = "isMobile" in device ? { x: shown.width / 2, y: (cover.y - shown.y) / 2 } : { x: (cover.x - shown.x) / 2, y: shown.height / 2 };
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
      const { context, page } = await openLive("/live", service);
      const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
      await badge(page).getByText(/^Live · \d+s ago$/).waitFor();
      await page.route("**/api/live/**", (route) => route.fulfill({ status: 503, json: { code: "live_ingest_disabled", detail: "Switched off" } }));

      await tab(EN["live.viewBoard"]);
      await main(page).getByRole("table").waitFor();
      await tab(EN["live.viewMap"]);
      await badge(page).getByText(/^Live · \d+s ago$/).waitFor();
      expect(await main(page).getByRole("region", { name: EN["trains.heading"] }).getByRole("listitem").count()).toBeGreaterThan(0);
      await tab(EN["live.viewSignals"]);
      await main(page).getByRole("link", { name: /^Area/ }).first().click();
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
      const follow = panel(page).getByRole("button", { name: EN["train.follow"] });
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
      expect(await follow.getAttribute("aria-pressed")).toBe("false");
      await follow.click();
      expect(await follow.getAttribute("aria-pressed")).toBe("true");
      await map(page).focus();
      await page.keyboard.press("ArrowLeft");
      expect(await follow.getAttribute("aria-pressed")).toBe("false");
      await panel(page).getByRole("button", { name: EN["train.signals"] }).click();
      await main(page).getByRole("heading", { level: 2, name: `Area ${after.berths[0]!.area}` }).waitFor();
      await main(page).getByRole("cell", { name: before.headcode, exact: true }).waitFor();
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
      await page.goto(`${topology.url}/live`);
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
      await list.goto(`${topology.url}/live`);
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
