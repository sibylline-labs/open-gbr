/** The ticket wallet across a guest and an account, in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { dismissBackfill, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 90_000;
const TRAVEL_DATE = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const SEARCH = `from=PAD&to=PNZ&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0`;

const browser = await launchBrowser();
let topology: TopologyHandle;

/** A passkey needs a host name, and `topology.url` is an IP address. */
const site = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");
const press = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true }).click();

/** From the results to the checkout, where a guest meets no sign-in. */
async function toCheckout(page: Page): Promise<void> {
  await page.goto(`${site()}/results?${SEARCH}&type=single`);
  await main(page).getByRole("link", { name: EN["results.continue"] }).click();
  await main(page).getByRole("button", { name: EN["checkout.test"] }).waitFor();
}

describe.skipIf(browser === null)("the wallet across a guest and an account", () => {
  beforeAll(async () => {
    topology = await startWebTopology({ pinned: true });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: localStorage, the cookie-held session, the vault, a second device and a passkey signature meet only in a browser with an authenticator.
  test(
    "a guest's ticket moves into the account once, shows on a fresh device, and the account's passkey signs the next purchase",
    async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
      await dismissBackfill(context);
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
      await toCheckout(page);
      expect(await main(page).getByRole("button", { name: EN["checkout.vault"] }).count()).toBe(0);
      await main(page).getByRole("button", { name: EN["checkout.test"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").first().waitFor();
      await main(page).getByRole("link", { name: EN["wallet.signInLink"] }).click();

      // Signing up offers to keep what the device holds, and one press does.
      await press(page, EN["account.create"]);
      await main(page).getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();
      await press(page, EN["wallet.save"]);
      await main(page).getByText(EN["wallet.saved"]).waitFor();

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
      await toCheckout(page);
      await main(page).getByRole("button", { name: EN["checkout.vault"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(1).waitFor();
      expect(await main(page).getByRole("article").count()).toBe(2);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
