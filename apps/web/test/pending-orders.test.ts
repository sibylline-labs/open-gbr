/** An order with no clear answer, in real Chrome over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import { ALL_CLEAN, addDevice, defectsByWidth, dismissBackfill, launchBrowser, leave, listen, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 90_000;
const SEARCH = "from=PAD&to=CDF&date=2027-01-12&time=09:00";
const ORDERS = "open-gbr:pending-orders:v1";
const TICKETS = "open-gbr:offline-tickets:v1";

const browser = await launchBrowser();
let topology: TopologyHandle;
const site = () => `http://localhost:${new URL(topology.url).port}`;
const main = (page: Page) => page.getByRole("main");
const said = (page: Page, words: string) => main(page).getByText(words, { exact: true }).first().waitFor();
const shot = async (page: Page, name: string) => {
  const dir = process.env.ORDER_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
};

const open = async (locale: Locale) => {
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(15_000);
  const page = await watched(context);
  return { context, page, noise: listen(page) };
};
const toCheckout = async (page: Page, locale: Locale) => {
  await page.goto(`${site()}/results?${SEARCH}&type=single`);
  await main(page).getByRole("link", { name: DICTIONARIES[locale]["results.continue"] }).click();
  await main(page).getByRole("heading", { name: DICTIONARIES[locale]["summary.heading"] }).waitFor();
};
const buy = async (page: Page, locale: Locale) => {
  const T = DICTIONARIES[locale];
  await main(page).getByRole("button", { name: T["checkout.test"] }).click();
  await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
  await page.waitForURL("**/tickets");
};
/** Answers the page's questions about its orders in place of the ticketing system. */
const answer = (page: Page, status: string) =>
  page.route("**/api/orders/**", (route) =>
    route.fulfill({ json: { data: { reconcileKey: "k", status, updatedAt: "2027-01-12T09:00:00Z" } } }),
  );

