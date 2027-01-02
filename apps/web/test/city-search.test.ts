/** A search from one city to another, from the home page to the ticket, in real Chrome over the built Workers. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContextOptions, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, startWebTopology, watched } from "./browser.ts";
import { dayAfter, publishTimetable, service } from "./timetable.ts";

const TIMEOUT_MS = 60_000;
const TODAY = 0;
const TRAVEL = 7;
const DATE = dayAfter(TRAVEL);
const DAYS = [TODAY, TRAVEL];

const SCREENS = {
  phone: { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 840 } },
} as const satisfies Record<string, BrowserContextOptions>;

// A Euston and a Marylebone train leave at the same minute, so a time alone does not name one.
const SERVICES = [
  service("EUS01", "VT", DAYS, [["EUS", 550], ["COV", 610], ["BHM", 627]]),
  service("EUS02", "VT", DAYS, [["EUS", 610], ["COV", 670], ["BHM", 687]]),
  service("MYB01", "CH", DAYS, [["MYB", 550], ["BAN", 611], ["BMO", 665], ["BSW", 668]]),
  service("UP001", "CH", DAYS, [["BSW", 1000], ["BMO", 1004], ["MYB", 1115]]),
  service("UP002", "VT", DAYS, [["BHM", 1010], ["EUS", 1090]]),
];

const NAMES = {
  "en-GB": {
    search: ["london", "birm"],
    options: [/^London ?Any station/, /^Birmingham ?Any station/],
    title: "London (Any) to Birmingham (Any)",
    routes: ["London Euston to Birmingham New Street", "London Marylebone to Birmingham Moor Street", "London Euston to Birmingham New Street"],
  },
  "cy-GB": {
    search: ["llundain", "birm"],
    options: [/^Llundain ?Unrhyw orsaf/, /^Birmingham ?Unrhyw orsaf/],
    title: "Llundain (Unrhyw orsaf) i Birmingham (Unrhyw orsaf)",
    routes: ["Llundain Euston i Birmingham New Street", "Llundain Marylebone i Birmingham Moor Street", "Llundain Euston i Birmingham New Street"],
  },
} as const;

const browser = await launchBrowser();
const main = (page: Page) => page.getByRole("main");

describe.skipIf(browser === null)("a search between two cities", () => {
  let topology: TopologyHandle;

  beforeAll(async () => {
    topology = await startWebTopology();
    await publishTimetable(topology, SERVICES);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  const open = async (path: string, screen: keyof typeof SCREENS, locale: "en-GB" | "cy-GB") => {
    const context = await browser!.newContext({ ...SCREENS[screen], reducedMotion: "reduce" });
    await dismissBackfill(context);
    await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
    const page = await watched(context);
    await page.goto(`${topology.url}${path}`, { waitUntil: "networkidle" });
    return { page, context };
  };

  for (const screen of ["phone", "desktop"] as const) {
    for (const locale of ["en-GB", "cy-GB"] as const) {
      // admits: integration: the city is offered by the page, planned by one Worker and named train by train on the page; the picker, layout and contrast exist only in a browser.
      test(
        `finds both cities by name and compares their stations, on a ${screen} in ${locale}`,
        async () => {
          const copy = DICTIONARIES[locale];
          const names = NAMES[locale];
          const { page, context } = await open("/", screen, locale);
          for (const [i, label] of [copy["search.fromLabel"], copy["search.toLabel"]].entries()) {
            const field = main(page).getByLabel(label, { exact: true }).first();
            await field.click();
            if (screen === "phone") await page.getByRole("dialog").getByRole("combobox").fill(names.search[i]!);
            else await field.fill(names.search[i]!);
            const first = page.getByRole("option").first();
            await first.filter({ hasText: names.options[i]! }).waitFor();
            if (i === 0) expect(await defectsBySkin(page)).toEqual(CLEAN);
            await first.click();
          }
          await main(page).getByLabel(copy["search.outDate"]).fill(DATE);
          await main(page).getByLabel(copy["search.outTime"]).fill("09:00");
          await main(page).getByRole("button", { name: copy["search.submit"] }).click();
          await main(page).getByRole("heading", { level: 1, name: names.title }).waitFor();
          const trains = main(page).getByRole("region", { name: copy["results.outward"] });
          await trains.getByRole("heading", { level: 3 }).first().waitFor();
          expect(await trains.getByRole("heading", { level: 3 }).locator("+ p").allTextContents()).toEqual([...names.routes]);
          expect(await defectsBySkin(page)).toEqual(CLEAN);
          await leave(context);
        },
        TIMEOUT_MS,
      );
    }
  }

  // admits: integration: two trains leave at once, and the page, the address, the sale's own search, the Mandate and the ticket all have to mean the same one.
  test(
    "sells the train that was chosen, out and back, between its real stations",
    async () => {
      const copy = DICTIONARIES["en-GB"];
      const query = `from=GRP:LONDON&to=GRP:BIRMINGHAM&date=${DATE}&time=09:00&type=return&returnDate=${DATE}&returnTime=16:00&adults=1&children=0`;
      const { page, context } = await open(`/results?${query}`, "desktop", "en-GB");
      await main(page).getByRole("button", { name: /London Marylebone to Birmingham Moor Street/ }).click();
      await main(page).getByRole("button", { name: /Birmingham New Street to London Euston/ }).click();
      await main(page).getByRole("link", { name: copy["results.continue"] }).first().click();
      await main(page).getByRole("heading", { level: 1, name: copy["checkout.heading"] }).waitFor();
      await main(page).getByText("London Marylebone to Birmingham Moor Street").waitFor();
      await main(page).getByText("Birmingham New Street to London Euston").waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      const sales: unknown[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/api/tickets/issue")) sales.push(request.postDataJSON());
      });
      await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
      await page.getByRole("dialog", { name: copy["demo.modalTitle"] }).getByRole("button", { name: copy["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      expect(sales).toMatchObject([
        { from: "MYB", to: "BMO", departAfter: "09:10" },
        { from: "BHM", to: "EUS", departAfter: "16:50" },
      ]);
      const ticket = main(page).getByRole("article", { name: "London Marylebone to Birmingham Moor Street" });
      await ticket.getByText("09:10 Chiltern Railways").waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: today's list also asks for a live board, which is for one station and would refuse a city.
  test(
    "asks for no live board for a city, and does for a station",
    async () => {
      const boards: string[] = [];
      const context = await browser!.newContext(SCREENS.desktop);
      await dismissBackfill(context);
      const page = await watched(context);
      page.on("request", (request) => {
        if (request.url().includes("/api/stations/")) boards.push(new URL(request.url()).pathname);
      });
      const today = (from: string, to: string) =>
        page.goto(`${topology.url}/results?from=${from}&to=${to}&date=${dayAfter(TODAY)}&time=09:00`, { waitUntil: "networkidle" });
      await today("GRP:LONDON", "GRP:BIRMINGHAM");
      expect(boards).toEqual([]);
      await today("EUS", "BHM");
      expect(boards).toEqual(["/api/stations/EUS/delay-repay"]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
