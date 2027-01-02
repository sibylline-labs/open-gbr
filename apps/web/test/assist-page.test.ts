/** Passenger Assist on a ticket, in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import { outwardTrains } from "../src/lib/assist.ts";
import { londonNow, shiftTime } from "../src/lib/journey-search.ts";
import { operatorName, RAIL_REPLACEMENT } from "../src/lib/operators.ts";
import type { StoredTrip, WalletTicket } from "../src/lib/pwa-wallet.ts";
import { addDevice, ALL_CLEAN, defectsByWidth, dismissBackfill, handOver, holdReply, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 120_000;
const WALLET = "open-gbr:offline-tickets:v1";
const SEARCH = "from=PAD&to=CDF&date=2027-01-12&time=09:00";

const browser = await launchBrowser();
let topology: TopologyHandle;

const base = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");

async function open(locale: Locale) {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(15_000);
  const page = await watched(context);
  return { context, page, noise: listen(page) };
}

async function signIn(page: Page, locale: Locale, email: string) {
  const text = DICTIONARIES[locale];
  await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
  await page.getByLabel(text["account.email"]).fill(email);
  await main(page).getByRole("button", { name: text["account.sendCode"], exact: true }).click();
  const note = main(page).getByText(text["account.codeNoteDev"].split("{code}")[0]!);
  await page.getByLabel(text["account.code"]).fill(/\d{6}/.exec(await note.innerText())![0]);
  await main(page).getByRole("button", { name: text["account.useCode"], exact: true }).click();
  await main(page).getByRole("button", { name: text["account.signOut"], exact: true }).waitFor();
}

/** Waits for something the page does out of sight, such as a request that reaches a held route. */
async function until(happened: () => boolean) {
  for (let tries = 0; !happened(); tries += 1) {
    if (tries > 200) throw new Error("timed out waiting for the held requests");
    await Bun.sleep(25);
  }
}

async function buy(page: Page, locale: Locale, type: "single" | "open_return") {
  const text = DICTIONARIES[locale];
  await page.goto(`${base()}/results?${SEARCH}&type=${type}`);
  await main(page).getByRole("link", { name: text["results.continue"] }).click();
  await main(page).getByRole("button", { name: text["checkout.test"] }).click();
  await page.getByRole("dialog", { name: text["demo.modalTitle"] }).getByRole("button", { name: text["demo.confirm"] }).click();
  await page.waitForURL("**/tickets");
  await main(page).getByRole("article").first().waitFor();
}

/** Opens the panel, or both of them on a return ticket. */
async function unfold(page: Page, locale: Locale) {
  const panels = main(page).getByRole("button", { name: DICTIONARIES[locale]["assist.heading"] });
  await panels.first().waitFor();
  for (const panel of await panels.all()) await panel.click();
}

// admits: algorithmic: a rail-replacement bus is listed with its company's name and a suffix, and the company still has to be asked.
test("asks the company that runs a rail-replacement bus", () => {
  const leg = { departureTime: "09:30", tocName: `${operatorName("GW")}${RAIL_REPLACEMENT}`, fromName: "a", toName: "b", fromCrs: "PAD", toCrs: "CDF", arrivalTime: "11:30" };
  const trip = { from: "PAD", to: "CDF", departure: "09:30", legs: [leg] } as unknown as StoredTrip;
  expect(outwardTrains(trip)).toEqual([{ from: "PAD", to: "CDF", operator: "GW", departs: "09:30" }]);
});

