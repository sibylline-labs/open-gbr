/** A search on a day when Paddington is shut and its trains leave from Euston, in real Chrome over the built Workers. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContextOptions, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { addDevice, CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, settled, startWebTopology, watched } from "./browser.ts";
import { dayAfter, publishTimetable, service } from "./timetable.ts";

const TIMEOUT_MS = 60_000;
/** Days into the published window. Trains use Paddington on the same weekday in the other weeks. */
const SHUT = 7;
const OTHER_WEEKS = [14, 21, 28];
const DATE = dayAfter(SHUT);

const SCREENS = {
  phone: { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 840 } },
} as const satisfies Record<string, BrowserContextOptions>;

const SERVICES = [
  service("DOWN1", "GW", [SHUT], [["EUS", 636], ["SWI", 740], ["CDF", 810], ["BGN", 837]]),
  service("DOWN2", "GW", [SHUT], [["EUS", 756], ["SWI", 860]]),
  service("COACH", "GW", [SHUT], [["SWI", 880], ["BGN", 990]], 1),
  service("UP001", "GW", [SHUT], [["BGN", 1000], ["SWI", 1090], ["EUS", 1200]]),
  service("USUAL", "GW", OTHER_WEEKS, [["PAD", 648], ["SWI", 700], ["BGN", 778]]),
  service("USUP1", "GW", OTHER_WEEKS, [["BGN", 540], ["PAD", 672]]),
];

const browser = await launchBrowser();
const main = (page: Page) => page.getByRole("main");
const fill = (copy: string, values: Record<string, string>) => copy.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");
const until = (text: string) => text.split("{")[0]!;
const SEARCH = `from=PAD&to=BGN&date=${DATE}&adults=1&children=0`;

