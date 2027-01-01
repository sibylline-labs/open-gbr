/** A passenger's saved Railcards, commutes, needs and data rights in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Locator, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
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
  const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce", acceptDownloads: true });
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

/** Waits for something the page does out of sight, such as a request that reaches a held route. */
async function until(done: () => boolean) {
  for (let tries = 0; !done(); tries++) {
    if (tries > 200) throw new Error("timed out waiting for the held requests");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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
            async ([url, json]) => (await fetch(url!, { method: "PUT", headers: { "content-type": "application/json" }, body: json! })).status,
            [path, JSON.stringify(body)] as const,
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
