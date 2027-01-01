/** A search on a day when Paddington is shut and its trains leave from Euston, in real Chrome over the built Workers. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContextOptions, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const dayAfter = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
/** Days into the published window. Trains use Paddington on the same weekday in the other weeks. */
const SHUT = 7;
const OTHER_WEEKS = [14, 21, 28];
const HORIZON = 35;
const DATE = dayAfter(SHUT);

const SCREENS = {
  phone: { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 840 } },
} as const satisfies Record<string, BrowserContextOptions>;

type Stop = readonly [crs: string, minute: number];
const service = (uid: string, toc: string, days: readonly number[], stops: readonly Stop[], isBus: 0 | 1 = 0) =>
  [
    uid,
    toc,
    isBus,
    days.reduce((bits, day) => bits | (1n << BigInt(day)), 0n).toString(36),
    stops.map(([crs, minute], i) => [crs, minute, minute, null, i === stops.length - 1 ? 0 : 1, i === 0 ? 0 : 1]),
  ] as const;

const SERVICES = [
  service("DOWN1", "GW", [SHUT], [["EUS", 636], ["SWI", 740], ["CDF", 810], ["BGN", 837]]),
  service("DOWN2", "GW", [SHUT], [["EUS", 756], ["SWI", 860]]),
  service("COACH", "GW", [SHUT], [["SWI", 880], ["BGN", 990]], 1),
  service("UP001", "GW", [SHUT], [["BGN", 1000], ["SWI", 1090], ["EUS", 1200]]),
  service("USUAL", "GW", OTHER_WEEKS, [["PAD", 648], ["SWI", 700], ["BGN", 778]]),
  service("USUP1", "GW", OTHER_WEEKS, [["BGN", 540], ["PAD", 672]]),
];

async function publishTimetable(topology: TopologyHandle): Promise<void> {
  const bucket = await topology.worker("open-gbr-journey").getR2Bucket("TIMETABLE_R2");
  const stations = new Set(SERVICES.flatMap(([, , , , calls]) => calls.map(([crs]) => String(crs))));
  for (const crs of stations) {
    const calling = SERVICES.filter(([, , , , calls]) => calls.some(([at]) => at === crs));
    await bucket.put(`timetable/s/${crs}.json.gz`, Bun.gzipSync(JSON.stringify(calling)));
  }
  await bucket.put(
    "timetable/manifest.json",
    JSON.stringify({
      schemaVersion: 1,
      feedVersion: "TEST.ZIP",
      builtAt: `${dayAfter(0)}T00:00:00.000Z`,
      validFrom: dayAfter(0),
      validTo: dayAfter(HORIZON - 1),
      horizonDays: HORIZON,
      stationCount: stations.size,
      tripCount: SERVICES.length,
      shardedStations: [],
    }),
  );
}

const browser = await launchBrowser();
const main = (page: Page) => page.getByRole("main");
const fill = (copy: string, values: Record<string, string>) => copy.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
const SEARCH = `from=PAD&to=BGN&date=${DATE}&adults=1&children=0`;

describe.skipIf(browser === null)("a terminal shut for the day", () => {
  let topology: TopologyHandle;

  beforeAll(async () => {
    topology = await startWebTopology();
    await publishTimetable(topology);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  const open = async (query: string, screen: keyof typeof SCREENS, locale: "en-GB" | "cy-GB") => {
    const context = await browser!.newContext({ ...SCREENS[screen], reducedMotion: "reduce" });
    await dismissBackfill(context);
    await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
    const page = await watched(context);
    await page.goto(`${topology.url}/results?${SEARCH}&${query}`, { waitUntil: "networkidle" });
    return { page, context };
  };

  for (const screen of ["phone", "desktop"] as const) {
    for (const locale of ["en-GB", "cy-GB"] as const) {
      // admits: integration: the closure is found by the planner, carried by two Workers and told by the page; layout, contrast and Welsh line lengths exist only in a browser.
      test(
        `says where the trains go from and where they arrive, on a ${screen} in ${locale}`,
        async () => {
          const copy = DICTIONARIES[locale];
          const { page, context } = await open(`time=08:00&type=return&returnDate=${DATE}&returnTime=16:00`, screen, locale);
          const names = locale === "cy-GB" ? { asked: "Llundain Paddington", used: "Llundain Euston" } : { asked: "London Paddington", used: "London Euston" };
          await main(page).getByText(fill(copy["advisory.divertedOrigin"], names)).waitFor();
          await main(page).getByText(fill(copy["advisory.divertedDestination"], names)).waitFor();
          const trains = main(page).getByRole("region", { name: copy["results.outward"] }).getByRole("listitem");
          const before = fill(copy["results.linkBefore"], { mode: copy["link.tube"], station: names.used, minutes: "18", time: "10:36" });
          await trains.getByText(before).waitFor();
          await trains.getByText(copy["results.withBus"]).waitFor();
          const disclosures = main(page).locator('[class*="group/disclosure"][aria-expanded=false]');
          while ((await disclosures.count()) > 0) await disclosures.first().click();
          await trains.getByText(fill(copy["results.bus"], { operator: "Great Western Railway" })).waitFor();
          expect(await defectsBySkin(page)).toEqual(CLEAN);
          await leave(context);
        },
        TIMEOUT_MS,
      );

      // admits: integration: the link has to lead to a search that finds the train it names.
      test(
        `offers the day's last train when none is left, on a ${screen} in ${locale}`,
        async () => {
          const copy = DICTIONARIES[locale];
          const { page, context } = await open("time=22:00&type=single", screen, locale);
          await main(page).getByText(copy["results.none"]).waitFor();
          expect(await defectsBySkin(page)).toEqual(CLEAN);
          await main(page).getByRole("link", { name: copy["advisory.showLast"] }).click();
          await main(page).getByRole("heading", { level: 3, name: /^12:03/ }).waitFor();
          await leave(context);
        },
        TIMEOUT_MS,
      );
    }
  }

  // admits: integration: the sale searches again, signs a Mandate for the route and writes the ledger, and all of it must agree on a journey that starts on the Tube.
  test(
    "sells a ticket from the station asked for, showing the train from the other one",
    async () => {
      const copy = DICTIONARIES["en-GB"];
      const { page, context } = await open("time=08:00&type=single", "desktop", "en-GB");
      await main(page).getByRole("link", { name: copy["results.continue"] }).first().click();
      // The results page shows this line twice, so look only once it has gone.
      await main(page).getByRole("heading", { level: 1, name: copy["checkout.heading"] }).waitFor();
      await main(page).getByText("Tube to London Euston (18 min). Train leaves at 10:36").waitFor();
      const sale = page.waitForRequest((request) => request.url().endsWith("/api/tickets/issue"));
      await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
      const dialog = page.getByRole("dialog", { name: copy["demo.modalTitle"] });
      await dialog.getByRole("button", { name: copy["demo.confirm"] }).click();
      expect((await sale).postDataJSON()).toMatchObject({ from: "PAD", to: "BGN", departAfter: "10:03" });
      await page.waitForURL("**/tickets");
      const ticket = main(page).getByRole("article", { name: "London Paddington to Bridgend" });
      await ticket.getByText("10:36 Great Western Railway").waitFor();
      await ticket.getByText("Catch the train at London Euston. It leaves at 10:36").waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
