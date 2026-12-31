/** The account page in real Chrome over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import type { SkinName } from "../src/lib/sibylline-skin-names.ts";
import { CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;
const WIDTHS = { 375: 812, 768: 1024, 1280: 840 } as const;
const SESSION = "__Host-open-gbr-session";

const browser = await launchBrowser();
let topology: TopologyHandle;

const url = () => `http://localhost:${new URL(topology.url).port}/account`;
const main = (page: Page) => page.getByRole("main");
const press = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true }).click();
const heading = (page: Page, name: string) => main(page).getByRole("heading", { name, exact: true });
const passkey = (page: Page, name: string) => main(page).getByRole("listitem").filter({ hasText: name });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);

/** A device that can make passkeys and says yes to every request. */
async function addDevice(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const plug = async () =>
    (
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      })
    ).authenticatorId;
  let current = await plug();
  return {
    /** Puts it down and picks up another, which has none of its passkeys. */
    swap: async () => {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: current });
      current = await plug();
    },
  };
}

async function open(locale: Locale = "en-GB") {
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  const page = await watched(context);
  const noise = listen(page);
  await page.goto(url(), { waitUntil: "networkidle" });
  return { context, page, noise };
}

/** Everything wrong with the page as it stands, at each width and in each skin. */
async function defectsByWidth(page: Page): Promise<Record<string, Record<SkinName, string[]>>> {
  const found: Record<string, Record<SkinName, string[]>> = {};
  for (const [width, height] of Object.entries(WIDTHS)) {
    await page.setViewportSize({ width: Number(width), height });
    found[width] = await defectsBySkin(page);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  return found;
}
const ALL_CLEAN = { 375: CLEAN, 768: CLEAN, 1280: CLEAN };

describe.skipIf(browser === null)("the account page in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: only a browser makes a passkey, keeps a cookie its scripts cannot read, and shares it with a second tab.
  test(
    "a passenger signs up with a passkey, stays signed in, adds another and signs out",
    async () => {
      const { context, page, noise } = await open();
      const device = await addDevice(context, page);
      await press(page, EN["account.create"]);
      await heading(page, EN["account.signedIn"]).waitFor();
      expect(await focused(page)).toBe(EN["account.signedIn"]);
      const session = (await context.cookies()).find(({ name }) => name === SESSION)!;
      expect(session).toMatchObject({ domain: "localhost", path: "/", httpOnly: true, secure: true, sameSite: "Lax" });
      expect(await page.evaluate(() => document.cookie)).not.toContain("open-gbr-session");

      const tab = await context.newPage();
      await tab.goto(url());
      await heading(tab, EN["account.signedIn"]).waitFor();

      // This device holds one already, so it refuses to make a second.
      await page.bringToFront();
      await press(page, EN["account.add"]);
      await main(page).getByRole("alert").filter({ hasText: EN["refusal.passkey_held"] }).waitFor();
      await device.swap();
      await page.getByLabel(EN["account.label"]).fill("Work laptop");
      await press(page, EN["account.add"]);
      await passkey(page, "Work laptop").waitFor();
      expect(await main(page).getByRole("listitem").count()).toBe(2);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      await press(page, EN["account.signOut"]);
      await heading(page, EN["account.signIn"]).waitFor();
      expect(await focused(page)).toBe(EN["account.signIn"]);
      expect((await context.cookies()).map(({ name }) => name)).not.toContain(SESSION);
      await tab.reload();
      await heading(tab, EN["account.signIn"]).waitFor();
      // A copy of the cookie opens nothing once its session has ended.
      await context.addCookies([session]);
      await tab.reload();
      await heading(tab, EN["account.signIn"]).waitFor();

      await page.bringToFront();
      await press(page, EN["account.signInPasskey"]);
      await passkey(page, "Work laptop").waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the emailed code, its refusal and the forms that ask for it join up only on the page, and Welsh runs longer.
  test(
    "a passenger signs in with an emailed code, and is told what went wrong, in Welsh",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("cy-GB");
      await press(page, cy["account.sendCode"]);
      await main(page).getByText(cy["account.emailNeeded"]).waitFor();
      await page.getByLabel(cy["account.email"]).fill("Ada@Example.com");
      await press(page, cy["account.sendCode"]);
      const note = main(page).getByText(cy["account.codeNoteDev"].split("{code}")[0]!);
      const code = /\d{6}/.exec(await note.innerText())![0];
      const field = page.getByLabel(cy["account.code"]);
      await field.fill(code === "000000" ? "111111" : "000000");
      await press(page, cy["account.useCode"]);
      await main(page).getByRole("alert").filter({ hasText: cy["refusal.sign_in_refused"] }).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await field.fill(code);
      await field.press("Enter");
      await main(page).getByText("ada@example.com").waitFor();
      await main(page).getByText(cy["account.noPasskeys"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
