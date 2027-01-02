/** The ticket wallet across a guest and an account, in real Chrome over the built Workers. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import { ALL_CLEAN, addDevice, defectsByWidth, dismissBackfill, holdReply, launchBrowser, leave, listen, signOutElsewhere, startWebTopology, watched } from "./browser.ts";

/** `UI_PHONE=1` runs the journey on a touch phone, for filming. */
const START = process.env.UI_PHONE ? { width: 390, height: 844 } : { width: 1280, height: 840 };
const TIMEOUT_MS = 90_000;
const EN = DICTIONARIES["en-GB"];
const TRAVEL_DATE = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const SEARCH = `from=PAD&to=PNZ&date=${TRAVEL_DATE}&time=10:00&adults=1&children=0`;

const browser = await launchBrowser();
let topology: TopologyHandle;

/** A passkey needs a host name, and `topology.url` is an IP address. */
const site = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");
const press = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true }).click();
const specimen = (utn: string) => ({
  utn,
  corridorLabel: "PAD \u2192 CDF",
  fareDisplay: "\u00a345.20",
  watermark: "TEST",
  payloadHex: "ab".repeat(116),
  savedAtIso: "2027-01-01T10:00:00.000Z",
});
const readStored = (page: Page) =>
  page.evaluate(async () => {
    const raw = localStorage.getItem("open-gbr:offline-tickets:v1");
    const tickets = raw ? (JSON.parse(raw) as { utn: string }[]) : null;
    const hasCache = await caches.has("open-gbr-tickets-v1");
    return { utns: tickets?.map((ticket) => ticket.utn) ?? null, hasCache };
  });

