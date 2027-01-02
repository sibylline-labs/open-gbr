/** A passenger's saved Railcards, commutes, needs and data rights in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Locator, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import type { SkinName } from "../src/lib/sibylline-skin-names.ts";
import { CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 90_000;
const WIDTHS = { 375: 812, 768: 1024, 1280: 840 } as const;
const SESSION = "__Host-open-gbr-session";

const browser = await launchBrowser();
let topology: TopologyHandle;

const base = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");
const region = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });

async function open(path: string, locale: Locale = "en-GB") {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce", acceptDownloads: true, extraHTTPHeaders: newcomer() });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  const page = await watched(context);
  const noise = listen(page);
  await page.goto(`${base()}${path}`, { waitUntil: "networkidle" });
  return { context, page, noise };
}

/** Signs in with an emailed code, which a local Worker hands back on the page. */
async function signIn(page: Page, locale: Locale, email: string) {
  const text = DICTIONARIES[locale];
  await page.getByLabel(text["account.email"]).fill(email);
  await main(page).getByRole("button", { name: text["account.sendCode"], exact: true }).click();
  const note = main(page).getByText(text["account.codeNoteDev"].split("{code}")[0]!);
  const code = /\d{6}/.exec(await note.innerText())![0];
  await page.getByLabel(text["account.code"]).fill(code);
  await main(page).getByRole("button", { name: text["account.useCode"], exact: true }).click();
  await main(page).getByRole("heading", { name: text["account.signedIn"], exact: true }).waitFor();
}

/** Waits for the needs form to load on a page that `act` signs in, since loading clears what was typed before it. */
async function needsLoaded(page: Page, act: () => Promise<void>) {
  const read = page.waitForResponse((reply) => reply.url().endsWith("/api/account/assist-profile") && reply.request().method() === "GET");
  await act();
  await (await read).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
}
const arrive = (page: Page, email: string) => needsLoaded(page, () => signIn(page, "en-GB", email));

/** Waits for something the page does out of sight, such as a request that reaches a held route. */
async function until(done: () => boolean) {
  for (let tries = 0; !done(); tries++) {
    if (tries > 200) throw new Error("timed out waiting for the held requests");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Keeps the replies to some of a page's requests back. The service has acted on each one; only the page has not heard. */
async function holdReplies(page: Page, method: string, path: string) {
  const held: Array<() => Promise<void>> = [];
  await page.route(`**/api/account/${path}`, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    const reply = await route.fetch();
    // A refusal changes nothing for anyone, so holding one would prove nothing.
    expect(reply.ok()).toBe(true);
    held.push(() => route.fulfill({ response: reply }));
  });
  return held;
}

type Ending = "in this tab" | "in another tab" | "in another tab that cannot say so";

/** One passenger signs out and another signs in, in the page itself or in another tab of the same browser. */
async function handOver(page: Page, email: string, ending: Ending) {
  const tab = ending === "in this tab" ? page : await page.context().newPage();
  if (ending === "in another tab that cannot say so") {
    await tab.addInitScript(() => {
      BroadcastChannel.prototype.postMessage = () => {};
    });
  }
  if (tab !== page) await tab.goto(`${base()}/account`, { waitUntil: "networkidle" });
  await main(tab).getByRole("button", { name: EN["account.signOut"], exact: true }).click();
  await main(tab).getByRole("heading", { name: EN["account.signIn"], exact: true }).waitFor();
  await arrive(tab, email);
  if (tab !== page) await tab.close();
}

async function sendRailcard(page: Page, code: "DIS" | "YNG") {
  const railcards = region(page, EN["saved.railcards.heading"]);
  await railcards.getByRole("combobox", { name: EN["search.railcardLabel"], exact: true }).click();
  await page.getByRole("option", { name: EN[`railcard.${code}`], exact: true }).click();
  await railcards.getByLabel(EN["saved.railcards.label"], { exact: true }).fill(`My ${code}`);
  await railcards.getByRole("button", { name: EN["saved.railcards.save"], exact: true }).click();
  return railcards.getByText(EN["saved.railcards.saved"]);
}
const addRailcard = async (page: Page, code: "DIS" | "YNG") => (await sendRailcard(page, code)).waitFor();

async function fillNeeds(page: Page, notes: string) {
  const assist = region(page, EN["saved.assist.heading"]);
  await assist.getByLabel(EN["saved.assist.notes"]).fill(notes);
  await assist.getByRole("checkbox", { name: EN["saved.assist.consent"], exact: true }).click();
  await assist.getByRole("button", { name: EN["saved.assist.save"], exact: true }).click();
}
const needsNotes = (page: Page) => region(page, EN["saved.assist.heading"]).getByLabel(EN["saved.assist.notes"]).inputValue();

/** A passenger who already keeps their needs in the vault, saved on a browser of their own. */
async function passengerWithNeeds(email: string, notes: string) {
  const { context, page } = await open("/account");
  await arrive(page, email);
  await fillNeeds(page, notes);
  await region(page, EN["saved.assist.heading"]).getByText(EN["saved.assist.saved"]).waitFor();
  await leave(context);
}

async function pick(page: Page, field: Locator, query: string) {
  await field.click();
  const typed = page.locator("input:focus");
  await typed.fill(query);
  await typed.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "hidden" }).catch(() => {});
}

