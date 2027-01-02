/** The berth diagram in a real browser, against a live service whose trains and signals the test moves. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { defects, dismissBackfill, launchBrowser, leave, settled, startWebTopology, watched } from "./browser.ts";
import { badge, DESKTOP, EN, main, map, mapReport, openLivePage, panel, PHONE, T0 } from "./live-page.ts";
import { createLiveService, type LiveService } from "./live-service.ts";

const TIMEOUT_MS = 60_000;

const browser = await launchBrowser();
let topology: TopologyHandle;
const openLive = (path: string, service: LiveService, device?: Parameters<typeof openLivePage>[4]) =>
  openLivePage(browser!, topology.url, path, service, device);

const diagram = (page: Page, area: string) => main(page).getByRole("region", { name: EN["signals.diagram"].replace("{area}", area) });
/** A stand-in for hiding the page behind another tab, and for coming back to it. */
const setHidden = (page: Page, isHidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  }, isHidden);
const signalAt = (page: Page, berth: string) => main(page).locator(`[data-signal-at="${berth}"]`);

describe.skipIf(browser === null)("the berth diagram in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: a step has to cross the describer codec, the delta, the page's copy and the drawing before anyone sees the train move.
  test(
    "a step moves the headcode to the next berth and turns the signal behind it red",
    async () => {
      const service = createLiveService(T0, "live");
      const said = (type: string, fields: object) => ({ [`${type}_MSG`]: { time: String(service.now()), area_id: "D1", msg_type: type, descr: "1A23", ...fields } });
      service.describe(said("CC", { to: "0002" }));
      service.advance(0);
      const { context, page, noise, step } = await openLive("/live?view=signals&area=D1", service);
      const train = diagram(page, "D1").getByRole("button", { name: /^1A23/ });
      const [from, to] = ["0002", "0004"].map((berth) => service.schematic("D1").nodes.find((node) => node.berth === berth)!);
      await train.waitFor();
      expect(await train.getAttribute("data-berth")).toBe("0002");
      expect(await signalAt(page, "0002").getAttribute("data-state")).toBe("clear");
      await settled(page);
      const before = (await train.boundingBox())!;

      service.describe(said("CA", { from: "0002", to: "0004" }));
      service.setSignal("D1", "0002", "danger");
      step(1_000);
      await main(page).locator('[data-signal-at="0002"][data-state="danger"]').waitFor();
      expect(await train.count()).toBe(1);
      expect(await train.getAttribute("data-berth")).toBe("0004");
      // It moves the way the drawing says the line runs.
      await settled(page);
      expect(Math.sign((await train.boundingBox())!.x - before.x)).toBe(Math.sign(to!.x - from!.x));
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  for (const [name, device] of [["a desktop", { viewport: DESKTOP }], ["a phone", PHONE]] as const) {
    // admits: integration: the two pictures, the panel over them and the scrolling region only meet in a browser's layout.
    test(
      `on ${name}, a train goes from the map to its berth and back with nothing else moving`,
      async () => {
        const service = createLiveService(T0, "live");
        // Held behind another train, so there is something in front of it to name.
        const held = service.snapshot({ kind: "area", area: "D3" }).trains.find(({ headcode }) => headcode === "1L07")!;
        service.delay(held.id, 19);
        const { context, page, noise } = await openLive(`/live?view=map&train=${held.rid}`, service, device);
        await mapReport(page).getByText("Nearest station").waitFor();
        const frame = main(page).locator("[data-live-frame]");
        await settled(page);
        /** Where the frame stands on the page, however far the page is scrolled. */
        const standing = () => frame.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y: y + scrollY, width, height };
        });
        const onMap = await standing();
        await page.evaluate(() => {
          const counter = window as unknown as { shifted: number };
          counter.shifted = 0;
          // Counted even just after a press, when the browser's own score would leave them out.
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) counter.shifted += (entry as unknown as { value: number }).value;
          }).observe({ type: "layout-shift" });
        });

        // Its berth comes into sight whether or not it is followed.
        await panel(page).getByRole("button", { name: EN["train.following"] }).click();
        await panel(page).getByRole("button", { name: EN["train.signals"] }).click();
        const berth = diagram(page, "D3").getByRole("button", { name: "1L07, 19 min late" });
        await berth.waitFor();
        await settled(page);
        expect(new URL(page.url()).search).toBe(`?view=signals&train=${held.rid}&area=D3`);
        expect(await standing()).toEqual(onMap);
        expect(await page.evaluate(() => (window as unknown as { shifted: number }).shifted)).toBe(0);
        // The panel leaves the train's berth in sight, once the diagram has scrolled to it.
        await page.waitForFunction((element) => {
          const { x, y, width, height } = element!.getBoundingClientRect();
          return element!.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }, await berth.elementHandle(), { timeout: 5_000 });
        expect(await berth.evaluate((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        })).toBe(true);
        expect(await defects(page)).toEqual([]);

        await panel(page).getByText("1L06 is in the next signal section.").waitFor();
        await panel(page).getByLabel(EN["live.fare"]).fill("149.51");
        await panel(page).locator("[data-refunds]").getByText("£37.38 due").waitFor();

        // The diagram stays in use beside the panel, or above it.
        await diagram(page, "D3").getByRole("button", { name: /^1L06/ }).click();
        await panel(page).getByRole("heading", { level: 2, name: "1L06 to London Paddington" }).waitFor();
        await panel(page).getByRole("button", { name: EN["train.onMap"] }).click();
        await mapReport(page).waitFor();
        await settled(page);
        expect(await standing()).toEqual(onMap);
        expect(noise).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: a name drawn by the map library can only be found and pressed in a browser.
  test(
    "a signalling area opens from its name on the map, and goes back to its place there",
    async () => {
      const { context, page, noise } = await openLive("/live?view=map&area=D1", createLiveService(T0, "live"));
      await mapReport(page).getByText("Nearest station: Reading.").waitFor();
      const { width, height } = (await map(page).boundingBox())!;
      // Reading is in the middle, with its own name beside it and the area's a line below.
      await map(page).click({ position: { x: width / 2 + 35, y: height / 2 + 20 } });
      await diagram(page, "D1").locator("[data-berth]").first().waitFor();
      expect(new URL(page.url()).search).toBe("?view=signals&area=D1");

      await main(page).getByRole("link", { name: EN["signals.onMap"] }).click();
      await mapReport(page).getByText("Nearest station: Reading.").waitFor();
      await mapReport(page).getByRole("link", { name: "See the signals here (area D1)" }).press("Enter");
      await diagram(page, "D1").locator("[data-berth]").first().waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the address, the feed's scope and the drawing change hands at a boundary that only a running page crosses.
  test(
    "a followed train takes the diagram into the next area, until the diagram is moved",
    async () => {
      const service = createLiveService(T0, "live");
      const later = createLiveService(T0, "live");
      const areasIn = (minutes: number) => {
        later.advance(minutes * 60_000);
        return new Map(later.snapshot().trains.map(({ id, berths }) => [id, berths[0]?.area]));
      };
      const [soon, last] = [areasIn(6), areasIn(14)];
      const leaving = service
        .snapshot({ kind: "area", area: "D1" })
        .trains.find(({ id, berths }) => berths[0]!.area === "D1" && soon.get(id) === "D5" && (last.get(id) ?? "D5") !== "D5")!;
      const end = last.get(leaving.id)!;
      // The address gives only a headcode, and an area that the train is not in.
      const { context, page, noise, step } = await openLive(`/live?view=signals&area=R1&train=${leaving.headcode}`, service);
      const follow = panel(page).getByRole("button", { name: EN["train.following"] });
      const train = (area: string) => diagram(page, area).locator("[data-berth][aria-current=true]");
      await train("D1").waitFor();
      for (let minute = 0; minute < 6; minute++) step(60_000);
      await train("D5").waitFor();
      expect(await train("D5").innerText()).toBe(leaving.headcode);
      expect(new URL(page.url()).search).toBe(`?view=signals&area=D5&train=${leaving.headcode}`);
      // From one picture to the next it leaves the area altogether, as when the page has been hidden.
      step(14 * 60_000);
      await train(end).waitFor();
      expect(await follow.getAttribute("aria-pressed")).toBe("true");

      await settled(page);
      const box = (await diagram(page, end).boundingBox())!;
      const before = (await train(end).boundingBox())!;
      await page.mouse.move(box.x + 300, box.y + 60);
      // A wheel that the diagram has no room to answer scrolls the page.
      await page.mouse.wheel(0, 40);
      await page.waitForFunction(() => scrollY > 0);
      expect(await follow.getAttribute("aria-pressed")).toBe("true");
      await page.evaluate(() => scrollTo(0, 0));
      await page.mouse.down();
      await page.mouse.move(box.x + 240, box.y + 60, { steps: 4 });
      await page.mouse.up();
      await panel(page).locator("[aria-pressed=false]").waitFor();
      expect((await train(end).boundingBox())!.x - before.x).toBeCloseTo(-60, 0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the panel slides, the page scrolls and the diagram gives way at the same time, which only shows with motion on.
  test(
    "on a phone with motion on, the diagram gives way to a train's panel and takes the room back",
    async () => {
      const { context, page, noise } = await openLive("/live?view=signals&area=D1", createLiveService(T0, "live"), { ...PHONE, reducedMotion: "no-preference" });
      const region = diagram(page, "D1");
      const height = () => region.evaluate((element) => element.clientHeight);
      await region.getByRole("button").first().waitFor();
      const whole = await height();
      await region.getByRole("button").first().tap();
      // What the panel leaves of the screen, less the masthead and the area's name.
      await page.waitForFunction((element) => {
        const { top, bottom } = element!.getBoundingClientRect();
        const panelTop = innerHeight - document.querySelector<HTMLElement>("[data-train-panel]")!.offsetHeight;
        return element!.clientHeight > 150 && top >= 0 && Math.abs(bottom - panelTop) <= 1;
      }, await region.elementHandle());
      await settled(page);
      expect(await region.locator("[aria-current=true]").evaluate((element) => {
        const { x, y, width, height: tall } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + tall / 2));
      })).toBe(true);
      await panel(page).getByRole("button", { name: EN["train.close"] }).tap();
      await page.waitForFunction(([element, all]) => element!.clientHeight === all, [(await region.elementHandle())!, whole] as const);
      // The diagram has the room back before the panel has left the page: it is judged once it has.
      await panel(page).waitFor({ state: "hidden" });
      expect(await defects(page)).toEqual([]);
      expect(noise).toEqual([]);
      // Not `leave`, which allows nothing behind a panel to move as it opens. Here the diagram has to move out from under it.
      await context.close();
    },
    TIMEOUT_MS,
  );

  // admits: integration: the replay ends and starts again as the page is hidden and shown, and the drawing must not go with it.
  test(
    "the replay's diagram keeps its zoom while the page is hidden",
    async () => {
      const context = await browser!.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
      await dismissBackfill(context);
      const page = await watched(context);
      await page.goto(`${topology.url}/live?view=signals&area=D1`);
      const region = diagram(page, "D1");
      // Wait for the drawn diagram and snapshot rather than an occupied berth: D1 empties for ~259s every 6h in the replay.
      await region.locator("[data-signal-at]").first().waitFor();
      await main(page).getByRole("button", { name: EN["map.zoomIn"] }).click();
      const size = () => region.evaluate((element) => [element.scrollWidth, element.scrollLeft]);
      const before = await size();
      await setHidden(page, true);
      const snapshot = page.waitForResponse(/api\/live\/snapshot/);
      await setHidden(page, false);
      await snapshot;
      await badge(page).and(page.locator('[data-feed="fresh"]')).waitFor();
      expect(await size()).toEqual(before);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: focus, native scrolling and zoom are the browser's own, and every train has to be in reach without a mouse.
  test(
    "the keyboard reaches every berth, the zoom and the next area",
    async () => {
      const service = createLiveService(T0, "live");
      for (const [i, descr] of ["SHUT", "BLOK", "-T3-", "-EO-", "POSS", "****"].entries()) {
        service.describe({ CC_MSG: { time: String(T0), area_id: "D1", msg_type: "CC", to: `00${String(2 * i + 2).padStart(2, "0")}`, descr } });
      }
      const { context, page, noise, step } = await openLive("/live?view=signals&area=D1", service);
      const region = diagram(page, "D1");
      await region.locator("[data-berth]").first().waitFor();
      const inUse = service.snapshot({ kind: "area", area: "D1" }).berths;
      expect((await region.locator("[data-berth]").allInnerTexts()).toSorted()).toEqual(inUse.map(({ description }) => description!).toSorted());
      const list = main(page).getByRole("region", { name: EN["signals.list"] }).getByRole("row");
      expect(await list.count()).toBe(inUse.length + 1);
      expect(await list.filter({ hasText: "-EO-" }).innerText()).toContain("Closed for engineers (-EO-)");
      // A marker is no train, so there is nothing to press.
      expect(await region.getByRole("button").count()).toBe(inUse.filter(({ kind }) => kind === "train").length);

      await region.focus();
      const width = () => region.locator("[data-berth]").first().evaluate((element) => element.getBoundingClientRect().width);
      const [normal, scrolled] = [await width(), await region.evaluate((element) => element.scrollLeft)];
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(([element, from]) => element!.scrollLeft > from!, [(await region.elementHandle())!, scrolled] as const);
      await page.keyboard.press("+");
      expect(await width()).toBeCloseTo(normal * 1.3, 1);
      await page.keyboard.press("0");
      const { fits, all } = await region.evaluate((element) => ({ fits: element.clientWidth, all: element.scrollWidth }));
      expect(all).toBe(fits);
      expect(await defects(page)).toEqual([]);

      const row = list.filter({ has: page.getByRole("button") }).first();
      const headcode = (await row.getByRole("button").innerText()).trim();
      await row.getByRole("button").press("Enter");
      await panel(page).getByRole("heading", { level: 2, name: new RegExp(`^${headcode} to`) }).waitFor();
      expect(await region.locator("[aria-current=true]").innerText()).toBe(headcode);
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "hidden" });

      await region.getByRole("link", { name: "D5 Didcot Parkway" }).first().press("Enter");
      await diagram(page, "D5").locator("[data-signal-at]").first().waitFor();
      expect(await diagram(page, "D5").evaluate((element) => element === document.activeElement)).toBe(true);
      step(1_000);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: an area nobody has seen a train in, and a service that cannot draw one, must still leave the list to read.
  test(
    "an area without a diagram says why, and still lists its trains",
    async () => {
      const service = createLiveService(T0, "live");
      service.describe({ CC_MSG: { time: String(T0), area_id: "ZZ", msg_type: "CC", to: "0101", descr: "1Z99" } });
      const { context, page } = await openLive("/live?view=signals&area=ZZ", service);
      await diagram(page, "ZZ").getByText(EN["signals.noDiagram"]).waitFor();
      await main(page).getByRole("cell", { name: "1Z99", exact: true }).waitFor();
      expect(await defects(page)).toEqual([]);
      await leave(context);

      const broken = await openLive("/live?view=map", service);
      await broken.page.route("**/api/live/areas/*", (route) => route.fulfill({ json: { schematic: { area: "D1" } } }));
      await main(broken.page).getByRole("tab", { name: EN["live.viewSignals"], exact: true }).click();
      await main(broken.page).getByRole("link", { name: /^Reading/ }).click();
      // Asked again a few times before it is given up.
      await diagram(broken.page, "D1").getByText(EN["signals.failed"]).waitFor();
      await main(broken.page).getByRole("cell", { name: "1B17", exact: true }).waitFor();
      await leave(broken.context);
    },
    TIMEOUT_MS,
  );
});