/** Everything wrong with the page at each width and in each skin, keyed so one assertion reports them all. */
async function sweep(page: Page): Promise<Record<string, unknown>> {
  // Filming skips the sweeps: resizing the page between frames changes what the next frame shows.
  if (process.env.UI_FRAMES) return ALL_CLEAN;
  const found = await defectsByWidth(page);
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
      await addDevice(context, page);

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
      const again = await page.evaluate(async (header) => {
        const who = (await (await fetch("/api/account")).json()) as { account: { userId: string } };
        const read = await fetch("/api/account/tickets");
        const { data: rows } = (await read.json()) as { data: unknown[] };
        const sent = await fetch("/api/account/tickets/import", {
          method: "POST",
          headers: { "content-type": "application/json", [header]: who.account.userId },
          body: JSON.stringify({ tickets: rows }),
        });
        return { held: rows.length, ...((await sent.json()) as { data: { added: number; total: number } }).data };
      }, PASSENGER_HEADER);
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

      // A second device holding a stale live copy sees a ticket ended on the first device after a reload, with no panel opened.
      const deviceB = await browser!.newContext({ viewport: START, hasTouch: Boolean(process.env.UI_PHONE), reducedMotion: "reduce" });
      await dismissBackfill(deviceB);
      await deviceB.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
      deviceB.setDefaultTimeout(10_000);
      await deviceB.addCookies(await context.cookies());
      const pageB = await watched(deviceB);
      const noiseB = listen(pageB);
      await pageB.goto(`${site()}/tickets`);
      await main(pageB).getByRole("article").nth(1).waitFor();
      expect(await main(pageB).getByRole("article").nth(1).getByText(T["wallet.ended"]).count()).toBe(0);

      // Device A marks one ticket ended via the account import path used by refund/change/ticket_void.
      const endedUtn = await page.evaluate(async (header) => {
        const who = (await (await fetch("/api/account")).json()) as { account: { userId: string } };
        const { data: rows } = (await (await fetch("/api/account/tickets")).json()) as { data: { utn: string }[] };
        const target = rows[0]!;
        const reply = await fetch("/api/account/tickets/import", {
          method: "POST",
          headers: { "content-type": "application/json", [header]: who.account.userId },
          body: JSON.stringify({ tickets: [{ ...target, ended: { how: "ended" } }] }),
        });
        if (!reply.ok) throw new Error(`import failed: ${reply.status}`);
        return target.utn;
      }, PASSENGER_HEADER);

      await pageB.reload();
      const endedCard = main(pageB).locator("article", { has: pageB.locator(`#ticket-${endedUtn}`) });
      await endedCard.getByText(T["wallet.ended"]).waitFor();
      expect(await endedCard.getByRole("button").count()).toBe(0);
      expect(noiseB).toEqual([]);
      await leave(deviceB);

      expect(await sweep(page)).toEqual(ALL_CLEAN);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
  }

  // admits: integration: the session changing while a second ticket is still on sale, and what the wallet then uploads, meet only in a browser.
  test(
    "a return bought while the passenger changes keeps the later ticket out of the next account",
    async () => {
      const context = await browser!.newContext({ viewport: START, reducedMotion: "reduce" });
      await dismissBackfill(context);
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);

      let passenger = "usr_01J00000000000000000000001";
      await context.route("**/api/account", (route) =>
        route.fulfill({ json: { data: { account: { userId: passenger, email: null, passkeys: [] } } } }),
      );
      await context.route("**/api/account/*", (route) => route.fulfill({ json: { data: [] } }));
      /** Whose name each upload to an account went in. */
      const uploads: (string | undefined)[] = [];
      await context.route("**/api/account/tickets/import", (route) => {
        uploads.push(route.request().headers()[PASSENGER_HEADER]);
        return route.fulfill({ json: { data: { added: 1, total: uploads.length } } });
      });
      const second = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let sales = 0;
      await page.route("**/api/tickets/issue", async (route) => {
        if (++sales === 2) {
          second.resolve();
          await release.promise;
        }
        await route.fallback();
      });

      await page.goto(`${site()}/checkout?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: EN["checkout.test"] }).click();
      await page.getByRole("dialog", { name: EN["demo.modalTitle"] }).getByRole("button", { name: EN["demo.confirm"] }).click();
      await second.promise;
      expect(uploads).toEqual([passenger]);

      // A return to the page finds that another passenger's session has taken the first one's place.
      const first = passenger;
      passenger = "usr_01J00000000000000000000002";
      const read = page.waitForResponse("**/api/account");
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await read;
      release.resolve();

      // Both were paid for, so the device keeps both.
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(1).waitFor();
      expect(uploads).toEqual([first]);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a throttled background-tab BroadcastChannel re-auth racing an in-flight purchase and a subsequent SPA checkout meet only in a browser.
  test(
    "same-user re-auth from another tab skips the interrupted ticket and still uploads the next checkout",
    async () => {
      const context = await browser!.newContext({ viewport: START, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript(() => {
        const real = window.setTimeout.bind(window);
        window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
          real(fn, (globalThis as { clampTimers?: boolean }).clampTimers && (delay === 0 || delay === undefined) ? 100 : delay, ...args)) as typeof window.setTimeout;
      });
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);

      const first = "usr_01J00000000000000000000001";
      await context.route("**/api/account", (route) =>
        route.fulfill({ json: { data: { account: { userId: first, email: null, passkeys: [] } } } }),
      );
      await context.route("**/api/account/*", (route) => {
        const { pathname } = new URL(route.request().url());
        return route.fulfill({ json: { data: pathname.endsWith("/assist-profile") || pathname.endsWith("/delay-repay") ? null : [] } });
      });
      const uploads: (string | undefined)[] = [];
      await context.route("**/api/account/tickets/import", (route) => {
        uploads.push(route.request().headers()[PASSENGER_HEADER]);
        return route.fulfill({ json: { data: { added: 1, total: uploads.length } } });
      });
      const second = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let sales = 0;
      await page.route("**/api/tickets/issue", async (route) => {
        if (++sales === 2) {
          second.resolve();
          await release.promise;
        }
        await route.fallback();
      });

      await page.goto(`${site()}/checkout?${SEARCH}&type=return&returnDate=${TRAVEL_DATE}&returnTime=16:00`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: EN["checkout.test"] }).click();
      await page.getByRole("dialog", { name: EN["demo.modalTitle"] }).getByRole("button", { name: EN["demo.confirm"] }).click();
      await second.promise;
      expect(uploads).toEqual([first]);

      // Another tab re-authenticates as the same passenger while React's timers are throttled.
      const read = page.waitForResponse("**/api/account");
      await page.evaluate(() => {
        (globalThis as { clampTimers?: boolean }).clampTimers = true;
        const channel = new BroadcastChannel("open-gbr:session");
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel reaches this site's own tabs alone
        channel.postMessage(null);
        channel.close();
      });
      await read;
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        (globalThis as { clampTimers?: boolean }).clampTimers = false;
      });
      release.resolve();

      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(1).waitFor();
      expect(uploads).toEqual([first]);

      // Stay in the same SPA session and buy a fresh single ticket: it must still upload.
      await page.getByRole("link", { name: EN["nav.brand"] }).click();
      await page.getByRole("region", { name: EN["home.popular"] }).getByRole("link").first().click();
      await page.waitForURL("**/results**");
      await main(page).getByRole("link", { name: EN["results.continue"] }).first().click();
      await main(page).getByRole("button", { name: EN["checkout.test"] }).waitFor();
      await main(page).getByRole("button", { name: EN["checkout.test"] }).click();
      await page.getByRole("dialog", { name: EN["demo.modalTitle"] }).getByRole("button", { name: EN["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").nth(2).waitFor();
      expect(uploads).toEqual([first, first]);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the 1-tick window between dropVault's session listener firing and accountQuery flushing through notifyManager, and the x-open-gbr-passenger header sent on Confirm, meet only in a browser.
  test(
    "confirming immediately after a visibilitychange passenger switch never uploads for the previous passenger",
    async () => {
      const context = await browser!.newContext({ viewport: START, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript(() => {
        const real = window.setTimeout.bind(window);
        window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
          real(fn, (globalThis as { clampTimers?: boolean }).clampTimers && (delay === 0 || delay === undefined) ? 500 : delay, ...args)) as typeof window.setTimeout;
      });
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);

      const first = "usr_01J00000000000000000000001";
      let passenger = first;
      await context.route("**/api/account", (route) =>
        route.fulfill({ json: { data: { account: { userId: passenger, email: null, passkeys: [] } } } }),
      );
      await context.route("**/api/account/*", (route) => {
        const { pathname } = new URL(route.request().url());
        return route.fulfill({ json: { data: pathname.endsWith("/assist-profile") || pathname.endsWith("/delay-repay") ? null : [] } });
      });
      const uploads: (string | undefined)[] = [];
      await context.route("**/api/account/tickets/import", (route) => {
        uploads.push(route.request().headers()[PASSENGER_HEADER]);
        return route.fulfill({ json: { data: { added: 1, total: uploads.length } } });
      });

      await page.goto(`${site()}/checkout?${SEARCH}&type=single`, { waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: EN["checkout.test"] }).click();
      const confirm = page.getByRole("dialog", { name: EN["demo.modalTitle"] }).getByRole("button", { name: EN["demo.confirm"] });
      await confirm.waitFor();

      // Switch the account behind the page and trigger a non-BroadcastChannel visibilitychange while zero-delay timers are held.
      passenger = "usr_01J00000000000000000000002";
      const read = page.waitForResponse("**/api/account");
      await page.evaluate(() => {
        (globalThis as { clampTimers?: boolean }).clampTimers = true;
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await read;
      // Let microtasks drain and any synchronous store subscriber commit while notifyManager's timer is still held.
      await page.waitForTimeout(30);
      await confirm.click();

      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").first().waitFor();
      await page.evaluate(() => {
        (globalThis as { clampTimers?: boolean }).clampTimers = false;
      });
      expect(uploads).not.toContain(first);
      expect(uploads).toEqual([]);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a late Google Wallet saveUrl reply navigates the next person's tab via window.location.assign only in a real browser, while a device ticket in an unchanged session still proceeds.
  test(
    "a late Google Wallet reply released after signing out leaves the tab on /tickets, and a fresh click still opens Google Wallet",
    async () => {
      const T = DICTIONARIES["en-GB"];
      const context = await browser!.newContext({ viewport: START, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript(() => localStorage.setItem("open-gbr:locale:v1", "en-GB"));
      context.setDefaultTimeout(10_000);
      await context.route("https://pay.google.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Google Wallet</title>" }));
      const page = await watched(context);
      await addDevice(context, page);

      await toCheckout(page, T);
      await main(page).getByRole("button", { name: T["checkout.test"] }).click();
      await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").first().waitFor();
      await main(page).getByRole("link", { name: T["wallet.signInLink"] }).click();
      await press(page, T["account.create"]);
      await main(page).getByRole("heading", { name: T["account.signedIn"], exact: true }).waitFor();
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await main(page).getByRole("article").first().waitFor();

      const save = { json: { data: { configured: true, saveUrl: "https://pay.google.com/gp/v/save/late-test", transitClass: {}, transitObject: {} } } };
      const wallet = await holdReply(page, "**/api/tickets/google-wallet", "POST", save);
      await press(page, T["wallet.google"]);
      await wallet.asked;

      await signOutElsewhere(page);
      await main(page).getByRole("link", { name: T["wallet.signInLink"] }).waitFor();
      await wallet.release();
      expect(page.url()).toBe(`${site()}/tickets`);

      await press(page, T["wallet.google"]);
      await page.waitForURL("https://pay.google.com/**");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: focus movement across unmount/remount, Escape handling, localStorage + Cache API preservation vs deletion, and singular/plural EN/CY copy across skins/widths exist only in a real browser.
  test.each(["en-GB", "cy-GB"] as const)(
    "removing all guest tickets asks first, keeps them on cancel or Escape with focus returned, and clears on confirm (%s)",
    async (locale) => {
      const copy = DICTIONARIES[locale];
      const context = await browser!.newContext({ viewport: START, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);

      const seed = async (items: ReturnType<typeof specimen>[]) => {
        await page.evaluate(async (rows) => {
          localStorage.setItem("open-gbr:offline-tickets:v1", JSON.stringify(rows));
          const cache = await caches.open("open-gbr-tickets-v1");
          for (const row of rows) {
            await cache.put(
              `/offline-wallet/${encodeURIComponent(row.utn)}.json`,
              new Response(JSON.stringify(row), { headers: { "content-type": "application/json; charset=utf-8" } }),
            );
          }
        }, items);
      };

      // Singular case (1 ticket): first press asks without deleting; Keep cancels and returns focus; Escape cancels and returns focus.
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await seed([specimen("SINGLE00001")]);
      await page.reload({ waitUntil: "networkidle" });
      await main(page).getByRole("button", { name: copy["wallet.clear"], exact: true }).click();
      const oneHeading = copy["wallet.clearHeadingOne"];
      await main(page).getByRole("group", { name: oneHeading }).waitFor();
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(oneHeading);
      expect(await main(page).getByText(copy["wallet.clearNoteOne"], { exact: true }).count()).toBe(1);
      expect(await readStored(page)).toEqual({ utns: ["SINGLE00001"], hasCache: true });

      await press(page, copy["wallet.clearKeepOne"]);
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(copy["wallet.clear"]);
      expect(await readStored(page)).toEqual({ utns: ["SINGLE00001"], hasCache: true });

      await press(page, copy["wallet.clear"]);
      await main(page).getByRole("group", { name: oneHeading }).waitFor();
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(copy["wallet.clear"]);
      expect(await readStored(page)).toEqual({ utns: ["SINGLE00001"], hasCache: true });

      // Plural case (2 tickets): heading names 2, sweep passes, confirm clears both localStorage and Cache API.
      await seed([specimen("MULTI000001"), specimen("MULTI000002")]);
      await page.reload({ waitUntil: "networkidle" });
      await press(page, copy["wallet.clear"]);
      const twoHeading = copy["wallet.clearHeading"].replace("{count}", "2");
      await main(page).getByRole("group", { name: twoHeading }).waitFor();
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(twoHeading);
      expect(await main(page).getByText(copy["wallet.clearNote"], { exact: true }).count()).toBe(1);
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      expect(await readStored(page)).toEqual({ utns: ["MULTI000001", "MULTI000002"], hasCache: true });

      await press(page, copy["wallet.clearConfirm"]);
      await main(page).getByText(copy["wallet.empty"], { exact: true }).waitFor();
      expect(await readStored(page)).toEqual({ utns: null, hasCache: false });
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
