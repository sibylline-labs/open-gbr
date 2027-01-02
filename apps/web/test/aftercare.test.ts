/** Refunding and changing a ticket from the wallet, in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { addDevice, ALL_CLEAN, defectsByWidth, dismissBackfill, holdReply, launchBrowser, leave, listen, listenForActs, signInElsewhere, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 120_000;
/** `UI_DESK=1` runs the journey at a desk's width, for filming. */
const SCREEN = process.env.UI_DESK
  ? ({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" } as const)
  : ({ viewport: { width: 375, height: 812 }, hasTouch: true, reducedMotion: "reduce" } as const);
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/**
 * Days until the first Saturday at least a week off. The seed timetable runs Monday to Friday, so a weekend is sold from
 * the modelled network on any date, and there the cheapest ticket is an Advance, which a late train it was not for does
 * not refund. Travelling on a day counted from today would sell different tickets on different weekdays.
 */
const SATURDAY = 7 + ((6 - new Date(Date.now() + 7 * 86_400_000).getUTCDay() + 7) % 7);

const browser = await launchBrowser();
let topology: TopologyHandle;

const main = (page: Page) => page.getByRole("main");
/** The words of a phrase before its first blank. */
const until = (text: string) => text.split("{")[0]!;
/** Filming skips the sweeps: resizing the page between frames changes what the next frame shows. */
const sweep = async (page: Page) => (process.env.UI_FRAMES ? ALL_CLEAN : defectsByWidth(page));

describe.skipIf(browser === null)("refunding and changing a ticket in the wallet", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const [locale, type] of [["en-GB", "open_return"], ["cy-GB", "single"]] as const) {
    const T = DICTIONARIES[locale];

    // admits: integration: quote, signature, ledger, wallet storage and focus after the pressed button goes only join up in a browser over all the Workers.
    test(
      `a passenger changes one ticket and refunds another, in ${locale}`,
      async () => {
        const context = await browser!.newContext(SCREEN);
        await dismissBackfill(context);
        await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
        context.setDefaultTimeout(15_000);
        const page = await watched(context);
        const noise = listen(page);
        const tickets = main(page).getByRole("article");
        const press = (name: string | RegExp) => tickets.first().getByRole("button", typeof name === "string" ? { name, exact: true } : { name }).click();

        await page.goto(`${topology.url}/results?from=PAD&to=CDF&date=${inDays(SATURDAY)}&time=10:00&adults=1&children=0&type=${type}`);
        // The cheapest single is an Advance, so the passenger takes the off-peak one. A return has no Advance.
        if (type === "single") {
          const offPeak = T["results.chooseFare"].replace("{band}", T["fare.offPeak"]).replace("{travelClass}", T["fare.standard"]);
          await main(page).getByRole("button", { name: new RegExp(`^${until(offPeak.replace("{amount}", "{"))}£`) }).click();
          await page.waitForURL(/[?&]fare=/);
        }
        await main(page).getByRole("link", { name: T["results.continue"] }).click();
        await main(page).getByRole("button", { name: T["checkout.test"] }).click();
        await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
        await page.waitForURL("**/tickets");
        await tickets.first().waitFor();

        // A change: find a train on another day, see the cost, sign, and hold the new ticket above the old one.
        await press(T["change.heading"]);
        await tickets.first().getByLabel(T["change.date"]).fill(inDays(SATURDAY + 1));
        await press(T["change.find"]);
        await press(T["change.check"]);
        await tickets.first().getByText(T["change.youPay"], { exact: true }).waitFor();
        expect(await sweep(page)).toEqual(ALL_CLEAN);
        // Another answer takes the quote, and the button that signs for it, away.
        const signs = tickets.first().getByRole("button", { name: new RegExp(`^${until(T["change.button"])}£`) });
        expect(await signs.count()).toBe(1);
        await press(T["change.find"]);
        expect(await signs.count()).toBe(0);
        await press(T["change.check"]);
        await signs.click();
        await tickets.nth(1).getByText(T["wallet.changed"]).waitFor();
        expect(await tickets.count()).toBe(2);
        await tickets.first().getByText(T["wallet.replaces"]).waitFor();
        expect(await tickets.first().locator("h2:focus").count()).toBe(1);
        expect(await tickets.nth(1).getByRole("button").count()).toBe(0);

        // The ticket the change gave is a real one: it is refunded in its turn.
        await press(T["refund.heading"]);
        if (locale === "en-GB") await tickets.first().getByRole("checkbox", { name: T["refund.outwardUsed"] }).click();
        // Their train let them down, by the sample board's account, so there is no fee.
        await tickets.first().getByRole("combobox", { name: T["aftercare.reason"] }).click();
        await page.getByRole("option").nth(1).click();
        await press(T["refund.check"]);
        await tickets.first().getByText(T["aftercare.noFee"]).waitFor();
        await tickets.first().getByText(T["refund.youGet"], { exact: true }).waitFor();
        expect(await sweep(page)).toEqual(ALL_CLEAN);
        await press(new RegExp(`^${until(T["refund.button"])}£`));
        await tickets.first().getByText(until(T["wallet.refundedAmount"])).waitFor();
        expect(await sweep(page)).toEqual(ALL_CLEAN);

        // Both stay ended after a reload.
        await page.reload();
        await tickets.nth(1).getByText(T["wallet.changed"]).waitFor();
        expect(await tickets.getByRole("button").count()).toBe(0);
        expect(noise).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: the BroadcastChannel session bump, vault signer lookup, refusal layout and WebAuthn prompt meet only in a browser over the built Workers.
  test.each(["checkout", "refund", "change", "claim"] as const)(
    "a held signers reply during %s after another tab switches passenger opens no prompt and says why",
    async (flow) => {
      const T = DICTIONARIES["en-GB"];
      const origin = `http://localhost:${new URL(topology.url).port}`;
      const context = await browser!.newContext(SCREEN);
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), "en-GB");
      context.setDefaultTimeout(15_000);
      const page = await watched(context);

      await page.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await addDevice(context, page);
      await main(page).getByRole("button", { name: T["account.create"], exact: true }).click();
      await main(page).getByRole("heading", { name: T["account.signedIn"], exact: true }).waitFor();

      await page.goto(`${origin}/results?from=PAD&to=CDF&date=${inDays(SATURDAY)}&time=10:00&adults=1&children=0&type=single`, { waitUntil: "networkidle" });
      const offPeak = T["results.chooseFare"].replace("{band}", T["fare.offPeak"]).replace("{travelClass}", T["fare.standard"]);
      await main(page).getByRole("button", { name: new RegExp(`^${until(offPeak.replace("{amount}", "{"))}£`) }).click();
      await page.waitForURL(/[?&]fare=/);
      await main(page).getByRole("link", { name: T["results.continue"] }).click();
      await main(page).getByRole("button", { name: T["checkout.vault"] }).click();

      let held: Awaited<ReturnType<typeof holdReply>>;
      let scope = main(page);
      if (flow === "checkout") {
        held = await holdReply(page, "**/api/account/signers", "GET");
        await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
      } else {
        await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
        await page.waitForURL("**/tickets");
        const ticket = main(page).getByRole("article").first();
        await ticket.waitFor();
        scope = ticket;
        if (flow === "refund") {
          await ticket.getByRole("button", { name: T["refund.heading"], exact: true }).click();
          await ticket.getByRole("button", { name: T["refund.check"], exact: true }).click();
          await ticket.getByText(T["refund.youGet"], { exact: true }).waitFor();
          held = await holdReply(page, "**/api/account/signers", "GET");
          await ticket.getByRole("button", { name: new RegExp(`^${until(T["refund.button"])}£`) }).click();
        } else if (flow === "change") {
          await ticket.getByRole("button", { name: T["change.heading"], exact: true }).click();
          await ticket.getByLabel(T["change.date"]).fill(inDays(SATURDAY + 1));
          await ticket.getByRole("button", { name: T["change.find"], exact: true }).click();
          await ticket.getByRole("button", { name: T["change.check"], exact: true }).click();
          await ticket.getByText(T["change.youPay"], { exact: true }).waitFor();
          held = await holdReply(page, "**/api/account/signers", "GET");
          await ticket.getByRole("button", { name: new RegExp(`^${until(T["change.button"])}£`) }).click();
        } else {
          await ticket.getByRole("button", { name: T["claim.heading"], exact: true }).click();
          const claimBtn = ticket.getByRole("button", { name: /^Claim £/ }).first();
          await claimBtn.waitFor();
          held = await holdReply(page, "**/api/account/signers", "GET");
          await claimBtn.click();
        }
      }
      await held.asked;

      await signInElsewhere(page, { signOutFirst: true });
      await page.waitForLoadState("networkidle");
      const acts = await listenForActs(page);
      await held.release();
      await scope.getByRole("alert").filter({ hasText: T["refusal.session_changed"] }).waitFor();
      expect(acts).toEqual([]);
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