async function defectsByWidth(page: Page): Promise<Record<string, Record<SkinName, string[]>>> {
  const found: Record<string, Record<SkinName, string[]>> = {};
  for (const [width, height] of Object.entries(WIDTHS)) {
    await page.setViewportSize({ width: Number(width), height });
    found[width] = await defectsBySkin(page);
  }
  await page.setViewportSize({ width: 1280, height: 840 });
  return found;
}
const ALL_CLEAN = { 375: CLEAN, 768: CLEAN, 1280: CLEAN };

describe.skipIf(browser === null)("saved travel data in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: a default Railcard, a commute, a consent, a download and an erasure meet only across the page, the cookie and four Workers.
  test(
    "a passenger saves a Railcard, a commute and their needs, searches with them, downloads their data and deletes the account",
    async () => {
      const { context, page, noise } = await open("/account");
      await signIn(page, "en-GB", "saver@example.com");

      const railcards = region(page, EN["saved.railcards.heading"]);
      await railcards.getByRole("combobox", { name: EN["search.railcardLabel"], exact: true }).click();
      await page.getByRole("option", { name: EN["railcard.DIS"], exact: true }).click();
      await railcards.getByRole("button", { name: EN["saved.railcards.save"], exact: true }).click();
      await railcards.getByText(EN["saved.default"], { exact: true }).waitFor();
      await railcards.getByText(EN["saved.railcards.saved"]).waitFor();

      const commutes = region(page, EN["saved.commutes.heading"]);
      await pick(page, commutes.getByRole("combobox", { name: EN["search.fromLabel"], exact: true }), "RDG");
      await pick(page, commutes.getByRole("combobox", { name: EN["search.toLabel"], exact: true }), "PAD");
      await commutes.getByRole("button", { name: EN["saved.commutes.save"], exact: true }).click();
      await commutes.getByText(EN["saved.commutes.saved"]).waitFor();

      const delay = region(page, EN["saved.delay.heading"]);
      await delay.getByRole("radio", { name: EN["live.from30"], exact: true }).click();
      await delay.getByRole("button", { name: EN["saved.delay.save"], exact: true }).click();
      await delay.getByText(EN["saved.delay.saved"]).waitFor();

      // Health data needs its own agreement, and is refused without it.
      const assist = region(page, EN["saved.assist.heading"]);
      await assist.getByRole("checkbox", { name: EN["saved.assist.ramp"], exact: true }).click();
      await assist.getByRole("button", { name: EN["saved.assist.save"], exact: true }).click();
      await assist.getByText(EN["saved.assist.consentNeeded"]).waitFor();
      await assist.getByRole("checkbox", { name: EN["saved.assist.consent"], exact: true }).click();
      await assist.getByLabel(EN["saved.assist.notes"]).fill("Meet me at the barrier");
      await assist.getByRole("button", { name: EN["saved.assist.save"], exact: true }).click();
      await assist.getByText(EN["saved.assist.saved"]).waitFor();

      await page.reload({ waitUntil: "networkidle" });
      await region(page, EN["saved.railcards.heading"]).getByText(EN["saved.default"], { exact: true }).waitFor();
      expect(await region(page, EN["saved.assist.heading"]).getByRole("checkbox", { name: EN["saved.assist.ramp"], exact: true }).getAttribute("aria-checked")).toBe("true");
      expect(await region(page, EN["saved.assist.heading"]).getByLabel(EN["saved.assist.notes"]).inputValue()).toBe("Meet me at the barrier");
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      // The home page offers the commute, and a search from it carries the Railcard.
      await page.goto(base(), { waitUntil: "networkidle" });
      await main(page).getByRole("combobox", { name: EN["search.railcardLabel"], exact: true }).getByText(EN["railcard.DIS"]).waitFor();
      const requested = page.waitForRequest((request) => request.url().includes("railcard=DIS"));
      await main(page).getByRole("button", { name: /Reading/ }).click();
      await requested;
      await main(page).getByText(EN["results.usingSaved"].replace("{card}", EN["railcard.DIS"])).waitFor();

      // Saying no Railcard is respected, and is said in the address.
      await page.goto(`${base()}/results?from=RDG&to=PAD&date=2027-01-12&time=09:00&railcard=none`, { waitUntil: "networkidle" });
      expect(await main(page).getByText(EN["results.usingSaved"].replace("{card}", EN["railcard.DIS"])).count()).toBe(0);

      await page.goto(`${base()}/live`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: /Reading/ }).click();
      await page.waitForURL(/station=RDG/);
      expect(page.url()).toContain("to=PAD");
      await main(page).getByRole("button", { name: EN["live.from30"], exact: true }).or(main(page).getByRole("radio", { name: EN["live.from30"], exact: true })).first().waitFor();

      // The download is the passenger's own data, as a file.
      await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
      const download = page.waitForEvent("download");
      await main(page).getByRole("link", { name: EN["saved.data.export"], exact: true }).click();
      const file = JSON.parse(readFileSync((await (await download).path())!, "utf8")) as Record<string, any>;
      expect(file).toMatchObject({
        account: { email: "saver@example.com" },
        railcards: [{ code: "DIS", isDefault: true }],
        commutes: [{ originCrs: "RDG", destCrs: "PAD" }],
        assistProfile: { rampNeeded: true, notes: "Meet me at the barrier" },
        delayRepay: { scheme: "dr30" },
      });
      expect(JSON.stringify(file)).not.toContain("gbr_");

      // Withdrawing consent deletes the needs.
      await region(page, EN["saved.assist.heading"]).getByRole("button", { name: EN["saved.assist.withdraw"], exact: true }).click();
      await region(page, EN["saved.assist.heading"]).getByText(EN["saved.assist.withdrawn"]).waitFor();

      // Deleting needs a second step, and ends the session for good.
      await region(page, EN["saved.data.heading"]).getByRole("button", { name: EN["saved.data.delete"], exact: true }).click();
      await region(page, EN["saved.data.heading"]).getByRole("button", { name: EN["saved.data.confirm"], exact: true }).click();
      await main(page).getByText(EN["account.deleted"]).waitFor();
      await main(page).getByRole("heading", { name: EN["account.signIn"], exact: true }).waitFor();
      expect((await context.cookies()).map(({ name }) => name)).not.toContain(SESSION);

      // The same address makes a new, empty account.
      await signIn(page, "en-GB", "saver@example.com");
      await region(page, EN["saved.railcards.heading"]).getByText(EN["saved.railcards.none"]).waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: an unnamed Railcard's "Make default" sends its stored empty label to the real service, which refuses an empty label.
  test(
    "a passenger with two unnamed Railcards makes the first one the default",
    async () => {
      const { context, page } = await open("/account");
      await signIn(page, "en-GB", "unnamed@example.com");
      const railcards = region(page, EN["saved.railcards.heading"]);
      for (const code of ["DIS", "YNG"] as const) {
        await railcards.getByRole("combobox", { name: EN["search.railcardLabel"], exact: true }).click();
        await page.getByRole("option", { name: EN[`railcard.${code}`], exact: true }).click();
        await railcards.getByRole("button", { name: EN["saved.railcards.save"], exact: true }).click();
        await railcards.getByText(EN["saved.railcards.saved"]).waitFor();
      }
      // The Railcard saved last took the default; make the first one the default instead.
      const first = railcards.getByRole("button", { name: EN["saved.makeDefaultNamed"].replace("{name}", EN["railcard.DIS"]), exact: true });
      await first.click();
      await first.waitFor({ state: "detached" });
      await railcards.getByRole("button", { name: EN["saved.makeDefaultNamed"].replace("{name}", EN["railcard.YNG"]), exact: true }).waitFor();
      expect(await railcards.getByText(EN["saved.default"], { exact: true }).count()).toBe(1);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a reply held across sign-out reaches the page's query cache only in a browser, and what the next passenger is shown before their own read answers is a rendered state.
  test(
    "a save that answers after sign-out is not shown to the next passenger, in any of the four places",
    async () => {
      const { context, page } = await open("/account");
      await signIn(page, "en-GB", "leaver@example.com");

      const paths = ["railcards", "commutes", "assist-profile", "delay-repay"] as const;
      const writes: Array<() => Promise<void>> = [];
      let holding = true;
      for (const path of paths) {
        await page.route(`**/api/account/${path}`, async (route) => {
          if (!holding || route.request().method() !== "PUT") return route.fallback();
          // The save reaches the service and is kept there; only its reply is held back.
          const reply = await route.fetch();
          writes.push(() => route.fulfill({ response: reply }));
        });
      }

      const railcards = region(page, EN["saved.railcards.heading"]);
      await railcards.getByRole("combobox", { name: EN["search.railcardLabel"], exact: true }).click();
      await page.getByRole("option", { name: EN["railcard.DIS"], exact: true }).click();
      await railcards.getByRole("button", { name: EN["saved.railcards.save"], exact: true }).click();

      const commutes = region(page, EN["saved.commutes.heading"]);
      await pick(page, commutes.getByRole("combobox", { name: EN["search.fromLabel"], exact: true }), "RDG");
      await pick(page, commutes.getByRole("combobox", { name: EN["search.toLabel"], exact: true }), "PAD");
      await commutes.getByRole("button", { name: EN["saved.commutes.save"], exact: true }).click();

      const delay = region(page, EN["saved.delay.heading"]);
      await delay.getByRole("radio", { name: EN["live.from30"], exact: true }).click();
      await delay.getByRole("button", { name: EN["saved.delay.save"], exact: true }).click();

      const assist = region(page, EN["saved.assist.heading"]);
      await assist.getByRole("checkbox", { name: EN["saved.assist.ramp"], exact: true }).click();
      await assist.getByRole("checkbox", { name: EN["saved.assist.consent"], exact: true }).click();
      await assist.getByLabel(EN["saved.assist.notes"]).fill("Meet me at the barrier");
      await assist.getByRole("button", { name: EN["saved.assist.save"], exact: true }).click();

      await until(() => writes.length === paths.length);
      await main(page).getByRole("button", { name: EN["account.signOut"], exact: true }).click();
      await main(page).getByRole("heading", { name: EN["account.signIn"], exact: true }).waitFor();
      holding = false;

      // The next passenger's own reads are held too, so that only what the page already knew can be on show.
      const reads: Array<() => Promise<void>> = [];
      for (const path of paths) {
        await page.route(`**/api/account/${path}`, async (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          reads.push(() => route.fallback());
        });
      }
      await signIn(page, "en-GB", "arrival@example.com");
      await until(() => reads.length === paths.length);
      // Only now do the first passenger's replies get through.
      await Promise.all(writes.map((release) => release()));
      await page.waitForTimeout(250);
      const shown = await main(page).innerText();
      expect(shown).not.toContain(EN["railcard.DIS"]);
      expect(shown).not.toContain("Reading");
      expect(await region(page, EN["saved.assist.heading"]).getByRole("checkbox", { name: EN["saved.assist.ramp"], exact: true }).getAttribute("aria-checked")).toBe("false");
      expect(await region(page, EN["saved.assist.heading"]).getByLabel(EN["saved.assist.notes"]).inputValue()).toBe("");
      expect(await region(page, EN["saved.delay.heading"]).getByRole("radio", { name: EN["live.from30"], exact: true }).getAttribute("aria-checked")).toBe("false");
      await Promise.all(reads.map((release) => release()));
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a removal's reply and a withdrawal's outlive a sign-out only in a browser, and what they do to the next passenger's page is a rendered state.
  test(
    "a removal or a withdrawal that answers after sign-out changes nothing for the next passenger",
    async () => {
      await passengerWithNeeds("arrival-removal@example.com", "Guide dog");
      const { context, page } = await open("/account");
      await arrive(page, "leaver-removal@example.com");
      await addRailcard(page, "DIS");
      await addRailcard(page, "YNG");
      const commutes = region(page, EN["saved.commutes.heading"]);
      for (const [from, to] of [["RDG", "PAD"], ["PAD", "RDG"]] as const) {
        await pick(page, commutes.getByRole("combobox", { name: EN["search.fromLabel"], exact: true }), from);
        await pick(page, commutes.getByRole("combobox", { name: EN["search.toLabel"], exact: true }), to);
        await commutes.getByRole("button", { name: EN["saved.commutes.save"], exact: true }).click();
        await commutes.getByText(EN["saved.commutes.saved"]).waitFor();
      }
      await fillNeeds(page, "Meet me at the barrier");
      const assist = region(page, EN["saved.assist.heading"]);
      await assist.getByText(EN["saved.assist.saved"]).waitFor();

      // Each reply still names what the first passenger has left.
      const held = [
        await holdReplies(page, "DELETE", "railcards/*"),
        await holdReplies(page, "DELETE", "commutes/*"),
        await holdReplies(page, "POST", "consents"),
      ];
      const removeCard = EN["saved.removeNamed"].replace("{name}", EN["railcard.YNG"]);
      await region(page, EN["saved.railcards.heading"]).getByRole("button", { name: removeCard, exact: true }).click();
      await commutes.getByRole("listitem").first().getByRole("button").click();
      await assist.getByRole("button", { name: EN["saved.assist.withdraw"], exact: true }).click();
      await until(() => held.every(({ length }) => length === 1));

      await handOver(page, "arrival-removal@example.com", "in this tab");
      await region(page, EN["saved.railcards.heading"]).getByText(EN["saved.railcards.none"]).waitFor();
      await region(page, EN["saved.commutes.heading"]).getByText(EN["saved.commutes.none"]).waitFor();
      await assist.getByRole("button", { name: EN["saved.assist.withdraw"], exact: true }).waitFor();
      await Promise.all(held.flat().map((release) => release()));
      await page.waitForTimeout(250);
      const shown = await main(page).innerText();
      expect(shown).toContain(EN["saved.railcards.none"]);
      expect(shown).toContain(EN["saved.commutes.none"]);
      expect(await needsNotes(page)).toBe("Guide dog");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: which passenger a second request is sent as is decided by a cookie that other tabs share, so only a browser over the real vaults shows whose needs are overwritten.
  test.each(["in this tab", "in another tab", "in another tab that cannot say so"] as const)(
    "needs whose consent answers after the next passenger signs in %s are never sent",
    async (ending) => {
      const at = ending.replaceAll(" ", "-");
      await passengerWithNeeds(`arrival-consent-${at}@example.com`, "Guide dog");
      const { context, page } = await open("/account");
      await arrive(page, `leaver-consent-${at}@example.com`);
      const sent: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "PUT") sent.push(request.url());
      });
      const held = await holdReplies(page, "POST", "consents");
      await fillNeeds(page, "Meet me at the barrier");
      await until(() => held.length === 1);

      await handOver(page, `arrival-consent-${at}@example.com`, ending);
      await held[0]!();
      // The page finds out who is here now without being touched.
      await main(page).getByText(`arrival-consent-${at}@example.com`).waitFor();
      await page.waitForTimeout(250);
      expect(sent).toEqual([]);
      await page.reload({ waitUntil: "networkidle" });
      expect(await needsNotes(page)).toBe("Guide dog");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: two tabs share a cookie and nothing else, so only a browser with both open shows what one is told of the other's sign-out.
  test.each(["in another tab", "in another tab that cannot say so"] as const)(
    "a save that answers after the next passenger signs in %s is not shown to them",
    async (ending) => {
      const at = ending.replaceAll(" ", "-");
      const { context, page } = await open("/account");
      await arrive(page, `leaver-${at}@example.com`);
      await addRailcard(page, "DIS");
      await addRailcard(page, "YNG");
      const railcards = region(page, EN["saved.railcards.heading"]);
      const typed = railcards.getByLabel(EN["saved.railcards.label"], { exact: true });
      await typed.fill("Half typed");
      const held = await holdReplies(page, "PUT", "railcards");
      await railcards.getByRole("button", { name: EN["saved.makeDefaultNamed"].replace("{name}", EN["railcard.DIS"]), exact: true }).click();
      await until(() => held.length === 1);

      await handOver(page, `arrival-${at}@example.com`, ending);
      // A tab that was not told asks again when the passenger comes back to it.
      if (ending === "in another tab that cannot say so") await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await main(page).getByText(`arrival-${at}@example.com`).waitFor();
      await railcards.getByText(EN["saved.railcards.none"]).waitFor();
      await held[0]!();
      await page.waitForTimeout(250);
      expect(await railcards.innerText()).toContain(EN["saved.railcards.none"]);
      expect(await typed.inputValue()).toBe("");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the page's own idea of who is signed in and the cookie it sends part only when another tab changes the cookie, so only a browser over the real vaults shows whose account a save lands in.
  test(
    "a save from a page that still shows the last passenger is refused, and the page then shows who is signed in",
    async () => {
      const { context, page } = await open("/account");
      await arrive(page, "leaver-stale@example.com");
      await handOver(page, "arrival-stale@example.com", "in another tab that cannot say so");
      await main(page).getByText("leaver-stale@example.com").waitFor();
      // On a phone the form is screens below the top of the page, where what happened is said.
      await page.setViewportSize({ width: 375, height: 812 });
      await sendRailcard(page, "DIS");

      await main(page).getByText(EN["refusal.passenger_changed"]).waitFor();
      await main(page).getByText("arrival-stale@example.com").waitFor();
      await region(page, EN["saved.railcards.heading"]).getByText(EN["saved.railcards.none"]).waitFor();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      // The next save is the new passenger's own, and the notice goes once they move on.
      await addRailcard(page, "YNG");
      await main(page).getByRole("button", { name: EN["account.signOut"], exact: true }).click();
      await main(page).getByText(EN["account.signedOut"]).waitFor();
      expect(await main(page).getByText(EN["refusal.passenger_changed"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a refusal raised on a route that shows no notice leaks onto a later page only when a real router and provider carry it across, which only a browser over the real vaults shows.
  test(
    "a refused save on a page with no notice does not show its refusal on the next page",
    async () => {
      const { context, page } = await open("/account");
      await arrive(page, "leaver-proofs@example.com");
      await page.getByRole("link", { name: EN["nav.proofs"], exact: true }).first().click();
      await page.waitForURL("**/proofs");
      await handOver(page, "arrival-proofs@example.com", "in another tab that cannot say so");
      const refused = page.waitForResponse((reply) => reply.url().endsWith("/api/account/tickets/import"));
      await page.getByRole("button", { name: "Save Offline", exact: true }).click();
      expect((await refused).status()).toBe(409);

      await page.getByRole("link", { name: EN["nav.account"], exact: true }).first().click();
      await page.waitForURL("**/account");
      await main(page).getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();
      expect(await main(page).getByText(EN["refusal.passenger_changed"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a tab asks who is signed in once for each thing it is told, and only a browser with both tabs open shows an answer that comes after a newer one.
  test(
    "an answer about the last session that comes late does not end the next passenger's",
    async () => {
      const { context, page } = await open("/account");
      await arrive(page, "leaver-late@example.com");
      const late: Array<() => Promise<void>> = [];
      await page.route("**/api/account", async (route) => {
        if (late.length > 0) return route.fallback();
        const reply = await route.fetch();
        expect(await reply.json()).toEqual({ account: null });
        // The page may have given up on this one by the time it is let go.
        late.push(() => route.fulfill({ response: reply }).catch(() => {}));
      });

      const other = await context.newPage();
      await other.goto(`${base()}/account`, { waitUntil: "networkidle" });
      await main(other).getByRole("button", { name: EN["account.signOut"], exact: true }).click();
      await until(() => late.length === 1);
      await needsLoaded(page, () => arrive(other, "arrival-late@example.com"));
      await main(page).getByText("arrival-late@example.com").waitFor();

      // The next passenger's saves are on their way when the old answer comes in.
      const held = [await holdReplies(page, "PUT", "railcards"), await holdReplies(page, "POST", "consents")];
      const cardSaved = await sendRailcard(page, "DIS");
      await fillNeeds(page, "Meet me at the barrier");
      await until(() => held.every(({ length }) => length === 1));
      await late[0]!();
      await page.waitForTimeout(250);
      await Promise.all(held.flat().map((release) => release()));
      await cardSaved.waitFor();
      await region(page, EN["saved.assist.heading"]).getByText(EN["saved.assist.saved"]).waitFor();
      await page.reload({ waitUntil: "networkidle" });
      expect(await needsNotes(page)).toBe("Meet me at the barrier");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: what one tab tells another crosses a browser channel, and what it costs the other is a form on a screen.
  test.each(["/developers", "/oauth/consent?request=eA", "/ceremony?intent=01JGBR00000000000000000000", "/account"] as const)(
    "trying again or finding the session over on %s leaves another tab's work alone",
    async (path) => {
      const { context, page } = await open("/account");
      await arrive(page, `worker${path.replaceAll(/\W+/g, "-")}@example.com`);
      const held = await holdReplies(page, "PUT", "railcards");
      const cardSaved = await sendRailcard(page, "DIS");
      await until(() => held.length === 1);
      await region(page, EN["saved.assist.heading"]).getByLabel(EN["saved.assist.notes"]).fill("Half typed");

      const other = await context.newPage();
      const refused = path === "/account" ? "**/api/account/passkeys/start" : "**/api/account";
      await other.route(refused, (route) =>
        route.fulfill(path === "/account" ? { status: 401, json: { code: "unauthenticated" } } : { status: 429, json: { code: "rate_limited" } }),
      );
      await other.goto(`${base()}${path}`, { waitUntil: "networkidle" });
      const again = main(other).getByRole("button", { name: EN[path === "/account" ? "account.add" : "account.retry"], exact: true });
      await again.waitFor();
      if (path !== "/account") await other.unroute(refused);
      const asked = other.waitForResponse((reply) => reply.url().endsWith("/api/account"));
      await again.click();
      await asked;

      await page.waitForTimeout(250);
      expect(await needsNotes(page)).toBe("Half typed");
      await held[0]!();
      await cardSaved.waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: Welsh copy runs longer than English, and only a browser shows whether it fits and passes in every skin.
  test(
    "the saved travel page passes in Welsh",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("/account", "cy-GB");
      await signIn(page, "cy-GB", "cymraeg@example.com");
      await region(page, cy["saved.assist.heading"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await region(page, cy["saved.data.heading"]).getByRole("button", { name: cy["saved.data.delete"], exact: true }).click();
      await region(page, cy["saved.data.heading"]).getByRole("button", { name: cy["saved.data.confirm"], exact: true }).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a phone is touched, not clicked, and what the saved data adds to `/`, `/results`, `/live` and the account page shows only on a screen.
  for (const [device, viewport, touch] of [
    ["phone", { width: 375, height: 812 }, true],
    ["desktop", { width: 1280, height: 840 }, false],
  ] as const) {
    test(
      `the saved data shows on a ${device}`,
      async () => {
        const context = await browser!.newContext({ viewport, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
        await dismissBackfill(context);
        context.setDefaultTimeout(8_000);
        const page = await watched(context);
        await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
        await signIn(page, "en-GB", `${device}@example.com`);
        const put = (path: string, body: unknown) =>
          page.evaluate(
            async ([url, json, header]) => {
              const { account } = (await (await fetch("/api/account")).json()) as { account: { userId: string } };
              return (await fetch(url, { method: "PUT", headers: { "content-type": "application/json", [header]: account.userId }, body: json })).status;
            },
            [path, JSON.stringify(body), PASSENGER_HEADER] as const,
          );
        expect(await put("/api/account/railcards", { code: "YNG", label: "Mine", expiresOn: "2030-06-30", isDefault: true })).toBe(200);
        expect(await put("/api/account/railcards", { code: "DIS", isDefault: false })).toBe(200);
        expect(await put("/api/account/commutes", { originCrs: "RDG", destCrs: "PAD", label: "Work" })).toBe(200);
        expect(await put("/api/account/commutes", { originCrs: "CDF", destCrs: "SWA" })).toBe(200);
        await page.goto(`${base()}/account`, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        await main(page).getByRole("region", { name: EN["saved.railcards.heading"], exact: true }).getByText(EN["saved.default"], { exact: true }).waitFor();
        await page.goto(base(), { waitUntil: "networkidle" });
        await main(page).getByRole("button", { name: /Work/ }).waitFor();
        await main(page).getByRole("button", { name: /Work/ }).click();
        await main(page).getByText(EN["results.usingSaved"].replace("{card}", EN["railcard.YNG"])).waitFor();
        await page.goto(`${base()}/live`, { waitUntil: "networkidle" });
        await main(page).getByRole("button", { name: /Work/ }).waitFor();
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }
});
