/** The ceremony page in real Chrome, with a passkey, over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { activated, agreedToken, type Ask, namedIn, newcomer } from "../../../tests/e2e/support/site.ts";
import { makeKey } from "../../clients/test/support/keys.ts";
import { DICTIONARIES, t, type Locale } from "../src/lib/i18n.ts";
import { addDevice, ALL_CLEAN, cookiesOf, defectsByWidth, dismissBackfill, handOver, holdDevice, holdReply, holdRequest, launchBrowser, leave, listen, listenForActs, saysReplaced, SESSION_OVER, signInUnseen, signOutElsewhere, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 60_000;
const APP = "https://cheap-trains.example";
const BOUGHT = `${APP}/bought`;
const TRIP = { kind: "ticket", redirectUri: BOUGHT, from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "09:00" };
/** The page the site was built for, which the API's own link names. */
const HOSTED = "https://opengbr.sibylline.group";

const browser = await launchBrowser();
let topology: TopologyHandle;
let site: string;
const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const said = (page: Page, words: string) => main(page).getByText(words, { exact: true }).first().waitFor();

const open = async (locale: Locale) => {
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  await context.route(`${APP}/**`, (route) => route.fulfill({ contentType: "text/html", body: "<title>Cheap Trains</title>" }));
  const page = await watched(context);
  await addDevice(context, page);
  return { context, page, noise: listen(page) };
};

/** The site's own routes with this page's session, for what the page itself is not about. */
const asPage = (page: Page, from = newcomer(), base = site): Ask => async (path, body, method = body === undefined ? "GET" : "POST") => {
  const headers = { origin: base, ...from, ...namedIn(await cookiesOf(page)) };
  const reply = await page.request.fetch(`${base}${path}`, { method, headers, maxRedirects: 0, ...(body === undefined ? {} : { data: body }) });
  const text = await reply.text();
  return { status: reply.status(), to: reply.headers()["location"] ?? null, body: text === "" ? null : JSON.parse(text) };
};

/** Registers an app, agrees to it and lets it ask for something, all as the passenger who is signed in. */
const appOf = async (page: Page, name: string, base = site, handle = topology) => {
  const ask = asPage(page, newcomer(), base);
  const clientId = await activated(ask, { mode: "spa", name, contactEmail: "ops@app.example", origins: [APP], redirectUris: [BOUGHT] });
  const token = await agreedToken(handle, ask, { clientId, redirectUri: BOUGHT, scope: "checkout:intent" });
  return async (body: object = TRIP): Promise<string> => {
    const headers = { authorization: `Bearer ${token}`, origin: APP, "content-type": "application/json" };
    const reply = await handle.route("open-gbr-gateway", "/v1/checkout/intents", { method: "POST", headers, body: JSON.stringify(body) });
    const { data } = (await reply.json()) as { data: { intentId: string; ceremonyUrl: string } };
    return data.ceremonyUrl.replace(HOSTED, base);
  };
};

afterAll(async () => {
  await browser?.close();
}, TIMEOUT_MS);

