/** The ticket wallet across a guest and an account, in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import { CLEAN, defectsBySkin, dismissBackfill, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

/** `UI_PHONE=1` runs the journey on a touch phone, for filming. */
const START = process.env.UI_PHONE ? { width: 390, height: 844 } : { width: 1280, height: 840 };
const WIDTHS = { 375: 812, 768: 1024, 1280: 840 } as const;
const TIMEOUT_MS = 90_000;
const TRAVEL_DATE = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const SEARCH = `from=PAD&to=PNZ&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0`;

const browser = await launchBrowser();
let topology: TopologyHandle;

/** A passkey needs a host name, and `topology.url` is an IP address. */
const site = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");
const press = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true }).click();

const ALL_CLEAN = { 375: CLEAN, 768: CLEAN, 1280: CLEAN };

/** Everything wrong with the page at each width and in each skin, keyed so one assertion reports them all. */
async function sweep(page: Page): Promise<Record<string, unknown>> {
  // Filming skips the sweeps: resizing the page between frames changes what the next frame shows.
  if (process.env.UI_FRAMES) return ALL_CLEAN;
  const found: Record<string, unknown> = {};
  for (const [width, height] of Object.entries(WIDTHS)) {
    await page.setViewportSize({ width: Number(width), height });
    found[width] = await defectsBySkin(page);
  }
  await page.setViewportSize(START);
  return found;
}

/** From the results to the checkout, where a guest meets no sign-in. */
async function toCheckout(page: Page, T: (typeof DICTIONARIES)[Locale]): Promise<void> {
  await page.goto(`${site()}/results?${SEARCH}&type=single`);
  await main(page).getByRole("link", { name: T["results.continue"] }).click();
  await main(page).getByRole("button", { name: T["checkout.test"] }).waitFor();
}

describe.skipIf(browser === null)("the wallet across a guest and an account", () => {
  beforeAll(async () => {
    topology = await startWebTopology({ pinned: true });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const locale of ["en-GB", "cy-GB"] as const) {
  const T = DICTIONARIES[locale];
  // admits: integration: localStorage, the cookie-held session, the vault, a second device and a passkey signature meet only in a browser with an authenticator.
  test(
    `a guest's ticket moves into the account once, shows on a fresh device, and the account's passkey signs the next purchase, in ${locale}`,
    async () => {
      const context = await browser!.newContext({ viewport: START, hasTouch: Boolean(process.env.UI_PHONE), reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });

      // A guest buys with no sign-in, and is not offered a passkey that is not theirs.
      await toCheckout(page, T);
      expect(await main(page).getByRole("button", { name: T["checkout.vault"] }).count()).toBe(0);
      await main(page).getByRole("button", { name: T["checkout.test"] }).click();
      await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").first().waitFor();
      await main(page).getByRole("link", { name: T["wallet.signInLink"] }).click();

      // Signing up offers to keep what the device holds, and one press does.
      await press(page, T["account.create"]);
      await main(page).getByRole("heading", { name: T["account.signedIn"], exact: true }).waitFor();
      await main(page).getByRole("button", { name: T["wallet.save"] }).waitFor();
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      await press(page, T["wallet.save"]);
      await main(page).getByText(T["wallet.saved"]).waitFor();

      // Sending the same tickets again adds nothing.
      const again = await page.evaluate(async () => {
        const read = await fetch("/api/account/tickets");
        const { data: rows } = (await read.json()) as { data: unknown[] };
        const sent = await fetch("/api/account/tickets/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tickets: rows }),
        });
        return { held: rows.length, ...((await sent.json()) as { data: { added: number; total: number } }).data };
      });
      expect(again).toEqual({ held: 1, added: 0, total: 1 });

      // A device with nothing stored still shows it.
      await page.evaluate(async () => {
        localStorage.removeItem("open-gbr:offline-tickets:v1");
        await caches.delete("open-gbr-tickets-v1");
      });
      await page.goto(`${site()}/tickets`);
      await main(page).getByRole("article").first().waitFor();
      expect(await main(page).getByRole("article").count()).toBe(1);

      // The account's passkey signs the next purchase, and the gateway accepts it for this site.
      await toCheckout(page, T);
      await main(page).getByRole("button", { name: T["checkout.vault"] }).waitFor();
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      await main(page).getByRole("button", { name: T["checkout.vault"] }).click();
      await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(1).waitFor();
      expect(await main(page).getByRole("article").count()).toBe(2);
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
  }
});
