/** The concierge's drawer and page in real Chrome, over the built Workers answering by rule. See `ui-layout.test.ts`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { DICTIONARIES, type Locale, t } from "../src/lib/i18n.ts";
import { addDevice, ALL_CLEAN, CLEAN, defectsBySkin, defectsByWidth, dismissBackfill, holdReply, launchBrowser, leave, listen, listenForActs, settled, signInElsewhere, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 120_000;
const PHONE = { width: 375, height: 812 } as const;
const SCREEN = process.env.UI_DESK ? ({ width: 1280, height: 840 } as const) : PHONE;
const sweep = async (page: Page) => (process.env.UI_FRAMES ? ALL_CLEAN : defectsByWidth(page));
const skinSweep = async (page: Page) => (process.env.UI_FRAMES ? CLEAN : defectsBySkin(page));
const RESULTS = "/results?from=PAD&to=CDF&date=2027-01-12&time=10:00&adults=1&children=0&type=single";
const TRIP = { from: "London Paddington", to: "Cardiff Central" } as const;
const TRIP_CY = { from: "Llundain Paddington", to: "Caerdydd Canolog" } as const;
const EN = DICTIONARIES["en-GB"];

const browser = await launchBrowser();
let topology: TopologyHandle;
const site = () => `http://localhost:${new URL(topology.url).port}`;

interface Visit {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly noise: readonly string[];
  /** Every body sent to the concierge. */
  readonly asked: readonly string[];
}

async function visit(path: string, locale: Locale = "en-GB", storage?: Awaited<ReturnType<BrowserContext["storageState"]>>, viewport = SCREEN): Promise<Visit> {
  const context = await browser!.newContext({
    viewport,
    hasTouch: viewport.width <= 480,
    reducedMotion: "reduce",
    extraHTTPHeaders: newcomer(),
    ...(storage ? { storageState: storage } : {}),
  });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(15_000);
  const page = await watched(context);
  const noise = listen(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chat/stream")) asked.push(request.postData() ?? "");
  });
  const hydrated = page.waitForResponse("**/api/account");
  await page.goto(`${site()}${path}`, { waitUntil: "networkidle" });
  await hydrated;
  return { context, page, noise, asked };
}

/** Reloads and waits for React hydration (signalled by `AppStateProvider`'s mount `/api/account` read). */
const reload = async (page: Page) => {
  const hydrated = page.waitForResponse("**/api/account");
  await page.reload({ waitUntil: "networkidle" });
  await hydrated;
};

const drawer = (page: Page, locale: Locale = "en-GB") => page.getByRole("dialog", { name: DICTIONARIES[locale]["chat.title"] });
const openHelp = async (page: Page, locale: Locale = "en-GB") => {
  await page.getByRole("button", { name: DICTIONARIES[locale]["chat.help"], exact: true }).click();
  await drawer(page, locale).waitFor();
  // Wait for the drawer's 150ms reduced-motion open fade to reach opacity 1 before interacting or filming.
  await settled(page);
};
const answered = (page: Page) => page.locator('[data-turn="done"]').last().waitFor();
const isFocused = (element: Element) => element === document.activeElement;
const stream = (...events: readonly unknown[]) => ({
  status: 200,
  contentType: "text/event-stream; charset=utf-8",
  body: [...events.map((event) => JSON.stringify(event)), "[DONE]"].map((line) => `data: ${line}\n\n`).join(""),
});

const lookup = (id: string, data: unknown) => [
  { type: "tool_call", id, tool: "rail_lookup_policy" },
  { type: "tool_result", id, tool: "rail_lookup_policy", ok: true, provenance: "unstated", data },
];

/** Buys from the drawer on a results page, and ends with the ticket in the wallet. */
async function buy(page: Page, locale: Locale = "en-GB"): Promise<string> {
  const T = DICTIONARIES[locale];
  const names = locale === "en-GB" ? TRIP : TRIP_CY;
  await openHelp(page, locale);
  await drawer(page, locale).getByRole("button", { name: t(locale, "chat.askBuy", names) }).click();
  const offer = drawer(page, locale).locator('[data-offer="rail:ticket_issue"]');
  await offer.getByRole("radio", { name: T["chat.sign.signer.test"] }).waitFor();
  await offer.getByRole("button", { name: new RegExp(T["chat.sign.buyButton"].split("{")[0]!) }).click();
  await offer.getByRole("link", { name: T["chat.sign.wallet"] }).waitFor();
  return /[A-Z0-9]{11}/.exec(await offer.innerText())![0];
}