describe.skipIf(browser === null)("the ceremony page in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology({ pinned: true, clientSecrets: { OAUTH_JWT_SIGNING_KEY: `v1:${(await makeKey("v1")).pkcs8}` } });
    site = `http://localhost:${new URL(topology.url).port}`;
  }, TIMEOUT_MS);
  afterAll(async () => {
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: the signed-out page, a device's passkey, the proof and two redirects join up only in a browser.
  test(
    "a passenger signs in, sees who asks for what at what price, approves it and is back at the app",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page, noise } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const buy = await appOf(page, "Cheap Trains");
      const link = await buy();
      await asPage(page)("/api/auth/sign-out", {});

      await page.goto(link, { waitUntil: "networkidle" });
      await said(page, en["ceremony.signInFirst"]);
      expect(await main(page).getByText("Cheap Trains").count()).toBe(0);
      await button(page, en["account.signInPasskey"]).click();
      const heading = t("en-GB", "ceremony.asksTicket", { name: "Cheap Trains" });
      await said(page, heading);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(heading);
      for (const words of ["London Paddington to Cardiff Central", "£112.00", APP]) await said(page, words);
      expect(await main(page).getByRole("listitem").count()).toBe(2);
      await button(page, en["ceremony.approve"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      await button(page, en["ceremony.approve"]).click();
      await page.waitForURL(`${APP}/**`);
      const back = new URL(page.url());
      expect([back.origin + back.pathname, link.endsWith(back.searchParams.get("intent")!)]).toEqual([BOUGHT, true]);
      await page.goto(`${site}/tickets`);
      await main(page).getByText(back.searchParams.get("utn")!).first().waitFor();

      // The link is spent, and says so.
      await page.goto(link);
      await said(page, en["ceremony.closed.settled"]);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await main(page).getByRole("link", { name: en["consent.back"], exact: true }).click();
      await page.waitForURL(`${APP}/**`);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the page reads the account's passkeys before it sends anything, so without a question of its own it would blame a missing passkey and go on showing the last passenger.
  test(
    "a purchase on a page that still shows the last passenger is not made, and the page then shows who is signed in",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains"))();
      await page.goto(link, { waitUntil: "networkidle" });
      const alice = (await asPage(page)("/api/account")).body.account;
      await said(page, t("en-GB", "ceremony.signedInPasskey", { label: alice.passkeys[0].label, id: alice.userId.slice(-6) }));

      await signInUnseen(page, "arrival-ceremony@example.com");
      await button(page, en["ceremony.approve"]).click();
      await saysReplaced(page, "arrival-ceremony@example.com");
      // The purchase is the last passenger's, and is still there for them.
      await said(page, en["ceremony.closed.unknown"]);
      await asPage(page)("/api/auth/sign-out", {});
      await page.goto(link, { waitUntil: "networkidle" });
      await button(page, en["account.signInPasskey"]).click();
      await button(page, en["ceremony.approve"]).click();
      await page.waitForURL(`${APP}/**`);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a refusal that outlives its session would read the next passenger's account again, and only a page has both.
  test(
    "a refusal that arrives after its passenger signed out leaves the next one's page alone",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await page.goto(await (await appOf(page, "Cheap Trains"))(), { waitUntil: "networkidle" });
      const approval = await holdReply(page, "**/api/checkout/intents/*/ceremony", "POST", SESSION_OVER);
      await button(page, en["ceremony.approve"]).click();
      await approval.asked;

      await handOver(page);
      // The purchase is the last passenger's, so this is all the next one sees of it.
      await said(page, en["ceremony.closed.unknown"]);
      const asked: string[] = [];
      page.on("request", (request) => asked.push(new URL(request.url()).pathname));
      await approval.release();
      expect(asked).not.toContain("/api/account");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a focus refetch moves accountQuery from the first passenger to the second before the 409 reply lands, without BroadcastChannel; only a real browser exercises that interleaving.
  test(
    "a passenger whose session moved on during their own approval is still told it was not carried out",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await page.goto(await (await appOf(page, "Cheap Trains"))(), { waitUntil: "networkidle" });
      const refusal = { status: 409, json: { code: "passenger_changed", status: 409 } };
      const approval = await holdReply(page, "**/api/checkout/intents/*/ceremony", "POST", refusal);
      await button(page, en["ceremony.approve"]).click();
      await approval.asked;

      await signInUnseen(page, "focus-moved-ceremony@example.com");
      const refetched = page.waitForResponse((reply) => new URL(reply.url()).pathname === "/api/account");
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        window.dispatchEvent(new Event("visibilitychange"));
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await refetched;
      await said(page, en["ceremony.closed.unknown"]);

      const asked: string[] = [];
      page.on("request", (request) => asked.push(new URL(request.url()).pathname));
      await approval.release();
      await said(page, en["refusal.passenger_changed"]);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      expect(asked).not.toContain("/api/account");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a late approval with saved=true navigates the next passenger's tab via window.location.assign only in a real browser.
  test(
    "a late approval released after the next passenger signed in does not navigate their tab or show them the receipt",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains"))();
      await page.goto(link, { waitUntil: "networkidle" });
      const approval = await holdReply(page, "**/api/checkout/intents/*/ceremony", "POST");
      await button(page, en["ceremony.approve"]).click();
      await approval.asked;

      await handOver(page);
      await said(page, en["ceremony.closed.unknown"]);
      const navigated: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path === "/ceremony/return") navigated.push(path);
      });
      await approval.release();
      expect(navigated).toEqual([]);
      expect(page.url()).toBe(link);
      await said(page, en["ceremony.closed.unknown"]);
      expect(await main(page).getByText(en["ceremony.done"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: when the vault did not save the ticket, a late approval must still persist the ticket to device localStorage without showing the receipt or importing it into the next passenger's vault.
  test(
    "a late approval with an unsaved vault ticket keeps the ticket on the device without showing the receipt or uploading to the next passenger",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains"))();
      await page.goto(link, { waitUntil: "networkidle" });

      const asked = Promise.withResolvers<void>();
      const letGo = Promise.withResolvers<void>();
      let issuedUtn: string | undefined;
      await page.route("**/api/checkout/intents/*/ceremony", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        const response = await route.fetch();
        const body = (await response.json()) as { readonly data: { readonly kind: string; readonly ticket: { readonly utn: string }; readonly saved: boolean } };
        issuedUtn = body.data.ticket.utn;
        asked.resolve();
        await letGo.promise;
        await route.fulfill({ response, json: { data: { ...body.data, saved: false } } });
      });

      await button(page, en["ceremony.approve"]).click();
      await asked.promise;

      await handOver(page);
      await said(page, en["ceremony.closed.unknown"]);
      const requests: string[] = [];
      page.on("request", (request) => requests.push(`${request.method()} ${new URL(request.url()).pathname}`));
      const arrived = page.waitForResponse("**/api/checkout/intents/*/ceremony");
      letGo.resolve();
      await arrived;
      await page.waitForTimeout(500);

      const stored = await page.evaluate(() => localStorage.getItem("open-gbr:offline-tickets:v1"));
      expect(issuedUtn).toBeDefined();
      expect(stored).toContain(issuedUtn!);
      expect(page.url()).toBe(link);
      expect(await main(page).getByText(en["ceremony.done"]).count()).toBe(0);
      expect(await main(page).getByText(en["ceremony.onDevice"]).count()).toBe(0);
      expect(requests).not.toContain("POST /api/account/tickets/import");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the late reply, the new session and the page's own read of its passkeys meet only in a browser.
  test(
    "a new passkey confirmed after its passenger signed out and in again does not read the page's passkeys again",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await signInUnseen(page, "returning-ceremony@example.com");
      await page.goto(await (await appOf(page, "Cheap Trains"))(), { waitUntil: "networkidle" });
      const confirmed = await holdReply(page, "**/api/account/passkeys/finish", "POST");
      await button(page, en["account.add"]).click();
      await confirmed.asked;

      await signOutElsewhere(page);
      await button(page, en["account.signInPasskey"]).click();
      await button(page, en["ceremony.approve"]).waitFor();
      await page.waitForLoadState("networkidle");
      const acts = await listenForActs(page);
      await confirmed.release();
      expect(acts).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});

// Own topology so each describe block stays below the gateway's 30 requests / 60s SIGN_IN_LIMIT even inside one minute.
describe.skipIf(browser === null)("the ceremony page waiting, recovery and switching in Chrome", () => {
  let waitingTopology: TopologyHandle;
  let waitingSite: string;
  beforeAll(async () => {
    waitingTopology = await startWebTopology({ pinned: true, clientSecrets: { OAUTH_JWT_SIGNING_KEY: `v1:${(await makeKey("v1")).pkcs8}` } });
    waitingSite = `http://localhost:${new URL(waitingTopology.url).port}`;
  }, TIMEOUT_MS);
  afterAll(async () => {
    await waitingTopology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: the reads, the device's prompt, the order kept in storage and the next passenger's form meet only in a browser.
  test.each(["who is signed in", "who is signed in, asked late", "their passkeys", "their device"] as const)(
    "an approval still waiting to hear %s when its passenger signs out asks nothing more and leaves nothing behind",
    async (waitingFor) => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${waitingSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await page.goto(await (await appOf(page, "Cheap Trains", waitingSite, waitingTopology))(), { waitUntil: "networkidle" });
      const held = await {
        "who is signed in": () => holdReply(page, "**/api/account", "GET"),
        "who is signed in, asked late": () => holdRequest(page, "**/api/account", "GET"),
        "their passkeys": () => holdReply(page, "**/api/account/signers", "GET"),
        "their device": () => holdDevice(page, "get"),
      }[waitingFor]();
      await button(page, en["ceremony.approve"]).click();
      await held.asked;

      await handOver(page);
      await said(page, en["ceremony.closed.unknown"]);
      await page.getByRole("button", { name: en["a11y.menu"], exact: true }).click();
      await page.getByRole("dialog", { name: en["a11y.menu"] }).getByRole("link", { name: en["nav.account"], exact: true }).click();
      const label = page.getByLabel(en["account.label"]);
      await label.fill("My phone");
      await page.waitForLoadState("networkidle");
      const acts = await listenForActs(page);
      await held.release();
      const orders = await page.evaluate(() => localStorage.getItem("open-gbr:pending-orders:v1"));
      expect({ acts, orders, typed: await label.inputValue() }).toEqual({ acts: [], orders: null, typed: "My phone" });
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: an account without a passkey has to get one half way, and Welsh and a long name run wide.
  test(
    "a passenger with no passkey adds one first, a claim says what it paid, and a dead link says why",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("cy-GB");
      const ask = asPage(page, newcomer(), waitingSite);
      const { devCode } = (await ask("/api/auth/email/start", { email: "bob@example.com" })).body.data;
      await ask("/api/auth/email/verify", { email: "bob@example.com", code: devCode });
      const long = "W".repeat(64);
      const buy = await appOf(page, long, waitingSite, waitingTopology);

      await page.goto(`${waitingSite}/ceremony`);
      await said(page, cy["ceremony.closed.unknown"]);
      await page.goto(await buy(), { waitUntil: "networkidle" });
      await said(page, t("cy-GB", "ceremony.asksTicket", { name: long }));
      await said(page, cy["ceremony.needsPasskey"]);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await button(page, cy["account.add"]).click();
      await button(page, cy["ceremony.approve"]).click();
      await page.waitForURL(`${APP}/**`);

      const [ticket] = (await ask("/api/account/tickets")).body.data;
      const { services } = (await ask("/api/stations/PAD/departures?to=CDF&rows=20")).body.data;
      const { serviceId } = services.find(({ delay }: any) => (delay?.minutes ?? 0) >= 15);
      const claim = { kind: "delay_repay", redirectUri: BOUGHT, barcode233: ticket.barcode233, from: "PAD", to: "CDF", leg: "outward", serviceId };
      await page.goto(await buy(claim), { waitUntil: "networkidle" });
      await said(page, t("cy-GB", "ceremony.asksClaim", { name: long }));
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await button(page, cy["ceremony.approve"]).click();
      await said(page, cy["ceremony.done"]);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await main(page).getByRole("link", { name: cy["consent.back"], exact: true }).click();
      await page.waitForURL(`${APP}/**`);
      expect(new URL(page.url()).searchParams.get("utn")).toBe(ticket.utn);

      // A session that ends on the page costs nothing: the purchase is still there after signing in.
      await page.goto(await buy(), { waitUntil: "networkidle" });
      await context.clearCookies();
      await button(page, cy["ceremony.approve"]).click();
      await said(page, cy["ceremony.signedOut"]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a late recovery reply for a previous passenger must not overwrite the next passenger's ceremony cache after BroadcastChannel handover.
  test(
    "drops a late recovery reply that arrives after another tab signs someone else in",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${waitingSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains", waitingSite, waitingTopology))();
      const intentId = new URL(link).searchParams.get("intent")!;

      await page.evaluate(
        ([key, kept]) => localStorage.setItem(key!, kept!),
        [
          "open-gbr:pending-orders:v1",
          JSON.stringify([
            {
              reconcileKey: "sale:alice-recovery-test:PAD-CDF:11200:single",
              pickupSecret: "a".repeat(43),
              savedAtIso: new Date().toISOString(),
              trip: { from: "PAD", to: "CDF", date: "2027-01-12", departure: "09:18", farePence: 11200 },
              intentId,
            },
          ]),
        ],
      );

      let stubUsed = true;
      await page.route(`**/api/checkout/intents/${intentId}`, async (route) => {
        if (stubUsed) {
          stubUsed = false;
          await route.fulfill({ json: { data: { kind: "closed", reason: "used", back: null } } });
          return;
        }
        await route.continue();
      });

      const { promise: sent, resolve: markSent } = Promise.withResolvers<void>();
      const { promise: release, resolve: finish } = Promise.withResolvers<void>();
      await page.route(`**/api/checkout/intents/${intentId}/recover`, async (route) => {
        markSent();
        await release;
        await route.fulfill({
          json: { data: { kind: "closed", reason: "settled", back: `${BOUGHT}?intent=${intentId}&utn=ZZALICE1234` } },
        });
      });

      await page.goto(link);
      await sent;

      await signInUnseen(page, "bob-late-recover@example.com");
      await page.evaluate(() => {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel reaches this site's own tabs alone
        new BroadcastChannel("open-gbr:session").postMessage(null);
      });
      await said(page, en["ceremony.closed.unknown"]);

      finish();
      await page.waitForTimeout(300);
      await said(page, en["ceremony.closed.unknown"]);
      expect(await main(page).getByText(en["ceremony.closed.settled"], { exact: true }).count()).toBe(0);
      expect(await main(page).getByRole("link", { name: en["consent.back"], exact: true }).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: switching from the nothing-to-approve card crosses a real Worker sign-out, dropVault and passkey re-sign-in on the same URL, and two passkey-only accounts differ only in real DOM text.
  test(
    "switches account on the nothing-to-approve card and tells two passkey-only accounts apart in English and Welsh",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const cy = DICTIONARIES["cy-GB"];
      const first = await open("en-GB");
      await first.page.goto(`${waitingSite}/account`, { waitUntil: "networkidle" });
      await button(first.page, en["account.create"]).click();
      await main(first.page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const alice = (await asPage(first.page, newcomer(), waitingSite)("/api/account")).body.account;
      const aliceText = t("en-GB", "ceremony.signedInPasskey", { label: alice.passkeys[0].label, id: alice.userId.slice(-6) });
      const linkA = await (await appOf(first.page, "Cheap Trains", waitingSite, waitingTopology))();

      await first.page.goto(linkA, { waitUntil: "networkidle" });
      await said(first.page, aliceText);

      // Someone else is signed in now: the link shows nothing to approve, with a way to switch back here.
      await signInUnseen(first.page, "wrong-ceremony@example.com");
      await first.page.goto(linkA, { waitUntil: "networkidle" });
      await said(first.page, en["ceremony.closed"]);
      await said(first.page, en["ceremony.closed.unknown"]);
      expect(await defectsByWidth(first.page)).toEqual(ALL_CLEAN);

      await button(first.page, en["account.switchAccount"]).click();
      await said(first.page, en["ceremony.signInFirst"]);
      expect(first.page.url()).toBe(linkA);
      await button(first.page, en["account.signInPasskey"]).click();
      await said(first.page, t("en-GB", "ceremony.asksTicket", { name: "Cheap Trains" }));
      await said(first.page, aliceText);
      expect(first.page.url()).toBe(linkA);
      expect(first.noise.filter((line) => !line.includes("404"))).toEqual([]);
      await leave(first.context);

      // Welsh passkey account: distinct from the first even while both carry the default label, and updates after rename.
      const second = await open("cy-GB");
      await second.page.goto(`${waitingSite}/account`, { waitUntil: "networkidle" });
      await button(second.page, cy["account.create"]).click();
      await main(second.page).getByRole("heading", { name: cy["account.signedIn"], exact: true }).waitFor();
      const bob = (await asPage(second.page, newcomer(), waitingSite)("/api/account")).body.account;
      expect(bob.passkeys[0].label).toBe(alice.passkeys[0].label);
      expect(bob.userId.slice(-6)).not.toBe(alice.userId.slice(-6));
      const bobDefaultText = t("cy-GB", "ceremony.signedInPasskey", { label: bob.passkeys[0].label, id: bob.userId.slice(-6) });
      const linkB = await (await appOf(second.page, "Trenau Rhad", waitingSite, waitingTopology))();
      await second.page.goto(linkB, { waitUntil: "networkidle" });
      await said(second.page, bobDefaultText);

      await asPage(second.page, newcomer(), waitingSite)(`/api/account/passkeys/${bob.passkeys[0].id}`, { label: "Ff\u00f4n gwaith" }, "PATCH");
      await second.page.reload({ waitUntil: "networkidle" });
      const bobNamedText = t("cy-GB", "ceremony.signedInPasskey", { label: "Ff\u00f4n gwaith", id: bob.userId.slice(-6) });
      await said(second.page, bobNamedText);
      expect(await defectsByWidth(second.page)).toEqual(ALL_CLEAN);

      await signInUnseen(second.page, "wrong-ceremony-cy@example.com");
      await second.page.goto(linkB, { waitUntil: "networkidle" });
      await said(second.page, cy["ceremony.closed"]);
      expect(await defectsByWidth(second.page)).toEqual(ALL_CLEAN);
      await button(second.page, cy["account.switchAccount"]).click();
      await said(second.page, cy["ceremony.signInFirst"]);
      expect(second.page.url()).toBe(linkB);
      await button(second.page, cy["account.signInPasskey"]).click();
      await said(second.page, bobNamedText);
      expect(second.noise.filter((line) => !line.includes("404"))).toEqual([]);
      await leave(second.context);
    },
    TIMEOUT_MS,
  );
});

describe.skipIf(browser === null)("the ceremony page cross-session cleanup in Chrome", () => {
  let isolatedTopology: TopologyHandle;
  let isolatedSite: string;
  beforeAll(async () => {
    isolatedTopology = await startWebTopology({ pinned: true, clientSecrets: { OAUTH_JWT_SIGNING_KEY: `v1:${(await makeKey("v1")).pkcs8}` } });
    isolatedSite = `http://localhost:${new URL(isolatedTopology.url).port}`;
  }, TIMEOUT_MS);
  afterAll(async () => {
    await isolatedTopology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: cross-tab BroadcastChannel sign-in resets accountQuery without calling change(false), so only a real multi-tab browser proves over clears before a later sign-out.
  test(
    "clears the stale signed-out banner after another tab signs in and signs out",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains", isolatedSite, isolatedTopology))();
      await page.goto(link, { waitUntil: "networkidle" });
      const heading = t("en-GB", "ceremony.asksTicket", { name: "Cheap Trains" });
      await said(page, heading);

      await context.clearCookies();
      await button(page, en["ceremony.approve"]).click();
      await said(page, en["ceremony.signedOut"]);

      const other = await context.newPage();
      await addDevice(context, other);
      await other.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await said(page, en["ceremony.closed.unknown"]);

      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await other.close();
      await page.bringToFront();

      await said(page, en["ceremony.signInFirst"]);
      expect(await main(page).getByText(en["ceremony.signedOut"], { exact: true }).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: cross-tab BroadcastChannel sign-out and sign-in resets accountQuery without calling change(), so only a real multi-tab browser proves a non-401 refusal clears before the next signed-in view renders.
  test(
    "clears a stale refusal banner on the ceremony page after another tab signs out and back in",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      const signInEmail = async (tab: Page, email: string) => {
        await main(tab).getByRole("textbox", { name: en["account.email"], exact: true }).fill(email);
        await button(tab, en["account.sendCode"]).click();
        const note = main(tab).getByText(en["account.codeNoteDev"].split("{code}")[0]!);
        const code = /\d{6}/.exec(await note.innerText())![0];
        await main(tab).getByRole("textbox", { name: en["account.code"], exact: true }).fill(code);
        await button(tab, en["account.useCode"]).click();
        await main(tab).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      };
      await page.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await signInEmail(page, "refusal-clear@example.com");
      await button(page, en["account.add"]).click();
      await main(page).getByText(en["account.passkeyAdded"], { exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains", isolatedSite, isolatedTopology))();
      await page.goto(link, { waitUntil: "networkidle" });
      await button(page, en["ceremony.approve"]).waitFor();
      await page.route("**/api/checkout/intents/*/ceremony", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 409, json: { code: "no_such_fare" } })
          : route.fallback(),
      );
      await button(page, en["ceremony.approve"]).click();
      await said(page, en["refusal.no_such_fare"]);
      await page.unroute("**/api/checkout/intents/*/ceremony");

      const other = await context.newPage();
      await other.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await said(page, en["ceremony.signInFirst"]);
      await signInEmail(other, "refusal-clear@example.com");
      await other.close();
      await page.bringToFront();

      await button(page, en["ceremony.approve"]).waitFor();
      expect(await main(page).getByText(en["refusal.no_such_fare"], { exact: true }).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: Alice's Delay Repay receipt sits in component state across BroadcastChannel sign-out/sign-in and account=undefined reset; only a real multi-tab browser proves Bob never sees it during intent load or sign-out.
  test(
    "does not leak the previous passenger's receipt while loading or signing out on the ceremony page",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const buy = await appOf(page, "Cheap Trains", isolatedSite, isolatedTopology);
      await page.goto(await buy(), { waitUntil: "networkidle" });
      await button(page, en["ceremony.approve"]).click();
      await page.waitForURL(`${APP}/**`);

      const ask = asPage(page, newcomer(), isolatedSite);
      const [ticket] = (await ask("/api/account/tickets")).body.data;
      const { services } = (await ask("/api/stations/PAD/departures?to=CDF&rows=20")).body.data;
      const { serviceId } = services.find(({ delay }: any) => (delay?.minutes ?? 0) >= 15);
      const claim = { kind: "delay_repay", redirectUri: BOUGHT, barcode233: ticket.barcode233, from: "PAD", to: "CDF", leg: "outward", serviceId };
      await page.goto(await buy(claim), { waitUntil: "networkidle" });
      await button(page, en["ceremony.approve"]).click();
      await said(page, en["ceremony.done"]);

      // Hold Bob's intent GET so view === undefined stays observable right after cross-tab sign-in.
      const heldIntent = await holdReply(page, "**/api/checkout/intents/*", "GET");
      const other = await context.newPage();
      await addDevice(context, other);
      await other.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await heldIntent.asked;
      expect(await main(page).getByText(en["ceremony.done"], { exact: true }).count()).toBe(0);
      await heldIntent.release();
      await said(page, en["ceremony.closed.unknown"]);

      // Hold Bob's sign-out /api/account refetch so account === undefined stays observable.
      const heldAccount = await holdReply(page, "**/api/account", "GET");
      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await heldAccount.asked;
      expect(await main(page).getByText(en["ceremony.done"], { exact: true }).count()).toBe(0);
      await heldAccount.release();
      await other.close();
      await page.bringToFront();

      await said(page, en["ceremony.signInFirst"]);
      expect(await main(page).getByText(en["ceremony.done"], { exact: true }).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: switching.refusal sits inside useAction() across BroadcastChannel account switches; only a real multi-tab browser proves Bob's sign-out 503 error clears before Charlie views ceremony.closed.unknown.
  test(
    "clears a stale sign-out refusal banner on the ceremony page after another tab switches passenger",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains", isolatedSite, isolatedTopology))();

      const other = await context.newPage();
      const otherDevice = await addDevice(context, other);
      await other.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();

      await page.goto(link, { waitUntil: "networkidle" });
      await said(page, en["ceremony.closed.unknown"]);
      await page.route("**/api/auth/sign-out", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 503, json: { code: "unavailable" } })
          : route.fallback(),
      );
      await button(page, en["account.switchAccount"]).click();
      await main(page).getByRole("alert").waitFor();
      await page.unroute("**/api/auth/sign-out");

      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await otherDevice.swap();
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const charlie = (await asPage(other, newcomer(), isolatedSite)("/api/account")).body.account;
      await other.close();
      await page.bringToFront();

      await said(page, t("en-GB", "ceremony.signedInPasskey", { label: charlie.passkeys[0].label, id: charlie.userId.slice(-6) }));
      expect(await main(page).getByRole("alert").count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: switchAccount wraps signOut() in switching.run() across BroadcastChannel session handovers; only a real multi-tab browser proves an in-flight sign-out 503 or 200 reply arriving after Bob->Charlie is dropped without alerting or resetting Charlie's view.
  test(
    "drops an in-flight sign-out reply on the ceremony page after another tab switches passenger",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(page, en["account.create"]).click();
      await main(page).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const link = await (await appOf(page, "Cheap Trains", isolatedSite, isolatedTopology))();

      const other = await context.newPage();
      const otherDevice = await addDevice(context, other);
      await other.goto(`${isolatedSite}/account`, { waitUntil: "networkidle" });
      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();

      await page.goto(link, { waitUntil: "networkidle" });
      await said(page, en["ceremony.closed.unknown"]);

      // Phase 1: Bob's sign-out hangs in flight, Tab 2 switches Bob -> Charlie, then Bob's 503 arrives.
      const heldError = await holdReply(page, "**/api/auth/sign-out", "POST", { status: 503, json: { code: "unavailable" } });
      await button(page, en["account.switchAccount"]).click();
      await heldError.asked;

      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await otherDevice.swap();
      await button(other, en["account.create"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      const charlie = (await asPage(other, newcomer(), isolatedSite)("/api/account")).body.account;
      const charlieLabel = t("en-GB", "ceremony.signedInPasskey", { label: charlie.passkeys[0].label, id: charlie.userId.slice(-6) });

      await said(page, charlieLabel);
      await heldError.release();
      expect(await main(page).getByRole("alert").count()).toBe(0);
      await said(page, charlieLabel);

      // Phase 2: Charlie's sign-out hangs in flight, Tab 2 signs Charlie out and back in, then the delayed 200 arrives.
      await page.unroute("**/api/auth/sign-out");
      const heldOk = await holdReply(page, "**/api/auth/sign-out", "POST", { status: 200, json: { signedOut: true } });
      await button(page, en["account.switchAccount"]).click();
      await heldOk.asked;

      await button(other, en["account.signOut"]).click();
      await main(other).getByRole("heading", { name: en["account.signIn"], exact: true }).waitFor();
      await said(page, en["ceremony.signInFirst"]);
      await button(other, en["account.signInPasskey"]).click();
      await main(other).getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
      await other.close();
      await page.bringToFront();

      await said(page, charlieLabel);
      await page.waitForLoadState("networkidle");
      let accountReads = 0;
      const countAccountRead = (req: { method: () => string; url: () => string }) => {
        if (req.method() === "GET" && new URL(req.url()).pathname === "/api/account") accountReads += 1;
      };
      page.on("request", countAccountRead);
      await heldOk.release();
      page.off("request", countAccountRead);

      expect(accountReads).toBe(0);
      expect(await main(page).getByRole("alert").count()).toBe(0);
      await said(page, charlieLabel);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