/** Changes the first ticket, whose reply the page never hears. Answers with the button that confirmed it. */
const changeUnheard = async (page: Page) => {
  const T = DICTIONARIES["en-GB"];
  const first = main(page).getByRole("article").first();
  const press = (name: string) => first.getByRole("button", { name, exact: true }).click();
  await first.waitFor();
  await page.route("**/api/tickets/change", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await press(T["change.heading"]);
  await first.getByLabel(T["change.date"]).fill("2027-01-13");
  await press(T["change.find"]);
  await press(T["change.check"]);
  const confirm = first.getByRole("button", { name: new RegExp(`^${T["change.button"].split("{")[0]}£`) });
  await confirm.click();
  return confirm;
};
const signUp = async (page: Page) => {
  const T = DICTIONARIES["en-GB"];
  await page.goto(`${site()}/account`);
  await main(page).getByRole("button", { name: T["account.create"], exact: true }).click();
  await main(page).getByRole("heading", { name: T["account.signedIn"], exact: true }).waitFor();
};

describe.skipIf(browser === null)("an order with no clear answer", () => {
  beforeAll(async () => {
    topology = await startWebTopology({ pinned: true });
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  for (const locale of ["en-GB", "cy-GB"] as const) {
    const T = DICTIONARIES[locale];
    // admits: integration: the key worked out in the page, the lost reply and the ledger's ticket meet only in a browser over the real Workers.
    test(
      `a passenger whose reply was lost is told not to pay again, cannot, and then has the one ticket, in ${locale}`,
      async () => {
        const { context, page } = await open(locale);
        let sent = 0;
        await page.route("**/api/tickets/issue", async (route) => {
          sent += 1;
          // The ticket is sold, and the page never hears of it.
          await route.fetch();
          await route.abort();
        });
        await answer(page, "reconciling");
        await toCheckout(page, locale);
        await buy(page, locale);
        await said(page, T["order.checking"]);
        await said(page, T["order.checkingNote"]);
        expect(await main(page).getByText(T["wallet.empty"]).count()).toBe(0);
        expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
        await shot(page, `checking-${locale}`);

        await toCheckout(page, locale);
        await said(page, T["order.held"]);
        expect(await main(page).getByRole("button", { name: T["checkout.test"] }).count()).toBe(0);
        expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
        await shot(page, `held-${locale}`);
        await main(page).getByRole("link", { name: T["order.heldLink"] }).click();
        await said(page, T["order.checking"]);

        // From here the ticketing system answers for itself. A device with no room for the ticket keeps what fetches it again.
        await page.evaluate((key) => {
          const { setItem } = Storage.prototype;
          Storage.prototype.setItem = function (name, value) {
            if (name === key) throw new DOMException("full", "QuotaExceededError");
            setItem.call(this, name, value);
          };
        }, TICKETS);
        await page.unroute("**/api/orders/**");
        await main(page).getByRole("article").first().waitFor();
        await said(page, T["order.arrived"]);
        expect(await main(page).getByText(T["order.checking"], { exact: true }).count()).toBe(0);
        expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ORDERS)).toBe(1);
        await page.reload();
        await said(page, T["order.arrived"]);
        await page.waitForFunction((key) => localStorage.getItem(key) === "[]", ORDERS);
        await page.reload();
        await main(page).getByRole("article").first().waitFor();
        expect([await main(page).getByRole("article").count(), sent]).toEqual([1, 1]);
        expect(await page.evaluate((key) => localStorage.getItem(key), ORDERS)).toBe("[]");
        await leave(context);
      },
      TIMEOUT_MS,
    );

    // admits: integration: each ending has words of its own, and only the closed ones may be put away.
    test(
      `says when a person is looking, and when nothing was bought or the money is back, in ${locale}`,
      async () => {
        const { context, page, noise } = await open(locale);
        await context.addInitScript(
          ([key, kept]) => {
            if (sessionStorage.getItem("kept") !== null) return;
            sessionStorage.setItem("kept", "1");
            localStorage.setItem(key!, kept!);
          },
          [
            ORDERS,
            JSON.stringify([
              {
                reconcileKey: "sale:abcdefghijklmnopqrstuvwx:PAD-CDF:6020:single",
                pickupSecret: "a".repeat(43),
                savedAtIso: "2027-01-01T09:00:00.000Z",
                trip: { from: "PAD", to: "CDF", date: "2027-01-12", departure: "09:18", farePence: 6020 },
                notBought: { from: "CDF", to: "PAD" },
              },
            ]),
          ],
        );
        for (const [status, words, closed] of [
          ["needs_review", "order.review", false],
          ["resolved_refund", "order.refunded", true],
          ["refused", "order.refused", true],
        ] as const) {
          await answer(page, status);
          await page.goto(`${site()}/tickets`);
          await said(page, T[words]);
          await said(page, T[`${words}Note`]);
          expect(await main(page).getByRole("button", { name: T["order.dismiss"] }).count()).toBe(closed ? 1 : 0);
          // Nobody is told to wait for an order that is over.
          expect(await main(page).getByText(T["order.notBought"].split("{route}")[1]!).count()).toBe(closed ? 0 : 1);
          expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
          await shot(page, `${status}-${locale}`);
          await page.unroute("**/api/orders/**");
        }
        // The ticketing system has never heard of this one, and it was sent long ago.
        await page.goto(`${site()}/tickets`);
        await said(page, T["order.refused"]);
        await main(page).getByRole("button", { name: T["order.dismiss"] }).click();
        await said(page, T["wallet.empty"]);
        expect(noise.filter((line) => !/status of 404/.test(line))).toEqual([]);
        await leave(context);
      },
      TIMEOUT_MS,
    );
  }

  // admits: integration: the change's key and secret, worked out in the page, have to open what the ledger kept from the gateway.
  test(
    "a change with no reply cannot be made again, and its ticket goes to the device alone, not to who signed in since",
    async () => {
      const T = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await addDevice(context, page);
      await toCheckout(page, "en-GB");
      await buy(page, "en-GB");
      const tickets = main(page).getByRole("article");
      await answer(page, "reconciling");
      const confirm = await changeUnheard(page);
      await main(page).getByText(T["aftercare.held"], { exact: true }).filter({ visible: true }).waitFor();
      expect(await confirm.isDisabled()).toBe(true);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await shot(page, "change-held-en-GB");

      await signUp(page);
      await page.unroute("**/api/orders/**");
      await page.goto(`${site()}/tickets`);
      await tickets.nth(1).getByText(T["wallet.changed"]).waitFor();
      await tickets.first().getByText(T["wallet.replaces"]).waitFor();
      expect(await tickets.count()).toBe(2);
      expect(await page.evaluate((key) => localStorage.getItem(key), ORDERS)).toBe("[]");
      expect(await page.evaluate(async () => ((await (await fetch("/api/account/tickets")).json()) as { data: unknown[] }).data)).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: only a browser orders the account's answer after the recovered ticket's.
  test(
    "marks a ticket that only the account holds as changed, though the account answers last",
    async () => {
      const T = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await addDevice(context, page);
      await signUp(page);
      await toCheckout(page, "en-GB");
      await buy(page, "en-GB");
      const tickets = main(page).getByRole("article");
      await answer(page, "reconciling");
      await changeUnheard(page);
      await main(page).getByText(T["aftercare.held"], { exact: true }).filter({ visible: true }).waitFor();

      await page.evaluate((key) => localStorage.removeItem(key), TICKETS);
      await page.unroute("**/api/orders/**");
      const { promise: arrived, resolve: release } = Promise.withResolvers<void>();
      await page.route("**/api/account/tickets", async (route) => {
        await arrived;
        await route.continue();
      });
      await page.goto(`${site()}/tickets`);
      await said(page, T["order.arrived"]);
      release();
      await main(page).getByText(T["wallet.changed"]).waitFor();
      await main(page).getByText(T["wallet.replaces"]).waitFor();
      await page.waitForFunction((key) => localStorage.getItem(key) === "[]", ORDERS);
      expect(await tickets.count()).toBe(2);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: blocked storage makes sendOrder propagate a raw 409 order_reconciling instead of OrderOpenError, and only the browser flow verifies Checkout locks its buy buttons.
  test(
    "with blocked storage, a 409 order_reconciling locks checkout buy buttons so no second Mandate is signed",
    async () => {
      const T = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await toCheckout(page, "en-GB");
      await page.evaluate((key) => {
        const { setItem } = Storage.prototype;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new DOMException("full", "QuotaExceededError");
          setItem.call(this, name, value);
        };
      }, ORDERS);
      const seenRequestIds: string[] = [];
      await page.route("**/api/tickets/issue", async (route) => {
        const body = JSON.parse(route.request().postData()!) as { mandate: { root: { request: { request_id: string } } } };
        seenRequestIds.push(body.mandate.root.request.request_id);
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          body: JSON.stringify({ code: "order_reconciling", detail: "We are checking your ticket with the railway." }),
        });
      });
      await main(page).getByRole("button", { name: T["checkout.test"] }).click();
      await page.getByRole("dialog", { name: T["demo.modalTitle"] }).getByRole("button", { name: T["demo.confirm"] }).click();
      await said(page, T["refusal.order_reconciling"]);
      expect(seenRequestIds).toHaveLength(1);
      expect(await main(page).getByRole("button", { name: T["checkout.test"] }).isDisabled()).toBe(true);
      expect(await main(page).getByRole("button", { name: T["checkout.passkey"] }).isDisabled()).toBe(true);
      expect(await main(page).getByRole("link", { name: T["order.heldLink"] }).count()).toBe(0);
      expect(await page.evaluate((key) => localStorage.getItem(key), ORDERS)).toBeNull();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: localStorage holds the sole pickupSecret for a checkout intent, so signing out or a transient 503 must not discard it before recovery confirms a terminal state.
  test(
    "keeps a checkout intent's pending order when signed out or recovery fails, and forgets it once settled or past retention",
    async () => {
      const T = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      const intentId = "01JGBR0000000000000000000A";
      const makeOrder = (savedAtIso: string) => [
        {
          reconcileKey: "sale:intent-keep-test:PAD-CDF:6020:single",
          pickupSecret: "p".repeat(43),
          savedAtIso,
          trip: {
            from: "PAD",
            to: "CDF",
            date: "2027-01-12",
            departure: "09:18",
            arrival: "11:07",
            farePence: 6020,
            ticketCode: "SVR",
            ticketName: "SVR",
            travelClass: "standard",
            couponType: "single",
            adults: 1,
            children: 0,
            passengerName: "",
            seats: { quiet: false, table: false, window: false, power: false },
            signer: "vault",
          },
          intentId,
        },
      ];
      const seed = (savedAtIso: string) =>
        page.evaluate(
          ([key, kept]) => localStorage.setItem(key!, kept!),
          [ORDERS, JSON.stringify(makeOrder(savedAtIso))],
        );

      await page.route("**/api/orders/*/status", (route) =>
        route.fulfill({ json: { data: { reconcileKey: "sale:intent-keep-test:PAD-CDF:6020:single", status: "resolved_retry", updatedAt: "2027-01-12T09:00:00Z" } } }),
      );
      await page.route("**/api/orders/pickup", (route) =>
        route.fulfill({
          json: {
            data: {
              reconcileKey: "sale:intent-keep-test:PAD-CDF:6020:single",
              status: "resolved_retry",
              updatedAt: "2027-01-12T09:00:00Z",
              ticket: { utn: "ZZINTENT001", barcode233: "A".repeat(233), totalPence: 6020 },
            },
          },
        }),
      );

      let recoverCalls = 0;
      let recoverMode: "fail" | "used" | "settled" = "fail";
      await page.route(`**/api/checkout/intents/${intentId}/recover`, async (route) => {
        recoverCalls += 1;
        if (recoverMode === "fail") {
          await route.fulfill({ status: 503, json: { code: "unavailable", title: "Unavailable", detail: "Try again" } });
          return;
        }
        await route.fulfill({
          json: {
            data:
              recoverMode === "used"
                ? { kind: "closed", reason: "used", back: null }
                : { kind: "closed", reason: "settled", back: `https://cheap-trains.example/bought?intent=${intentId}&utn=ZZINTENT001` },
          },
        });
      });

      // Signed out: keeps pickupSecret and never calls /recover.
      await page.goto(`${site()}/`);
      await seed(new Date().toISOString());
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await said(page, T["order.arrived"]);
      await page.waitForTimeout(200);
      expect(recoverCalls).toBe(0);
      expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ORDERS)).toBe(1);

      // Signed in, transient 503: keeps pickupSecret and does not retry in a loop on this visit.
      await addDevice(context, page);
      await signUp(page);
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await said(page, T["order.arrived"]);
      await page.waitForTimeout(200);
      expect(recoverCalls).toBe(1);
      expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ORDERS)).toBe(1);

      // Signed in, non-terminal response ("used"): keeps pickupSecret.
      recoverMode = "used";
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await said(page, T["order.arrived"]);
      await page.waitForTimeout(200);
      expect(recoverCalls).toBe(2);
      expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ORDERS)).toBe(1);

      // Signed in, terminal response ("settled"): forgets the order.
      recoverMode = "settled";
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await page.waitForFunction((key) => localStorage.getItem(key) === "[]", ORDERS);
      expect(recoverCalls).toBe(3);

      // Past intent retention window (24h10m): forgets even when signed out.
      await page.evaluate((origin) => fetch("/api/auth/sign-out", { method: "POST", headers: { origin } }), site());
      await seed(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
      await page.goto(`${site()}/tickets`, { waitUntil: "networkidle" });
      await page.waitForFunction((key) => localStorage.getItem(key) === "[]", ORDERS);
      expect(recoverCalls).toBe(3);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