describe.skipIf(browser === null)("a terminal shut for the day", () => {
  let topology: TopologyHandle;

  beforeAll(async () => {
    topology = await startWebTopology({
      concierge: true,
      darwinSecrets: { RDM_DARWIN_API_KEY: "test-diverted-darwin-key" },
      outboundService: (request) => {
        const url = new URL(request.url);
        if (!url.pathname.includes("/GetDepBoardWithDetails/")) return undefined;
        const crs = url.pathname.split("/").at(-1) ?? "";
        const to = url.searchParams.get("filterCrs");
        const services =
          crs === "EUS" && to === "BGN"
            ? [
                {
                  serviceID: "DIVERTED_EUS_BGN_1036",
                  operator: "Great Western Railway",
                  operatorCode: "GW",
                  origin: [{ locationName: "London Euston", crs: "EUS" }],
                  destination: [{ locationName: "Bridgend", crs: "BGN" }],
                  std: "10:36",
                  etd: "11:11",
                  platform: "1",
                  isCancelled: false,
                  subsequentCallingPoints: [
                    {
                      callingPoint: [
                        { locationName: "Swindon", crs: "SWI", st: "12:20", et: "12:55" },
                        { locationName: "Bridgend", crs: "BGN", st: "13:57", et: "14:32" },
                      ],
                    },
                  ],
                },
              ]
            : [];
        return Response.json({
          generatedAt: `${DATE}T12:00:00.000Z`,
          locationName: crs === "EUS" ? "London Euston" : crs,
          crs,
          trainServices: services,
        });
      },
    });
    await publishTimetable(topology, SERVICES);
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
      const boardReq = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/stations/EUS/delay-repay");
      await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
      const dialog = page.getByRole("dialog", { name: copy["demo.modalTitle"] });
      await dialog.getByRole("button", { name: copy["demo.confirm"] }).click();
      expect((await sale).postDataJSON()).toMatchObject({ from: "PAD", to: "BGN", departAfter: "10:03" });
      await page.waitForURL("**/tickets");
      const ticket = main(page).getByRole("article", { name: "London Paddington to Bridgend" });
      await ticket.getByText("10:36 Great Western Railway").waitFor();
      await ticket.getByText("Catch the train at London Euston. It leaves at 10:36").waitFor();

      // Delay Repay queries the Euston board for the diverted train, claims against sold PAD -> BGN, and settles once.
      expect(new URL((await boardReq).url()).searchParams.get("to")).toBe("BGN");
      await ticket.getByRole("button", { name: copy["claim.heading"], exact: true }).click();
      const claimBtn = ticket.getByRole("button", { name: /^Claim £[\d.]+ for the 10:36$/ });
      await claimBtn.waitFor();
      const claimReq = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/tickets/delay-repay");
      await claimBtn.click();
      const claimPayload = (await claimReq).postDataJSON();
      expect(claimPayload).toMatchObject({
        from: "PAD",
        to: "BGN",
        boardAt: "EUS",
        leg: "outward",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await ticket.getByText(/^Paid £[\d.]+\. This ticket has now paid back £[\d.]+\.$/).waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      expect(await claimBtn.count()).toBe(0);
      const claimedRow = ticket.locator('[data-claimed="true"]');
      expect(await claimedRow.count()).toBe(1);
      await claimedRow.getByText(/^Paid £[\d.]+$/).waitFor();
      const replay = await page.request.post(`${new URL(page.url()).origin}/api/tickets/delay-repay`, {
        headers: { origin: new URL(page.url()).origin },
        data: claimPayload,
      });
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toMatchObject({ data: { duplicate: true } });
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: exercises DisruptedTrain board query on EUS->BGN, refund quote/execute with boardAt=EUS waiving Advance rule and admin fee, and change quote/execute with boardAt=EUS waiving admin fee across all built Workers and browser skins.
  test(
    "refunds an Advance ticket and changes another without a fee when the diverted train is disrupted",
    async () => {
      const copy = DICTIONARIES["en-GB"];
      const { page, context } = await open("time=08:00&type=single", "desktop", "en-GB");

      const buyDiverted = async () => {
        await main(page).getByRole("link", { name: copy["results.continue"] }).first().click();
        await main(page).getByRole("heading", { level: 1, name: copy["checkout.heading"] }).waitFor();
        await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
        const dialog = page.getByRole("dialog", { name: copy["demo.modalTitle"] });
        await dialog.getByRole("button", { name: copy["demo.confirm"] }).click();
        await page.waitForURL("**/tickets");
        const newest = main(page).getByRole("article").first();
        await newest.waitFor();
        return newest;
      };

      // 1. Refund a diverted-terminal Advance ticket for disruption: DisruptedTrain lists the 10:36 EUS train and waives the fee & Advance rule.
      const firstTicket = await buyDiverted();
      await firstTicket.getByRole("button", { name: copy["refund.heading"], exact: true }).click();
      await firstTicket.getByRole("combobox", { name: copy["aftercare.reason"] }).click();
      await page.getByRole("option", { name: /10:36/ }).click();
      const refundQuoteReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/refund/quote");
      await firstTicket.getByRole("button", { name: copy["refund.check"], exact: true }).click();
      expect((await refundQuoteReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await firstTicket.getByText(copy["aftercare.noFee"]).waitFor();
      await firstTicket.getByText(copy["refund.youGet"], { exact: true }).waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      const refundExecReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/refund");
      await firstTicket.getByRole("button", { name: new RegExp(`^${until(copy["refund.button"])}£`) }).click();
      expect((await refundExecReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await firstTicket.getByText(until(copy["wallet.refundedAmount"])).waitFor();

      // 2. Change a second diverted-terminal ticket for disruption: waives the £5 admin fee and replaces the ticket.
      await page.goto(`${topology.url}/results?${SEARCH}&time=08:00&type=single`, { waitUntil: "networkidle" });
      const secondTicket = await buyDiverted();
      await secondTicket.getByRole("button", { name: copy["change.heading"], exact: true }).click();
      await secondTicket.getByRole("combobox", { name: copy["aftercare.reason"] }).click();
      await page.getByRole("option", { name: /10:36/ }).click();
      await secondTicket.getByLabel(copy["change.date"]).fill(dayAfter(OTHER_WEEKS[0]!));
      await secondTicket.getByRole("button", { name: copy["change.find"], exact: true }).click();
      const changeQuoteReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/change/quote");
      await secondTicket.getByRole("button", { name: copy["change.check"], exact: true }).click();
      expect((await changeQuoteReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await secondTicket.getByText(copy["aftercare.noFee"]).waitFor();
      await secondTicket.getByText(copy["change.youPay"], { exact: true }).waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      const changeExecReq = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/tickets/change");
      await secondTicket.getByRole("button", { name: new RegExp(`^${until(copy["change.button"])}£`) }).click();
      expect((await changeExecReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      const articles = main(page).getByRole("article");
      await articles.nth(1).getByText(copy["wallet.changed"]).waitFor();
      await articles.first().getByText(copy["wallet.replaces"]).waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: crosses Chromium OfferCard, open-gbr-web, open-gbr-gateway, open-gbr-accounts, open-gbr-chat, open-gbr-darwin-ingest, and open-gbr-tis to settle a diverted concierge Delay Repay claim.
  test(
    "concierge offers and settles Delay Repay for a diverted PAD to BGN ticket whose train ran from EUS",
    async () => {
      const copy = DICTIONARIES["en-GB"];
      const origin = `http://localhost:${new URL(topology.url).port}`;
      const context = await browser!.newContext({
        ...SCREENS.desktop,
        reducedMotion: "reduce",
        extraHTTPHeaders: newcomer(),
      });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), "en-GB");
      const page = await watched(context);
      await addDevice(context, page);

      // Sign in with a virtual passkey so tickets save to the passenger vault read by open-gbr-gateway.
      await page.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: copy["account.create"], exact: true }).click();
      await main(page).getByRole("heading", { name: copy["account.signedIn"], exact: true }).waitFor();

      // Buy the diverted PAD -> BGN ticket whose train leaves from Euston at 10:36.
      await page.goto(`${origin}/results?${SEARCH}&time=08:00&type=single`, { waitUntil: "networkidle" });
      await main(page).getByRole("link", { name: copy["results.continue"] }).first().click();
      await main(page).getByRole("heading", { level: 1, name: copy["checkout.heading"] }).waitFor();
      const imported = page.waitForResponse((res) => res.url().endsWith("/api/account/tickets/import") && res.status() === 200);
      await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
      const dialog = page.getByRole("dialog", { name: copy["demo.modalTitle"] });
      await dialog.getByRole("button", { name: copy["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await imported;

      // Open the concierge drawer and ask for Delay Repay on the diverted EUS -> BGN train.
      await page.getByRole("button", { name: copy["chat.help"], exact: true }).click();
      const sheet = page.getByRole("dialog", { name: copy["chat.title"] });
      await sheet.waitFor();
      await settled(page);
      const composer = sheet.getByRole("textbox", { name: copy["chat.message"] });
      await composer.fill("My train from London Euston to Bridgend was delayed, can I claim Delay Repay?");
      await sheet.getByRole("button", { name: copy["chat.send"] }).click();

      const offer = sheet.locator('[data-offer="rail:delay_repay"]').first();
      await offer.getByText(/10:36, 35 min late/).waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);

      const claimReq = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/tickets/delay-repay");
      await offer.getByRole("button", { name: copy["chat.sign.claimButton"] }).click();
      expect((await claimReq).postDataJSON()).toMatchObject({
        from: "PAD",
        to: "BGN",
        boardAt: "EUS",
        leg: "outward",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await offer.getByText(/^Paid £[\d.]+/).waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: crosses Chromium OfferCard, open-gbr-web, open-gbr-gateway, open-gbr-accounts, open-gbr-chat, open-gbr-darwin-ingest, open-gbr-journey, and open-gbr-tis to settle diverted concierge disruption refund and fee-waived change offers with £0 admin fee.
  test(
    "concierge offers and settles a disruption refund and fee-waived change for diverted PAD to BGN Advance tickets",
    async () => {
      const copy = DICTIONARIES["en-GB"];
      const origin = `http://localhost:${new URL(topology.url).port}`;
      const context = await browser!.newContext({
        ...SCREENS.desktop,
        reducedMotion: "reduce",
        extraHTTPHeaders: newcomer(),
      });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), "en-GB");
      const page = await watched(context);
      await addDevice(context, page);

      // Sign in with a virtual passkey so tickets save to the passenger vault read by open-gbr-gateway.
      await page.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: copy["account.create"], exact: true }).click();
      await main(page).getByRole("heading", { name: copy["account.signedIn"], exact: true }).waitFor();

      const buyDiverted = async () => {
        await page.goto(`${origin}/results?${SEARCH}&time=08:00&type=single`, { waitUntil: "networkidle" });
        await main(page).getByRole("link", { name: copy["results.continue"] }).first().click();
        await main(page).getByRole("heading", { level: 1, name: copy["checkout.heading"] }).waitFor();
        const imported = page.waitForResponse((res) => res.url().endsWith("/api/account/tickets/import") && res.status() === 200);
        await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
        const dialog = page.getByRole("dialog", { name: copy["demo.modalTitle"] });
        await dialog.getByRole("button", { name: copy["demo.confirm"] }).click();
        await page.waitForURL("**/tickets");
        await imported;
      };

      // 1. Disruption refund on a diverted PAD -> BGN Advance ticket via concierge OfferCard.
      await buyDiverted();
      await page.getByRole("button", { name: copy["chat.help"], exact: true }).click();
      const sheet = page.getByRole("dialog", { name: copy["chat.title"] });
      await sheet.waitFor();
      await settled(page);
      const composer = sheet.getByRole("textbox", { name: copy["chat.message"] });
      await composer.fill("My train from London Euston to Bridgend is disrupted, refund my ticket");
      await sheet.getByRole("button", { name: copy["chat.send"] }).click();

      const refundOffer = sheet.locator('[data-offer="rail:ticket_refund"]').first();
      await refundOffer.waitFor();
      await sheet.getByText(copy["aftercare.noFee"]).first().waitFor();
      await refundOffer.getByText("£0.00").waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);

      const refundReq = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/tickets/refund");
      await refundOffer.getByRole("button", { name: new RegExp(`^${until(copy["chat.sign.refundButton"])}£`) }).click();
      expect((await refundReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await refundOffer.getByText(/^Ticket [A-Z0-9]{11} refunded \(£[\d.]+\)\.$/).waitFor();

      // 2. Fee-waived disruption change on a second diverted PAD -> BGN Advance ticket via concierge OfferCard.
      await buyDiverted();
      await page.getByRole("button", { name: copy["chat.help"], exact: true }).click();
      await sheet.waitFor();
      await settled(page);
      const changeDate = dayAfter(OTHER_WEEKS[0]!);
      await composer.fill(`My train from London Euston to Bridgend was delayed, change my ticket to ${changeDate}`);
      await sheet.getByRole("button", { name: copy["chat.send"] }).click();

      const changeOffer = sheet.locator('[data-offer="rail:ticket_change"]').first();
      await changeOffer.waitFor();
      await changeOffer.getByText("£0.00").first().waitFor();
      expect(await defectsBySkin(page)).toEqual(CLEAN);

      const changeReq = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/tickets/change");
      await changeOffer.getByRole("button", { name: new RegExp(`^${until(copy["chat.sign.changeButton"])}£`) }).click();
      expect((await changeReq).postDataJSON()).toMatchObject({
        boardAt: "EUS",
        serviceId: "DIVERTED_EUS_BGN_1036",
      });
      await changeOffer.getByText(/^Ticket [A-Z0-9]{11} changed to [A-Z0-9]{11}\.$/).waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