describe.skipIf(browser === null)("Passenger Assist in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: saved needs, their consent, the ticket's barcode, the ledger's alarm and the companies' answers meet only across the page and five Workers.
  test(
    "fills the form from saved needs, and follows a request from asking to cancelling",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await page.getByLabel(text["account.email"]).fill("assist@example.com");
      await main(page).getByRole("button", { name: text["account.sendCode"], exact: true }).click();
      const note = main(page).getByText(text["account.codeNoteDev"].split("{code}")[0]!);
      await page.getByLabel(text["account.code"]).fill(/\d{6}/.exec(await note.innerText())![0]);
      await main(page).getByRole("button", { name: text["account.useCode"], exact: true }).click();
      const saved = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      await saved.getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true }).click();
      await saved.getByLabel(text["saved.assist.notes"]).fill("x".repeat(300));
      await saved.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true }).click();
      await saved.getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await saved.getByText(text["saved.assist.saved"]).waitFor();

      await buy(page, locale, "open_return");
      await unfold(page, locale);
      const [outward, back] = [main(page).locator("form").nth(0), main(page).locator("form").nth(1)];
      await outward.getByText(text["assist.prefilled"]).waitFor();
      await outward.getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true, checked: true }).waitFor();
      // A saved note can be longer than staff are sent. It is never cut without saying so.
      await outward.getByText(text["assist.notesTooLong"].replace("{count}", "300").replace("{max}", "280")).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await page.setViewportSize({ width: 1280, height: 840 });
      await outward.getByLabel(text["saved.assist.notes"]).fill("Meet me at the barrier");
      await outward.getByRole("button", { name: text["assist.send"], exact: true }).click();
      await main(page).getByText(text["assist.confirmed"]).waitFor();

      await back.getByLabel(text["saved.assist.notes"]).fill("");
      await back.getByRole("button", { name: text["assist.send"], exact: true }).click();
      await back.getByText(text["assist.returnNeeded"]).waitFor();
      expect(await back.getByLabel(text["assist.returnDate"]).getAttribute("aria-invalid")).toBe("true");
      await back.getByLabel(text["assist.returnDate"]).fill("2027-01-14");
      await back.getByLabel(text["assist.returnTime"]).fill("17:30");
      await back.getByRole("button", { name: text["assist.send"], exact: true }).click();
      await back.getByRole("button", { name: text["assist.change"], exact: true }).waitFor();

      // What was asked for is still there after a reload, and can be changed and cancelled.
      await page.reload({ waitUntil: "networkidle" });
      await unfold(page, locale);
      expect(await outward.getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Meet me at the barrier");
      await outward.getByRole("checkbox", { name: text["saved.assist.wheelchair"], exact: true }).click();
      await outward.getByRole("button", { name: text["assist.change"], exact: true }).click();
      await main(page).getByText(text["assist.amended"].split("{time}")[0]!).waitFor();
      await main(page).getByText(text["assist.confirmed"]).nth(1).waitFor();
      await outward.getByRole("button", { name: text["assist.cancel"], exact: true }).click();
      await main(page).getByText(text["assist.cancelled"]).waitFor();
      await outward.getByRole("button", { name: text["assist.send"], exact: true }).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the order of a held read against typing and ticking is only seen in a browser over the real Workers, and the notes are health data.
  test(
    "keeps what is typed and ticked while the saved needs are still being read",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await signIn(page, locale, "typing-assist@example.com");
      const saved = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      await saved.getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true }).click();
      await saved.getByLabel(text["saved.assist.notes"]).fill("Kept note");
      await saved.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true }).click();
      await saved.getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await saved.getByText(text["saved.assist.saved"]).waitFor();

      const reads: Array<() => Promise<void>> = [];
      await page.route("**/api/account/assist-profile", (route) => {
        if (route.request().method() === "GET") reads.push(() => route.fallback());
        else void route.fallback();
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await until(() => reads.length > 0);
      const form = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      await form.getByLabel(text["saved.assist.notes"]).fill("Typed while waiting");
      await form.getByRole("checkbox", { name: text["saved.assist.hearing"], exact: true }).click();
      await Promise.all(reads.map((release) => release()));
      // The kept ramp tick shows that the read has landed.
      await form.getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true, checked: true }).waitFor();
      expect(await form.getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Typed while waiting");
      await form.getByRole("checkbox", { name: text["saved.assist.hearing"], exact: true, checked: true }).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the order of a held read against ticking is only seen in a browser over the real Workers.
  test(
    "keeps a ticked auto-claim while the saved Delay Repay choice is still being read",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await signIn(page, locale, "typing-delay@example.com");
      const delay = () => main(page).getByRole("region", { name: text["saved.delay.heading"], exact: true });
      await delay().getByRole("radio", { name: text["live.from30"], exact: true }).click();
      await delay().getByRole("button", { name: text["saved.delay.save"], exact: true }).click();
      await delay().getByText(text["saved.delay.saved"]).waitFor();

      const reads: Array<() => Promise<void>> = [];
      await page.route("**/api/account/delay-repay", (route) => {
        if (route.request().method() === "GET") reads.push(() => route.fallback());
        else void route.fallback();
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await until(() => reads.length > 0);
      await delay().getByRole("checkbox", { name: text["saved.delay.auto"], exact: true }).click();
      await Promise.all(reads.map((release) => release()));
      // The kept 30-minute choice shows that the read has landed.
      await delay().locator('[role="radio"][aria-checked="true"]').getByText(text["live.from30"], { exact: true }).waitFor();
      await delay().getByRole("checkbox", { name: text["saved.delay.auto"], exact: true, checked: true }).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: whether a consent tick survives a first read that answers "nothing kept" is only seen in a browser, and a form still reading must not be saved.
  test(
    "keeps a consent tick while a fresh passenger's saved needs are still being read, and cannot be saved until then",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await page.getByLabel(text["account.email"]).fill("typing-fresh@example.com");
      await main(page).getByRole("button", { name: text["account.sendCode"], exact: true }).click();
      const note = main(page).getByText(text["account.codeNoteDev"].split("{code}")[0]!);
      await page.getByLabel(text["account.code"]).fill(/\d{6}/.exec(await note.innerText())![0]);
      const reads: Array<() => Promise<void>> = [];
      await page.route("**/api/account/assist-profile", (route) => {
        if (route.request().method() === "GET") reads.push(() => route.fallback());
        else void route.fallback();
      });
      await main(page).getByRole("button", { name: text["account.useCode"], exact: true }).click();
      await until(() => reads.length > 0);
      const form = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      await form.getByLabel(text["saved.assist.notes"]).fill("Typed while waiting");
      await form.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true }).click();
      expect(await form.getByRole("button", { name: text["saved.assist.save"], exact: true }).isDisabled()).toBe(true);
      const answered = page.waitForResponse((reply) => reply.url().endsWith("/api/account/assist-profile") && reply.request().method() === "GET");
      await Promise.all(reads.map((release) => release()));
      await (await answered).finished();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
      await form.getByRole("button", { name: text["saved.assist.save"], exact: true }).waitFor();
      expect(await form.getByRole("button", { name: text["saved.assist.save"], exact: true }).isDisabled()).toBe(false);
      expect(await form.getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Typed while waiting");
      await form.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: true }).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: what is typed while a save is on its way is only lost or kept in a browser, and it is health notes.
  test(
    "keeps what is typed while a save is still being sent",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await signIn(page, locale, "typing-saving@example.com");
      const form = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      const writes: Array<() => Promise<void>> = [];
      await page.route("**/api/account/assist-profile", async (route) => {
        if (route.request().method() === "GET") return route.fallback();
        const reply = await route.fetch();
        writes.push(() => route.fulfill({ response: reply }));
      });
      await form.getByLabel(text["saved.assist.notes"]).fill("Part 1");
      await form.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true }).click();
      await form.getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await until(() => writes.length === 1);
      await form.getByLabel(text["saved.assist.notes"]).fill("Part 1 and more typed during the save");
      await form.getByRole("checkbox", { name: text["saved.assist.hearing"], exact: true }).click();
      await writes[0]!();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 250))));
      // It says nothing of being saved while what was typed after sending is not.
      expect(await form.getByText(text["saved.assist.saved"]).count()).toBe(0);
      expect(await form.getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Part 1 and more typed during the save");
      await form.getByRole("checkbox", { name: text["saved.assist.hearing"], exact: true, checked: true }).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a background read that answers after a save or a withdrawal can only be staged in a browser, and what it brings back is health data.
  test(
    "a stale background read does not replace a save or bring back withdrawn needs",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      // Lets the test age what the page has read, so that coming back to the tab asks again.
      await context.addInitScript(() => {
        const real = Date.now.bind(Date);
        Object.assign(window, { skew: 0 });
        Date.now = () => real() + (window as unknown as { skew: number }).skew;
      });
      await signIn(page, locale, "stale-assist@example.com");
      const saved = main(page).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      const delay = main(page).getByRole("region", { name: text["saved.delay.heading"], exact: true });
      const notes = saved.getByLabel(text["saved.assist.notes"]);
      await saved.getByRole("checkbox", { name: text["saved.assist.consent"], exact: true }).click();
      await notes.fill("Old note");
      await saved.getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await saved.getByText(text["saved.assist.saved"]).waitFor();
      await delay.getByRole("button", { name: text["saved.delay.save"], exact: true }).click();
      await delay.getByText(text["saved.delay.saved"]).waitFor();

      // Holds each background read with the answer it had when it was asked, which is what a slow one carries.
      const stale: Array<() => Promise<void>> = [];
      await page.route(/\/api\/account\/(assist-profile|delay-repay)$/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const reply = await route.fetch();
        stale.push(() => route.fulfill({ response: reply }));
      });
      const askAgain = async (held: number) => {
        await page.evaluate(() => {
          (window as unknown as { skew: number }).skew += 3_600_000;
          document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
        });
        await until(() => stale.length >= held);
      };

      await askAgain(2);
      await notes.fill("Newer note");
      await saved.getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await saved.getByText(text["saved.assist.saved"]).waitFor();
      await delay.getByRole("radio", { name: text["live.from30"], exact: true }).click();
      await delay.getByRole("button", { name: text["saved.delay.save"], exact: true }).click();
      await delay.getByText(text["saved.delay.saved"]).waitFor();
      await Promise.all(stale.splice(0).map((release) => release()));
      await page.waitForTimeout(250);
      expect(await notes.inputValue()).toBe("Newer note");
      expect(await delay.locator('[role="radio"][aria-checked="true"]').innerText()).toBe(text["live.from30"]);

      await askAgain(2);
      await saved.getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).click();
      await saved.getByText(text["saved.assist.withdrawn"]).waitFor();
      await Promise.all(stale.splice(0).map((release) => release()));
      await page.waitForTimeout(250);
      expect(await notes.inputValue()).toBe("");
      expect(await saved.getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).count()).toBe(0);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: another tab withdrawing consent inside the 60s read window is only seen across two real tabs and the vault's refusal, and the notes are health data.
  test(
    "shows the unconsented state, keeps the typed notes, and saves again after another tab withdrew consent",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      await signIn(page, locale, "withdrawn-elsewhere@example.com");
      const form = (tab: Page) => main(tab).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      const consent = form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true });
      await form(page).getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true }).click();
      await consent.click();
      await form(page).getByLabel(text["saved.assist.notes"]).fill("First note");
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await form(page).getByText(text["saved.assist.saved"]).waitFor();

      // The second tab shares the session cookie, and withdraws what the first still believes is kept.
      const other = await context.newPage();
      await other.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await form(other).getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).click();
      await form(other).getByText(text["saved.assist.withdrawn"]).waitFor();
      await other.close();

      // Untick and re-tick so consent is held as an explicit local edit before the refused save.
      await consent.click();
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: false }).waitFor();
      await consent.click();
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: true }).waitFor();

      const held = await holdReply(page, "**/api/account/assist-profile", "PUT");
      await form(page).getByLabel(text["saved.assist.notes"]).fill("Second note");
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await held.asked;
      await form(page).getByLabel(text["saved.assist.notes"]).fill("Second note plus in-flight edit");
      await held.release();

      await form(page).getByText(text["saved.assist.consentNeeded"]).waitFor();
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: false }).waitFor();
      await form(page).getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true, checked: true }).waitFor();
      expect(await form(page).getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Second note plus in-flight edit");
      expect(await form(page).getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).count()).toBe(0);

      await consent.click();
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await form(page).getByText(text["saved.assist.saved"]).waitFor();
      expect(await form(page).getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Second note plus in-flight edit");
      await form(page).getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true, checked: true }).waitFor();
      // What was kept is the second note and unedited ramp tick: a reload reads them back from the vault.
      await page.reload({ waitUntil: "networkidle" });
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: true }).waitFor();
      await form(page).getByRole("checkbox", { name: text["saved.assist.ramp"], exact: true, checked: true }).waitFor();
      expect(await form(page).getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Second note plus in-flight edit");
      expect(noise.filter((line) => !line.includes("409"))).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a late 409 consent_required reply held across BroadcastChannel account switch reaches the shared query cache only in a browser, and overwriting it clears the next passenger's health notes.
  test(
    "drops a late consent_required refusal that arrives after another tab switches passenger",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      const device = await addDevice(context, page);
      await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: text["account.create"], exact: true }).click();
      await main(page).getByRole("button", { name: text["account.signOut"], exact: true }).waitFor();

      const form = (tab: Page) => main(tab).getByRole("region", { name: text["saved.assist.heading"], exact: true });
      const consent = form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true });
      await consent.click();
      await form(page).getByLabel(text["saved.assist.notes"]).fill("Passenger A note");
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await form(page).getByText(text["saved.assist.saved"]).waitFor();

      // Another tab withdraws consent, leaving this tab holding a stale profile.
      const other = await context.newPage();
      await other.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await form(other).getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).click();
      await form(other).getByText(text["saved.assist.withdrawn"]).waitFor();
      await other.close();

      const held = await holdReply(page, "**/api/account/assist-profile", "PUT");
      await form(page).getByLabel(text["saved.assist.notes"]).fill("Passenger A edit");
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await held.asked;

      // Switch to a second passenger before passenger A's 409 consent_required arrives.
      await device.swap();
      await handOver(page);
      await main(page).getByRole("button", { name: text["account.signOut"], exact: true }).waitFor();
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: false }).waitFor();
      await consent.click();
      await form(page).getByLabel(text["saved.assist.notes"]).fill("Passenger B note");
      await form(page).getByRole("button", { name: text["saved.assist.save"], exact: true }).click();
      await form(page).getByText(text["saved.assist.saved"]).waitFor();

      await held.release();
      expect(await form(page).getByLabel(text["saved.assist.notes"]).inputValue()).toBe("Passenger B note");
      await form(page).getByRole("checkbox", { name: text["saved.assist.consent"], exact: true, checked: true }).waitFor();
      expect(await form(page).getByRole("button", { name: text["saved.assist.withdraw"], exact: true }).count()).toBe(1);
      expect(noise.filter((line) => !line.includes("409"))).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a reply held across sign-out reaches the page's query cache only in a browser, and it carries health notes.
  test(
    "a request that answers after sign-out in another tab is not shown to the next passenger",
    async () => {
      const locale = "en-GB";
      const text = DICTIONARIES[locale];
      const note = "Only for the passenger who left";
      const { context, page, noise } = await open(locale);
      await signIn(page, locale, "leaver-assist@example.com");
      await buy(page, locale, "single");
      await unfold(page, locale);

      const writes: Array<() => Promise<void>> = [];
      const reads: Array<() => Promise<void>> = [];
      let signedOut = false;
      await page.route("**/api/assist", async (route) => {
        if (route.request().method() === "POST") {
          const reply = await route.fetch();
          writes.push(() => route.fulfill({ response: reply }));
        } else if (signedOut) reads.push(() => route.fallback());
        else await route.fallback();
      });
      await main(page).getByRole("checkbox", { name: text["saved.assist.visual"], exact: true }).click();
      await main(page).getByLabel(text["saved.assist.notes"]).fill(note);
      await main(page).getByRole("button", { name: text["assist.send"], exact: true }).click();
      await until(() => writes.length === 1);

      const other = await context.newPage();
      await other.goto(`${base()}/account`, { waitUntil: "networkidle" });
      signedOut = true;
      await main(other).getByRole("button", { name: text["account.signOut"], exact: true }).click();
      // This tab has heard once it asks again.
      await main(page).getByText(text["wallet.signInLink"]).first().waitFor();
      await until(() => reads.length > 0);
      await writes[0]!();
      await page.waitForTimeout(250);
      await unfold(page, locale);
      expect(await main(page).innerText()).not.toContain(note);
      expect(await main(page).getByLabel(text["saved.assist.notes"]).count()).toBe(0);
      await Promise.all(reads.map((release) => release()));
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the page is the only place a passenger learns that nobody answered, and it has to say so in both languages and every skin.
  test.each(["en-GB", "cy-GB"] as const)(
    "tells a guest in %s that they can turn up and go when nobody answers",
    async (locale) => {
      const text = DICTIONARIES[locale];
      const { context, page, noise } = await open(locale);
      const now = londonNow();
      const departs = shiftTime(now.time, 30);
      // Sold for today, so that the train is too close for anyone to have two hours' notice.
      await page.route("**/api/tickets/issue", (route) =>
        route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), date: now.date }) }),
      );
      await buy(page, locale, "single");
      await page.evaluate(
        ([key, date, departure]) => {
          const [ticket] = JSON.parse(localStorage.getItem(key!)!) as WalletTicket[];
          // The wallet of someone who bought before it kept the trains, which leaves no company to ask.
          const { legs: _legs, ...trip } = ticket!.trip!;
          localStorage.setItem(key!, JSON.stringify([{ ...ticket, trip: { ...trip, date, departure } }]));
        },
        [WALLET, now.date, departs],
      );
      await page.goto(`${base()}/tickets`, { waitUntil: "networkidle" });
      await unfold(page, locale);
      const send = main(page).getByRole("button", { name: text["assist.send"], exact: true });
      await send.click();
      await main(page).getByText(text["assist.nothing"], { exact: true }).waitFor();
      await main(page).getByRole("checkbox", { name: text["saved.assist.visual"], exact: true }).click();
      await send.click();
      await main(page).getByRole("region", { name: text["assist.turnUpHeading"], exact: true }).waitFor();
      await main(page).getByText(text["assist.pending_timeout"], { exact: true }).waitFor();
      await main(page).getByRole("list", { name: text["assist.asked"], exact: true }).getByText(text["saved.assist.visual"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await main(page).getByRole("button", { name: text["assist.cancel"], exact: true }).click();
      await main(page).getByText(text["assist.cancelled"]).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