describe.skipIf(browser === null)("the concierge in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology({ pinned: true, concierge: true });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const locale of ["en-GB", "cy-GB"] as const) {
    // admits: integration: focus, the top layer, a streamed answer, a page change and contrast in every skin meet only in a browser.
    test(
      `Help opens on the composer, answers with cards, and keeps the conversation through closing and /support, in ${locale}`,
      async () => {
        const T = DICTIONARIES[locale];
        const { page, context, noise, asked } = await visit(RESULTS, locale);
        const help = page.getByRole("button", { name: T["chat.help"], exact: true });
        await openHelp(page, locale);
        const sheet = drawer(page, locale);
        const composer = sheet.getByRole("textbox", { name: T["chat.message"] });
        await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
        expect(await skinSweep(page)).toEqual(CLEAN);

        const names = locale === "en-GB" ? TRIP : TRIP_CY;
        await sheet.getByRole("button", { name: t(locale, "chat.askSplit", names) }).click();
        await sheet.getByRole("group", { name: T["chat.tool.rail_search_split_tickets"] }).getByText(T["chat.split.noFee"]).waitFor();
        await answered(page);
        if (locale === "cy-GB") {
          const splitText = await sheet.locator('[data-turn="done"]').first().innerText();
          expect(splitText).toContain("Maw, 12 Ion");
          expect(splitText).toContain("Llundain Paddington");
          expect(splitText).toContain("Caerdydd Canolog");
          expect(splitText).not.toContain("Tue 12 Jan");
          expect(splitText).not.toContain("London Paddington");
          expect(splitText).not.toContain("Cardiff Central");
        }
        await composer.fill(t(locale, "chat.askLate", names));
        await composer.press("Enter");
        const board = sheet.getByRole("group", { name: T["chat.tool.rail_live_departures"] });
        await board.locator('[data-provenance="sample"]').waitFor();
        await page.locator('[data-turn="done"]').nth(1).waitFor();
        expect(await page.evaluate(() => window.innerWidth)).toBe(SCREEN.width);
        expect(await sheet.isVisible()).toBe(true);
        if (locale === "cy-GB") {
          const boardText = await board.innerText();
          expect(boardText).toContain("Abertawe");
          expect(boardText).toContain("Caerdydd Canolog");
          expect(boardText).not.toContain("Swansea");
          expect(boardText).not.toContain("Cardiff Central");
        }
        expect(await page.locator('[data-turn="done"]').nth(1).evaluate((turn) => turn.getBoundingClientRect().top / innerHeight)).toBeLessThan(0.5);
        expect(asked.map((body) => JSON.parse(body))).toEqual([
          expect.objectContaining({ locale, route: { page: "results", from: "PAD", to: "CDF", date: "2027-01-12" } }),
          expect.objectContaining({ locale, messages: [expect.anything(), expect.objectContaining({ role: "assistant" }), expect.anything()] }),
        ]);
        expect(await sheet.getByRole("log").getAttribute("aria-live")).toBe("polite");
        expect(await sweep(page)).toEqual(ALL_CLEAN);

        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "hidden" });
        await settled(page);
        expect(await help.evaluate(isFocused)).toBe(true);
        await openHelp(page, locale);
        expect(await sheet.locator("[data-turn]").count()).toBe(2);

        await sheet.getByRole("link", { name: T["chat.fullPage"] }).click();
        await page.waitForURL("**/support?**");
        await sheet.waitFor({ state: "hidden" });
        expect(await page.getByRole("main").locator("[data-turn]").count()).toBe(2);
        expect(await sweep(page)).toEqual(ALL_CLEAN);
        expect(noise).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: the signature is made in the page, sold by the ticketing system and kept from the concierge, across six Workers.
  test(
    "an offer is signed in the page, a lost reply is asked for again with the same signature, and the concierge never sees it",
    async () => {
      const { page, context, asked } = await visit(RESULTS);
      const proofs: string[] = [];
      const sold: string[] = [];
      let isFirst = true;
      await page.route("**/api/tickets/issue", async (route: Route) => {
        const reply = await route.fetch();
        proofs.push(JSON.stringify(JSON.parse(route.request().postData()!).mandate));
        sold.push(((await reply.json()) as { eticket: { utn: string } }).eticket.utn);
        if (!isFirst) return route.fulfill({ response: reply });
        isFirst = false;
        return route.abort();
      });
      await openHelp(page);
      await drawer(page).getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
      const offer = drawer(page).locator('[data-offer="rail:ticket_issue"]');
      await offer.getByRole("button", { name: /^Sign and buy for £/ }).click();
      await offer.getByText(EN["chat.sign.resendNote"]).waitFor();
      expect(await skinSweep(page)).toEqual(CLEAN);

      // The offer is held above the drawer, so closing it does not ask for a second signature.
      await page.keyboard.press("Escape");
      await openHelp(page);
      await offer.getByRole("button", { name: EN["chat.sign.resend"] }).click();
      await offer.getByText(t("en-GB", "chat.sign.bought", { utn: sold[0]! })).waitFor();
      expect(proofs).toHaveLength(2);
      expect(new Set(proofs).size).toBe(1);
      expect(new Set(sold).size).toBe(1);
      expect(await offer.getByRole("button").count()).toBe(0);

      await drawer(page).getByRole("textbox").fill("How do I get assistance?");
      await drawer(page).getByRole("button", { name: EN["chat.send"] }).click();
      await page.locator('[data-turn="done"]').nth(1).waitFor();
      expect(asked).toHaveLength(2);
      for (const body of asked) {
        expect(Object.keys(JSON.parse(body)).toSorted()).toEqual(["locale", "messages", "route", "sessionId"]);
        expect(body).not.toMatch(/mandate|webauthn|signature|public_key/i);
      }
      await offer.getByRole("link", { name: EN["chat.sign.wallet"] }).click();
      await page.waitForURL("**/tickets");
      await page.getByRole("main").getByRole("article").first().waitFor();
      expect(await page.getByRole("main").getByRole("article").count()).toBe(1);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: what one conversation wrote down and what the next one offers meet only in the page's storage.
  test(
    "a purchase with no reply is written down, and a new conversation will not sell the same train again",
    async () => {
      const { page, context } = await visit(RESULTS);
      await page.route("**/api/tickets/issue", async (route: Route) => {
        await route.fetch();
        return route.abort();
      });
      await openHelp(page);
      const sheet = drawer(page);
      const askBuy = () => sheet.getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
      const offer = sheet.locator('[data-offer="rail:ticket_issue"]');
      const buyButton = offer.getByRole("button", { name: /^Sign and buy for £/ });
      await askBuy();
      await buyButton.click();
      await offer.getByText(EN["chat.sign.resendNote"]).waitFor();
      await sheet.getByRole("button", { name: EN["chat.restart"] }).click();
      await askBuy();
      await offer.getByText(EN["order.held"]).waitFor();
      expect(await buyButton.count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: blocked storage makes sendOrder propagate a raw 409 order_reconciling instead of OrderOpenError, and only the browser flow exercises ConciergeState keeping the signed Mandate.
  test(
    "with blocked storage, a 409 order_reconciling keeps the signed Mandate and resends the same request_id",
    async () => {
      const { page, context } = await visit(RESULTS);
      await page.evaluate(() => {
        const { setItem } = Storage.prototype;
        Storage.prototype.setItem = function (name, value) {
          if (name === "open-gbr:pending-orders:v1") throw new DOMException("full", "QuotaExceededError");
          setItem.call(this, name, value);
        };
      });
      const seenRequestIds: string[] = [];
      let isFirst = true;
      await page.route("**/api/tickets/issue", async (route: Route) => {
        const body = JSON.parse(route.request().postData()!) as { mandate: { root: { request: { request_id: string } } } };
        seenRequestIds.push(body.mandate.root.request.request_id);
        if (isFirst) {
          isFirst = false;
          return route.fulfill({
            status: 409,
            contentType: "application/problem+json",
            body: JSON.stringify({ code: "order_reconciling", detail: "We are checking your ticket with the railway." }),
          });
        }
        return route.continue();
      });
      await openHelp(page);
      await drawer(page).getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
      const offer = drawer(page).locator('[data-offer="rail:ticket_issue"]');
      await offer.getByRole("button", { name: /^Sign and buy for £/ }).click();
      await offer.getByText(EN["refusal.order_reconciling"]).waitFor();
      await offer.getByText(EN["chat.sign.resendNote"]).waitFor();
      expect(await page.evaluate(() => localStorage.getItem("open-gbr:pending-orders:v1"))).toBeNull();
      await offer.getByRole("button", { name: EN["chat.sign.resend"] }).click();
      await offer.getByRole("link", { name: EN["chat.sign.wallet"] }).waitFor();
      expect(seenRequestIds).toHaveLength(2);
      expect(new Set(seenRequestIds).size).toBe(1);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: an account's passkey, its vault, the barcode in the wallet and the claim meet only in a browser with an authenticator.
  test(
    "a signed-in passenger claims Delay Repay with the account's own passkey, and signing out ends the conversation",
    async () => {
      const { page, context, asked } = await visit(RESULTS);
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
      });
      const utn = await buy(page);
      await drawer(page).getByRole("link", { name: EN["chat.sign.wallet"] }).click();
      await page.getByRole("main").getByRole("link", { name: EN["wallet.signInLink"] }).click();
      await page.getByRole("main").getByRole("button", { name: EN["account.create"], exact: true }).click();
      await page.getByRole("main").getByRole("button", { name: EN["wallet.save"], exact: true }).click();
      await page.getByText(EN["wallet.saved"]).waitFor();

      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await openHelp(page);
      await drawer(page).getByRole("button", { name: EN["chat.askClaim"] }).click();
      await drawer(page).getByRole("group", { name: EN["chat.tool.rail_check_delay_repay"] }).getByText(EN["chat.delay.unknown"]).first().waitFor();
      const offer = drawer(page).locator('[data-offer="rail:delay_repay"]').first();
      await offer.getByText(utn).waitFor();
      expect(await offer.getByRole("radio", { name: EN["chat.sign.signer.vault"] }).isChecked()).toBe(true);
      expect(await skinSweep(page)).toEqual(CLEAN);
      const sent = page.waitForRequest("**/api/tickets/delay-repay");
      await offer.getByRole("button", { name: EN["chat.sign.claimButton"] }).click();
      await offer.getByText(/^Paid £/).waitFor();
      expect(await offer.evaluate(isFocused)).toBe(true);
      expect(JSON.parse((await sent).postData()!).mandate.root.webauthn.rpId).toBe("localhost");
      for (const body of asked) expect(body).not.toMatch(/mandate|webauthn|signature|barcode/i);

      // By links and not by address, since a new page would have forgotten the conversation anyway.
      await drawer(page).getByRole("button", { name: EN["chat.close"] }).click();
      await page.getByRole("button", { name: EN["a11y.menu"], exact: true }).click();
      await page.getByRole("dialog", { name: EN["a11y.menu"] }).getByRole("link", { name: EN["nav.account"], exact: true }).click();
      const signOut = page.getByRole("main").getByRole("button", { name: EN["account.signOut"], exact: true });
      await signOut.waitFor();
      await openHelp(page);
      expect(await drawer(page).locator("[data-turn]").count()).toBe(1);
      await page.keyboard.press("Escape");
      await signOut.click();
      await page.getByRole("main").getByRole("button", { name: EN["account.create"], exact: true }).waitFor();
      await openHelp(page);
      expect(await drawer(page).locator("[data-turn]").count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: who is signed in, a request still on its way and the wallet's upload meet only in a browser.
  test(
    "another passenger in the same page gets a new conversation, with nothing of the last one still running",
    async () => {
      const { page, context, asked } = await visit(RESULTS);
      let passenger: string | null = "usr_01J00000000000000000000001";
      await context.route("**/api/account", (route) =>
        route.fulfill({ json: { data: { account: passenger === null ? null : { userId: passenger, email: null, passkeys: [] } } } }),
      );
      await context.route("**/api/account/*", (route) => route.fulfill({ json: { data: [] } }));
      const uploads: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/api/account/tickets/import")) uploads.push(request.url());
      });
      /** What a return to the page does when another passenger's session has taken the last one's place. */
      const become = async (next: string | null) => {
        passenger = next;
        const read = page.waitForResponse("**/api/account");
        await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
        await read;
      };
      await reload(page);
      await openHelp(page);
      const sheet = drawer(page);
      await sheet.getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
      const offer = sheet.locator('[data-offer="rail:ticket_issue"]');
      await answered(page);

      const issue = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      await page.route("**/api/tickets/issue", async (route) => {
        const reply = await route.fetch();
        await issue.promise;
        await route.fulfill({ response: reply });
      });
      await page.route("**/api/chat/stream", async (route) => {
        await answer.promise;
        await route.abort().catch(() => undefined);
      });
      const signed = page.waitForRequest("**/api/tickets/issue");
      await offer.getByRole("button", { name: /^Sign and buy for £/ }).click();
      await signed;
      await sheet.getByRole("textbox").fill("help");
      await sheet.getByRole("button", { name: EN["chat.send"] }).click();
      await sheet.getByRole("button", { name: EN["chat.stop"] }).waitFor();
      const dropped = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/chat/stream"));

      await become("usr_01J00000000000000000000002");
      await dropped;
      await page.waitForFunction(() => document.querySelectorAll("[data-turn]").length === 0);
      const sold = page.waitForResponse("**/api/tickets/issue");
      issue.resolve();
      await sold;
      answer.resolve();
      await page.unroute("**/api/chat/stream");
      await sheet.getByRole("textbox").fill("help");
      await sheet.getByRole("button", { name: EN["chat.send"] }).click();
      await answered(page);
      const [first, , last] = asked.map((body) => JSON.parse(body) as { sessionId: string; messages: unknown[] });
      expect(last!.sessionId).not.toBe(first!.sessionId);
      expect(last!.messages).toHaveLength(1);
      expect(await sheet.locator("[data-offer]").count()).toBe(0);
      // The ticket was paid for, so the device keeps it. It is not the next passenger's to hold in their account.
      await page.waitForFunction(() => localStorage.getItem("open-gbr:offline-tickets:v1")?.includes('"utn"'));
      expect(uploads).toEqual([]);

      await become(null);
      await page.waitForFunction(() => document.querySelectorAll("[data-turn]").length === 0);
      await sheet.getByRole("textbox").fill("help");
      await sheet.getByRole("button", { name: EN["chat.send"] }).click();
      await answered(page);
      expect((JSON.parse(asked.at(-1)!) as { sessionId: string }).sessionId).not.toBe(last!.sessionId);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a refusal that arrives after the passenger has moved to a page that shows no notice reaches the next page that does only through the real router and provider, which only a browser carries.
  test(
    "a refusal to save a bought ticket, met on a page with no notice, is not shown on the next page",
    async () => {
      const { page, context } = await visit(RESULTS);
      await context.route("**/api/account", (route) =>
        route.fulfill({ json: { data: { account: { userId: "usr_01J00000000000000000000001", email: null, passkeys: [] } } } }),
      );
      await context.route("**/api/account/*", (route) => route.fulfill({ json: { data: [] } }));
      await context.route("**/api/account/tickets/import", (route) =>
        route.fulfill({ status: 409, contentType: "application/problem+json", json: { code: "passenger_changed", title: "Passenger changed", status: 409 } }),
      );
      await reload(page);
      await openHelp(page);
      const sheet = drawer(page);
      await sheet.getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
      const offer = sheet.locator('[data-offer="rail:ticket_issue"]');
      await answered(page);

      const issue = Promise.withResolvers<void>();
      await page.route("**/api/tickets/issue", async (route) => {
        const reply = await route.fetch();
        await issue.promise;
        await route.fulfill({ response: reply });
      });
      const signed = page.waitForRequest("**/api/tickets/issue");
      await offer.getByRole("button", { name: /^Sign and buy for £/ }).click();
      await signed;

      // The sale is still on its way when the passenger opens a page that has no place to say a save was refused.
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: EN["a11y.menu"], exact: true }).click();
      await page.getByRole("dialog", { name: EN["a11y.menu"] }).getByRole("link", { name: EN["nav.proofs"], exact: true }).click();
      await page.waitForURL("**/proofs");
      await page.getByRole("heading", { level: 1, name: EN["aztec.heading"] }).waitFor();
      const refused = page.waitForResponse("**/api/account/tickets/import");
      issue.resolve();
      expect((await refused).status()).toBe(409);

      // The notice may show for a moment before something else removes it, so the page is watched from here on.
      await page.evaluate((words) => {
        const seen: string[] = [];
        Object.assign(window, { refusalsSeen: seen });
        new MutationObserver(() => {
          for (const alert of document.querySelectorAll('[role="alert"]')) if (alert.textContent?.includes(words)) seen.push(words);
        }).observe(document.body, { childList: true, subtree: true });
      }, EN["refusal.passenger_changed"]);
      await page.getByRole("button", { name: EN["a11y.menu"], exact: true }).click();
      await page.getByRole("dialog", { name: EN["a11y.menu"] }).getByRole("link", { name: EN["nav.tickets"], exact: true }).click();
      await page.waitForURL("**/tickets");
      await page.getByRole("main").getByRole("article").first().waitFor();
      expect(await page.evaluate(() => (window as unknown as { refusalsSeen: string[] }).refusalsSeen)).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: aborting a fetch, a dead network and a refusal reach the page as three different failures.
  test(
    "an answer can be stopped and asked for again, and a refusal says why",
    async () => {
      const { page, context } = await visit("/support?from=PAD&to=CDF", "cy-GB");
      const T = DICTIONARIES["cy-GB"];
      const main = page.getByRole("main");
      const ask = async () => {
        await main.getByRole("textbox").fill("help");
        await main.getByRole("button", { name: T["chat.send"] }).click();
      };
      const held = Promise.withResolvers<void>();
      await page.route("**/api/chat/stream", async (route) => {
        await held.promise;
        await route.abort().catch(() => undefined);
      });
      await ask();
      await main.getByRole("button", { name: T["chat.stop"] }).click();
      await main.getByText(T["chat.stopped"]).waitFor();
      held.resolve();
      await page.unroute("**/api/chat/stream");

      await page.route("**/api/chat/stream", (route) =>
        route.fulfill({ status: 429, contentType: "application/problem+json", body: '{"code":"chat_budget_exhausted","detail":"x"}' }),
      );
      await main.getByRole("button", { name: T["chat.retry"] }).click();
      await main.getByText(T["refusal.chat_budget_exhausted"]).waitFor();
      expect(await skinSweep(page)).toEqual(CLEAN);
      await page.unroute("**/api/chat/stream");

      await main.getByRole("button", { name: T["chat.retry"] }).click();
      await answered(page);
      expect(await main.locator("[data-turn]").count()).toBe(1);
      await main.getByRole("button", { name: T["chat.restart"] }).click();
      expect(await main.locator("[data-turn]").count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a rule the concierge cites, and one it will not decide, are read from a stream and handed to the clipboard by the page.
  test(
    "a cited rule reads in Welsh, and a question it will not decide is copied for a person",
    async () => {
      const { page, context } = await visit("/support", "cy-GB");
      const T = DICTIONARIES["cy-GB"];
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const citation = { source: "NRCoT", clause: "14.2", summary: "In English" };
      const escalation = {
        conversationSummary: "Gwirio cyfyngiad amser \u2014 tocyn Allfrig, tr\u00ean 17:00.",
        abstentionReason: "unknown_restriction_code",
        citations: [citation],
        warnings: [],
      };
      await page.route("**/api/chat/stream", (route) =>
        route.fulfill(
          stream(
            { type: "open", mode: "model", signedIn: false },
            ...lookup("a", {
              abstained: false,
              outcome: "permitted",
              answer: "Mae\u2019r tr\u00ean yn galw ym mhob gorsaf lle rydych yn newid tocynnau.",
              citations: [citation],
              warnings: [],
            }),
            ...lookup("b", { abstained: true, reason: "unknown_restriction_code", citations: [citation], warnings: [], escalation }),
            { type: "done", finish: "complete", turnsLeft: 3 },
          ),
        ),
      );
      const main = page.getByRole("main");
      await main.getByRole("textbox").fill("cymorth, a@b.co");
      await main.getByRole("textbox").press("Enter");
      await answered(page);
      const cards = main.getByRole("group", { name: T["chat.policy.heading"] });
      expect(await cards.count()).toBe(2);
      expect(await cards.first().innerText()).toContain("Gellir cyfuno tocynnau");
      expect(await cards.first().innerText()).toContain("Mae\u2019r tr\u00ean yn galw");
      expect(await cards.nth(1).innerText()).toContain(T["chat.policy.abstained"]);
      expect(await cards.nth(1).innerText()).toContain("Gwirio cyfyngiad amser");
      await main.getByRole("button", { name: T["chat.person.heading"] }).click();
      await main.getByText(/: cymorth, \[email\]/).waitFor();
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      await cards.nth(1).getByRole("button", { name: T["chat.person.copyJson"] }).click();
      expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(escalation);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  for (const locale of ["en-GB", "cy-GB"] as const) {
    // admits: integration: only a browser can lose its network with the page already open.
    test(
      `with no signal Help still shows the wallet's ticket numbers and the rules, in ${locale}`,
      async () => {
        const T = DICTIONARIES[locale];
        const { page, context, asked } = await visit(RESULTS, locale);
        const utn = await buy(page, locale);
        const before = asked.length;
        await drawer(page, locale).getByRole("button", { name: T["chat.close"] }).click();
        await context.setOffline(true);
        await openHelp(page, locale);
        const sheet = drawer(page, locale);
        await sheet.getByRole("group", { name: T["chat.offline.heading"] }).waitFor();
        await sheet.getByRole("group", { name: T["chat.offline.tickets"] }).getByText(utn).waitFor();
        expect(await sheet.getByRole("group", { name: T["chat.policy.heading"] }).getByRole("term").count()).toBe(6);
        expect(await sheet.getByRole("textbox").count()).toBe(0);
        expect(await sheet.locator('[aria-busy="true"]').count()).toBe(0);
        expect(await skinSweep(page)).toEqual(CLEAN);
        expect(asked).toHaveLength(before);
        await context.setOffline(false);
        await sheet.getByRole("textbox", { name: T["chat.message"] }).waitFor();
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: inline Passenger Assist status/timeout cards, Slide 11 order recovery cards, and Mandate-signed change/refund cards meet across Help drawer, /support, localStorage and seven Workers only in real Chrome.
  test(
    "shows Passenger Assist status, Slide 11 order recovery, and signs change and refund Mandate cards out of band",
    async () => {
      const futureDays = 7 + ((6 - new Date(Date.now() + 7 * 86_400_000).getUTCDay() + 7) % 7);
      const futureDate = new Date(Date.now() + futureDays * 86_400_000).toISOString().slice(0, 10);
      const { page, context, asked, noise } = await visit(
        `/results?from=PAD&to=CDF&date=${futureDate}&time=10:00&adults=1&children=0&type=single`,
        "en-GB",
      );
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

      // Sign in first so tickets bought go straight into the passenger's vault.
      await page.goto(`${site()}/account`, { waitUntil: "networkidle" });
      await page.getByRole("main").getByRole("button", { name: EN["account.create"], exact: true }).click();
      await page.getByRole("main").getByRole("button", { name: EN["account.signOut"], exact: true }).waitFor();

      // Buy an Off-Peak single (refundable by choice and changeable before departure) via Checkout.
      await page.goto(`${site()}/results?from=PAD&to=CDF&date=${futureDate}&time=10:00&adults=1&children=0&type=single`, { waitUntil: "networkidle" });
      const offPeakPrefix = EN["results.chooseFare"].replace("{band}", EN["fare.offPeak"]).replace("{travelClass}", EN["fare.standard"]).split("{")[0]!;
      await page.getByRole("main").getByRole("button", { name: new RegExp(`^${offPeakPrefix}£`) }).click();
      await page.waitForURL(/[?&]fare=/);
      await page.getByRole("main").getByRole("link", { name: EN["results.continue"] }).click();
      await page.getByRole("main").getByRole("button", { name: EN["checkout.test"] }).click();
      await page.getByRole("dialog", { name: EN["demo.modalTitle"] }).getByRole("button", { name: EN["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await page.getByRole("main").getByRole("article").first().waitFor();

      // Request Passenger Assist on the ticket and wait for confirmation.
      await page.getByRole("main").getByRole("button", { name: EN["assist.heading"] }).click();
      await page.getByRole("main").getByRole("checkbox", { name: EN["saved.assist.ramp"] }).click();
      await page.getByRole("main").getByRole("button", { name: EN["assist.send"] }).click();
      await page.getByRole("main").getByText(EN["assist.confirmed"]).waitFor();

      // 1. Help drawer: Passenger Assist status card (confirmed) + out-of-band rail:ticket_change OfferCard.
      await openHelp(page);
      const sheet = drawer(page);
      await sheet.getByRole("button", { name: EN["chat.askAssistStatus"] }).click();
      const assistCard = sheet.getByRole("group", { name: EN["chat.tool.rail_get_assist_status"] });
      await assistCard.locator('[data-assist-status="confirmed"]').waitFor();
      await assistCard.getByText(EN["assist.confirmed"]).waitFor();
      await answered(page);
      expect(await skinSweep(page)).toEqual(CLEAN);

      await sheet.getByRole("button", { name: EN["chat.askChange"] }).click();
      const changeCard = sheet.locator('[data-offer="rail:ticket_change"]');
      await changeCard.getByRole("button", { name: new RegExp(`^${EN["chat.sign.changeButton"].split("{")[0]!}£`) }).waitFor();
      expect(await skinSweep(page)).toEqual(CLEAN);
      const changeSent = page.waitForRequest("**/api/tickets/change");
      await changeCard.getByRole("button", { name: new RegExp(`^${EN["chat.sign.changeButton"].split("{")[0]!}£`) }).click();
      await changeSent;
      await changeCard.getByRole("link", { name: EN["chat.sign.wallet"] }).waitFor();
      expect(await changeCard.innerText()).toContain("changed to");

      // Verify the replacement ticket stored in the offline wallet carries real ride legs (non-empty, real TOC).
      const storedAfterChange = await page.evaluate(() => {
        const raw = localStorage.getItem("open-gbr:offline-tickets:v1");
        return raw ? (JSON.parse(raw) as { utn: string; ended?: unknown; trip?: { legs?: { tocName: string }[] } }[]) : [];
      });
      const replacement = storedAfterChange.find((entry) => entry.ended === undefined);
      expect(replacement?.trip?.legs?.length).toBeGreaterThan(0);
      expect(replacement?.trip?.legs?.[0]?.tocName).toBe("Great Western Railway");

      // 2. Open /support: refund the replacement ticket out of band via rail:ticket_refund OfferCard.
      await sheet.getByRole("link", { name: EN["chat.fullPage"] }).click();
      await page.waitForURL("**/support**");
      const main = page.getByRole("main");
      await main.getByRole("textbox").fill(EN["chat.askRefund"]);
      await main.getByRole("button", { name: EN["chat.send"] }).click();
      const refundCard = main.locator('[data-offer="rail:ticket_refund"]');
      await refundCard.getByRole("button", { name: new RegExp(`^${EN["chat.sign.refundButton"].split("{")[0]!}£`) }).waitFor();
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      const refundSent = page.waitForRequest("**/api/tickets/refund");
      await refundCard.getByRole("button", { name: new RegExp(`^${EN["chat.sign.refundButton"].split("{")[0]!}£`) }).click();
      await refundSent;
      await refundCard.getByRole("link", { name: EN["chat.sign.wallet"] }).waitFor();
      expect(await refundCard.innerText()).toContain("refunded");

      // 3. Inline Slide 11 recovery card (issued + out-of-band Collect ticket pickup) & dual pending_timeout Assist card on /support.
      const orderKey = "sale:0123456789abcdef0123456789abcdef";
      const pickupSecret = "SECRET_PICKUP_VALUE_MUST_NEVER_REACH_CHAT_1";
      const pickedUtn = "ZZPICKUP001";
      await page.evaluate(
        ([key, secret, date]) => {
          localStorage.setItem(
            "open-gbr:pending-orders:v1",
            JSON.stringify([
              {
                reconcileKey: key,
                pickupSecret: secret,
                savedAtIso: new Date().toISOString(),
                trip: {
                  from: "PAD",
                  to: "CDF",
                  date,
                  departure: "10:00",
                  arrival: "11:48",
                  farePence: 6020,
                  ticketCode: "SOS",
                  ticketName: "Off-Peak Single",
                  travelClass: "standard",
                  couponType: "single",
                  adults: 1,
                  children: 0,
                  passengerName: "",
                  seats: { quiet: false, table: false, window: false, power: false },
                  signer: "test",
                },
              },
            ]),
          );
          window.dispatchEvent(new Event("storage"));
        },
        [orderKey, pickupSecret, futureDate] as const,
      );
      await reload(page);
      await page.route(`**/api/orders/${encodeURIComponent(orderKey)}/status`, (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: { reconcileKey: orderKey, status: "issued", updatedAt: "2027-01-12T08:15:00Z" } }),
        }),
      );
      const pickupRequests: string[] = [];
      await page.route("**/api/orders/pickup", async (route) => {
        pickupRequests.push(route.request().postData() ?? "");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            data: {
              reconcileKey: orderKey,
              status: "issued",
              updatedAt: "2027-01-12T08:15:00Z",
              ticket: { utn: pickedUtn, barcode233: "9".repeat(233), totalPence: 6020 },
            },
          }),
        });
      });
      await page.route("**/api/chat/stream", (route) =>
        route.fulfill(
          stream(
            { type: "open", mode: "deterministic", signedIn: true },
            { type: "tool_call", id: "ord1", tool: "rail_check_order_status" },
            {
              type: "tool_result",
              id: "ord1",
              tool: "rail_check_order_status",
              ok: true,
              provenance: "live",
              data: { reconcileKey: orderKey, status: "issued", updatedAt: "2027-01-12T08:15:00Z" },
            },
            { type: "tool_call", id: "ast1", tool: "rail_get_assist_status" },
            {
              type: "tool_result",
              id: "ast1",
              tool: "rail_get_assist_status",
              ok: true,
              provenance: "live",
              data: {
                utn: "ZZ123456789",
                requests: [
                  {
                    requestId: "11111111-2222-4333-8444-555555555555",
                    utn: "ZZ123456789",
                    leg: "outward",
                    date: futureDate,
                    status: "pending_timeout",
                    trains: [
                      { from: "PAD", to: "BRI", operator: "GW", departs: "10:00", acknowledged: true },
                      { from: "BRI", to: "CDF", operator: "GW", departs: "11:20", acknowledged: false },
                    ],
                    answerBy: "2027-01-12T08:00:00Z",
                    turnUpAndGo: "Turn up and go",
                  },
                  {
                    requestId: "66666666-7777-4888-8999-aaaaaaaaaaaa",
                    utn: "ZZ123456789",
                    leg: "return",
                    date: futureDate,
                    status: "pending_timeout",
                    trains: [{ from: "CDF", to: "PAD", operator: "GW", departs: "16:00", acknowledged: false }],
                    answerBy: "2027-01-12T14:00:00Z",
                    turnUpAndGo: "Turn up and go",
                  },
                ],
              },
            },
            { type: "text", delta: "Your ticket has been issued. Collect it from the card below." },
            { type: "done", finish: "complete", turnsLeft: 19 },
          ),
        ),
      );
      await main.getByRole("button", { name: EN["chat.askOrder"] }).click();
      const orderCard = main.locator('[data-order-status="issued"]');
      await orderCard.getByRole("button", { name: EN["chat.order.collect"] }).waitFor();
      // Dual pending_timeout requests must carry unique aria-labelledby / id attributes.
      const timeoutIds = await main.locator('[data-assist-status="pending_timeout"] section[aria-labelledby]').evaluateAll((els) =>
        els.map((el) => el.getAttribute("aria-labelledby")),
      );
      expect(timeoutIds).toHaveLength(2);
      expect(new Set(timeoutIds).size).toBe(2);
      // Clicking Collect ticket fetches /api/orders/pickup out of band, saves ticket to wallet, and forgets PendingOrder.
      await orderCard.getByRole("button", { name: EN["chat.order.collect"] }).click();
      await orderCard.getByText(EN["chat.order.collected"].replace("{utn}", pickedUtn)).waitFor();
      expect(pickupRequests).toHaveLength(1);
      expect(JSON.parse(pickupRequests[0]!)).toEqual({ reconcileKey: orderKey, pickupSecret });
      const walletAndPending = await page.evaluate((utn) => {
        const wallet = JSON.parse(localStorage.getItem("open-gbr:offline-tickets:v1") ?? "[]") as { utn: string }[];
        const pending = JSON.parse(localStorage.getItem("open-gbr:pending-orders:v1") ?? "[]") as unknown[];
        return { hasPicked: wallet.some((w) => w.utn === utn), pendingCount: pending.length };
      }, pickedUtn);
      expect(walletAndPending).toEqual({ hasPicked: true, pendingCount: 0 });
      expect(await sweep(page)).toEqual(ALL_CLEAN);

      // Verify zero Mandate bytes, barcodes or pickupSecrets ever crossed /api/chat/stream.
      for (const body of asked) {
        expect(body).not.toMatch(/mandate|webauthn|signature|public_key|barcode|pickupSecret/i);
        expect(body).not.toContain(pickupSecret);
      }
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: proves help routing, pure-rule provenance omission, closed staff summary, plain Advance quota copy, and reduced-motion SVG hover stroke parity in real Chrome over built Workers.
  test(
    "answers help and pure rules cleanly, keeps closed staff summaries, uses plain Advance copy, and keeps hovered icons legible under reduced motion",
    async () => {
      const { page, context, noise } = await visit("/support?from=PAD&to=CDF", "en-GB");
      const main = page.getByRole("main");
      const box = main.getByRole("textbox", { name: EN["chat.message"] });

      await box.fill("help");
      await box.press("Enter");
      await answered(page);
      expect(await main.locator('[data-turn="done"]').first().innerText()).toContain("I can look up fares");
      expect(await main.getByRole("group", { name: EN["chat.tool.rail_search_split_tickets"] }).count()).toBe(0);

      await box.fill("What are my rights if my train is cancelled?");
      await box.press("Enter");
      await main.locator('[data-turn="done"]').nth(1).waitFor();
      const cancelledCard = main.getByRole("group", { name: EN["chat.policy.heading"] }).first();
      expect(await cancelledCard.innerText()).toContain("Condition 28.3");
      expect(await cancelledCard.innerText()).not.toContain("source of the journey data is unknown");

      await box.fill("Is my off-peak ticket valid on the 17:00?");
      await box.press("Enter");
      await main.locator('[data-turn="done"]').nth(2).waitFor();
      const offPeakCard = main.getByRole("group", { name: EN["chat.policy.heading"] }).nth(1);
      const offPeakText = await offPeakCard.innerText();
      expect(offPeakText).toContain("Time restriction check \u2014 Off-Peak ticket, 17:00 train, London Paddington to Cardiff Central.");
      expect(offPeakText).not.toContain("source of the journey data is unknown");
      expect(await sweep(page)).toEqual(ALL_CLEAN);
      expect(noise).toEqual([]);
      await leave(context);

      // Verify desktop hover icon contrast under prefers-reduced-motion: reduce (Help, Wallet, Send, Remove all tickets) and plain Advance copy.
      const desk = await visit(RESULTS, "en-GB", undefined, { width: 1280, height: 840 });
      const resultsText = await desk.page.getByRole("main").innerText();
      expect(resultsText).toContain(EN["results.needsQuota"]);
      expect(resultsText).not.toContain("RARS2");

      const checkHoverIcon = async (locator: ReturnType<Page["locator"]>, label: string) => {
        await locator.scrollIntoViewIfNeeded();
        const rect = await locator.boundingBox();
        if (!rect) throw new Error(`missing box for ${label}`);
        await desk.page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await desk.page.waitForTimeout(20);
        const colors = await locator.evaluate((el) => {
          const svg = el.querySelector("svg");
          if (!svg) return null;
          return { buttonColor: getComputedStyle(el).color, svgStroke: getComputedStyle(svg).stroke };
        });
        expect(colors, label).not.toBeNull();
        expect(colors!.svgStroke, `${label} icon stroke matches button text color on hover`).toBe(colors!.buttonColor);
      };

      await checkHoverIcon(desk.page.getByRole("button", { name: EN["chat.help"], exact: true }), "Header Help");
      await checkHoverIcon(desk.page.getByRole("link", { name: new RegExp(EN["nav.wallet"]) }), "Header Wallet");
      await openHelp(desk.page);
      expect(await drawer(desk.page).evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      await checkHoverIcon(drawer(desk.page).getByRole("button", { name: EN["chat.send"], exact: true }), "Drawer Send");
      await drawer(desk.page).getByRole("button", { name: EN["chat.close"] }).click();
      await drawer(desk.page).waitFor({ state: "hidden" });
      await settled(desk.page);

      // Buy one test ticket so My Tickets renders the "Remove all tickets" danger button.
      await buy(desk.page);
      await drawer(desk.page).getByRole("link", { name: EN["chat.sign.wallet"] }).click();
      await desk.page.waitForURL("**/tickets");
      await desk.page.getByRole("heading", { level: 1, name: EN["nav.tickets"] }).waitFor();
      const removeAll = desk.page.getByRole("button", { name: EN["wallet.clear"], exact: true });
      await removeAll.waitFor();
      await checkHoverIcon(removeAll, "Wallet Remove all tickets");
      await desk.page.evaluate(() => window.scrollTo(0, 0));
      expect(desk.noise).toEqual([]);
      await leave(desk.context);
    },
    TIMEOUT_MS,
  );
});

// Own browser and topology so the main concierge suite stays under the gateway's 20 requests / 60s CHAT_LIMIT.
describe.skipIf(browser === null)("the concierge on session change", () => {
  let ownBrowser: Browser | null = null;
  let own: TopologyHandle;
  const ownSite = () => `http://localhost:${new URL(own.url).port}`;
  beforeAll(async () => {
    ownBrowser = await launchBrowser();
    own = await startWebTopology({ pinned: true, concierge: true });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await ownBrowser?.close();
    await own?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: ConciergeProvider ending on session switch, vault signer lookup and WebAuthn prompt meet only in a browser over the built Workers.
  test.each(["buy", "claim"] as const)(
    "a held signers reply during a concierge %s offer after another tab switches passenger opens no prompt",
    async (kind) => {
      const context = await ownBrowser!.newContext({ viewport: PHONE, hasTouch: true, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), "en-GB");
      context.setDefaultTimeout(15_000);
      const page = await watched(context);
      await addDevice(context, page);
      await page.goto(`${ownSite()}/account`, { waitUntil: "networkidle" });
      await page.getByRole("main").getByRole("button", { name: EN["account.create"], exact: true }).click();
      await page.getByRole("main").getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();

      await page.goto(`${ownSite()}${RESULTS}`, { waitUntil: "networkidle" });
      let held: Awaited<ReturnType<typeof holdReply>>;
      if (kind === "buy") {
        await openHelp(page);
        await drawer(page).getByRole("button", { name: t("en-GB", "chat.askBuy", TRIP) }).click();
        const offer = drawer(page).locator('[data-offer="rail:ticket_issue"]');
        await offer.getByRole("radio", { name: EN["chat.sign.signer.vault"] }).waitFor();
        held = await holdReply(page, "**/api/account/signers", "GET");
        await offer.getByRole("button", { name: /^Sign and buy for £/ }).click();
      } else {
        await buy(page);
        await page.goto(`${ownSite()}/tickets`, { waitUntil: "networkidle" });
        await openHelp(page);
        await drawer(page).getByRole("button", { name: EN["chat.askClaim"] }).click();
        await drawer(page).getByRole("group", { name: EN["chat.tool.rail_check_delay_repay"] }).getByText(EN["chat.delay.unknown"]).first().waitFor();
        const offer = drawer(page).locator('[data-offer="rail:delay_repay"]').first();
        await offer.getByRole("radio", { name: EN["chat.sign.signer.vault"] }).waitFor();
        held = await holdReply(page, "**/api/account/signers", "GET");
        await offer.getByRole("button", { name: EN["chat.sign.claimButton"] }).click();
      }
      await held.asked;

      await signInElsewhere(page, { signOutFirst: true });
      const acts = await listenForActs(page);
      await held.release();
      expect(acts).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
