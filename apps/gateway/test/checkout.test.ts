import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { pence } from "@open-gbr/rail-core";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import { Effect } from "effect";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import type { CheckoutOrder, ClientId, NewCheckout } from "../../clients/src/contract.ts";
import { OPEN_GBR_DEFAULT_ORG_ID } from "../../tis/src/contract.ts";
import { fromSaved } from "../../web/src/lib/vault-tickets.ts";
import { makeRealTisHarness } from "./support/tis.ts";

const { openCheckout } = await import("../src/checkout.ts");
const { buildDelayRepayScope, buildRailTicketScope, createGatewayFetch } = await import("../src/index.ts");

const SITE = { rpId: "rail.example", origin: "https://rail.example" };
const PINS = { PASSKEY_RP_ID: SITE.rpId, PASSKEY_ORIGIN: SITE.origin };
const INTENT = "01JGBR0000000000000000000A";
const PASSENGER = "01JGBR0000000000000000000B";
const APP = "01JGBR0000000000000000000C";
const SESSION = `gbr_${PASSENGER}_${"s".repeat(43)}`;
const NOW = Math.floor(Date.now() / 1000);
const FARE = 11_200;
const order: CheckoutOrder = {
  kind: "ticket",
  from: "PAD",
  fromName: "London Paddington",
  to: "CDF",
  toName: "Cardiff Central",
  date: "2027-01-12",
  departs: "09:18",
  arrives: "11:07",
  railcard: null,
  legs: [
    { from: "PAD", to: "SWI", farePence: 6500, ticketType: "SVR", tocCode: "GW" },
    { from: "SWI", to: "CDF", farePence: 4700, ticketType: "SVR", tocCode: "GW" },
  ],
};
const ok = (value: unknown) => async () => ({ ok: true, value });
const down = async () => ({ ok: false, status: 503, code: "unavailable", error: "unavailable", message: "down" });

/** The gateway's own side of the site, over a passenger with one passkey and one purchase to approve. */
async function site(
  over: {
    readonly order?: CheckoutOrder;
    readonly maxPence?: number;
    readonly settings?: object;
    readonly tis?: Parameters<typeof makeRealTisHarness>[0];
    readonly importTickets?: unknown;
    readonly recordCheckoutOrder?: unknown;
    readonly checkoutOrder?: unknown;
    readonly checkoutView?: unknown;
    readonly settleCheckout?: unknown;
    readonly refundCheckout?: unknown;
  } = {},
) {
  const kept = over.order ?? order;
  const maxPence = over.maxPence ?? FARE;
  const passkey = await createSoftAuthenticator(SITE);
  const { tis, issueCalls } = makeRealTisHarness(over.tis);
  const spent: unknown[] = [];
  const env = {
    SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min",
    TIS_ATTESTATION_KEY: "test-tis-attestation-key",
    ...PINS,
    SIGN_IN_LIMIT: { limit: async () => ({ success: true }) },
    ORDER_LIMIT: { limit: async () => ({ success: true }) },
    TIS: tis,
    DARWIN: {},
    ACCOUNTS: {
      account: ok({ userId: PASSENGER, email: null, passkeys: [] }),
      passkeySigners: ok([{ id: "one", label: "Phone", rpId: SITE.rpId, publicKey: passkey.publicKeyJwk }]),
      importTickets: over.importTickets ?? ok({ added: 1, total: 1 }),
    },
    CLIENTS: {
      spendCheckout: async (input: unknown) => {
        spent.push(input);
        return { ok: true, value: { clientId: APP, maxPence, order: kept } };
      },
      recordCheckoutOrder: over.recordCheckoutOrder ?? ok({ recorded: true }),
      checkoutOrder: over.checkoutOrder ?? ok({ status: "spent", reconcileKey: null }),
      checkoutView: over.checkoutView ?? ok({ kind: "closed", reason: "used", back: null }),
      settleCheckout: over.settleCheckout ?? ok({ settled: true }),
      refundCheckout: over.refundCheckout ?? ok({ refunded: true }),
    },
    ...over.settings,
  };
  const serve = createGatewayFetch();
  const call = async (path: string, init: { readonly method?: string; readonly body?: unknown; readonly named?: string } = {}) => {
    const reply = await serve(
      new Request(`https://gateway.test${path}`, {
        method: init.method ?? "GET",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${SESSION}`,
          ...(init.named === undefined ? {} : { [PASSENGER_HEADER]: init.named }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
      env as never,
    );
    return { status: reply.status, body: (await reply.json()) as any };
  };
  const approve = (mandate: unknown, named?: string) =>
    call(`/v1/checkout/intents/${INTENT}/ceremony`, { method: "POST", body: { mandate }, ...(named === undefined ? {} : { named }) });
  const recover = (body: unknown, named: string = PASSENGER) =>
    call(`/v1/checkout/intents/${INTENT}/recover`, { method: "POST", body, named });
  const view = () => call(`/v1/checkout/intents/${INTENT}`);
  return { passkey, approve, recover, view, issueCalls, spent, tis };
}

const scope = (route: string, maxPence: number) => ({ scopes: [buildRailTicketScope({ crsRoute: route, maxPence: pence(maxPence) })] });
const terms = (over: object = {}) => ({
  request_id: INTENT,
  iat: NOW - 10,
  exp: NOW + 600,
  max_depth: 0,
  max_uses: 1,
  ...scope("PAD-CDF", FARE),
  principal: { _tag: "member" as const, member_id: "open_gbr_passenger" },
  ...over,
});

describe("approving a purchase", () => {
  // admits: integration: a purchase is spent before its proof is read, so a page that shows somebody else has to be refused before both.
  test("spends nothing for a page that shows another passenger", async () => {
    const { passkey, approve, issueCalls, spent } = await site();
    const proof = await passkey.signRootProof(terms());
    expect(await approve(proof, "01JGBR0000000000000000000Z")).toMatchObject({ status: 409, body: { code: "passenger_changed" } });
    expect([spent, issueCalls]).toEqual([[], []]);
    expect((await approve(proof, PASSENGER)).status).toBe(200);
  });

  // admits: algorithmic: whose passkey, which purchase and how much are four members of a proof that its verifier does not judge, and the origin is one that it does.
  test("takes only the passenger's own passkey, on this site, for this purchase and amount", async () => {
    const { passkey, approve, issueCalls } = await site();
    const stranger = await createSoftAuthenticator(SITE);
    const good = await passkey.signRootProof(terms());
    for (const [name, proof] of [
      ["none", null],
      ["a passkey on nobody's account", await stranger.signRootProof(terms())],
      ["another purchase", await passkey.signRootProof(terms({ request_id: "01JGBR0000000000000000000Z" }))],
      ["another purchase, renamed", { ...good, root: { ...(await passkey.signRootProof(terms({ request_id: "x" }))).root, request: terms() } }],
      ["a higher price", await passkey.signRootProof(terms(scope("PAD-CDF", FARE + 1)))],
      ["a lower price", await passkey.signRootProof(terms(scope("PAD-CDF", 800)))],
      ["another route", await passkey.signRootProof(terms(scope("PAD-EDB", FARE)))],
      ["run out", await passkey.signRootProof(terms({ iat: NOW - 700, exp: NOW - 100 }))],
      ["another site", await passkey.signRootProof(terms(), { origin: "https://cheap-trains.example" })],
      ["another domain", await passkey.signRootProof(terms(), { origin: "https://cheap-trains.example", rpId: "cheap-trains.example" })],
    ] as const) {
      expect({ name, status: (await approve(proof)).status }).toEqual({ name, status: 403 });
    }
    expect(issueCalls).toHaveLength(0);

    const { status, body } = await approve(good);
    expect([status, body.data.kind, body.data.saved]).toEqual([200, "ticket", true]);
    expect(issueCalls).toMatchObject([{ request: { quote: { legs: [{ farePence: 6500 }, { farePence: 4700 }] }, mandate: { maxPence: FARE } } }]);
    // The wallet page reads what the gateway wrote.
    expect(fromSaved(body.data.ticket)).toMatchObject({ utn: body.data.utn, fareDisplay: "£112.00", trip: { from: "PAD", departure: "09:18", signer: "vault" } });
  });

  // admits: algorithmic: the order of the checks decides whether our own fault costs a passenger their purchase.
  test("spends nothing when this site is not set up for it", async () => {
    for (const settings of [
      { PASSKEY_RP_ID: "" },
      { PASSKEY_ORIGIN: " " },
      { TIS: undefined },
      { DARWIN: undefined },
      { SESSION_SIGNING_KEY: "" },
      { TIS_ATTESTATION_KEY: "" },
      { TIS_ATTESTATION_KEY: "short" },
    ]) {
      const { passkey, approve, spent } = await site({ settings });
      expect((await approve(await passkey.signRootProof(terms()))).status).toBe(503);
      expect(spent).toHaveLength(0);
    }
  });

  // admits: integration: the purchase is spent by now, so an order left open here would never reach the app that asked for it.
  test("waits for an order that the ledger is still trying", async () => {
    const { tis } = makeRealTisHarness();
    let asked = 0;
    const issue: typeof tis.issue = async (...args) =>
      (asked += 1) === 1
        ? { ok: false, status: 409, code: "order_reconciling", error: "order_reconciling", message: "checking" } as never
        : tis.issue(...args);
    const { passkey, approve } = await site({ settings: { TIS: { ...tis, issue } } });
    const { status, body } = await approve(await passkey.signRootProof(terms()));
    expect([status, body.data.kind, asked]).toEqual([200, "ticket", 2]);
  });

  // admits: integration: the ticket exists by the time these fail, and an error here would hide it from whoever bought it.
  test("hands over a ticket that it could not keep", async () => {
    const { passkey, approve, issueCalls } = await site({ importTickets: down, settleCheckout: down, tis: { loseReplies: 1, failFulfil: true } });
    const { status, body } = await approve(await passkey.signRootProof(terms()));
    expect([status, body.data.saved, issueCalls.length]).toEqual([200, false, 2]);
    expect(fromSaved(body.data.ticket)?.payloadHex).toHaveLength(233);
  });

  // admits: integration: an order that finishes after approve gave up must bind its key before tis.issue and settle or refund idempotently via recover and view.
  test("binds the order key before issuing and settles or refunds recovered orders idempotently", async () => {
    const events: string[] = [];
    const boundKeys: string[] = [];
    let intentState: "spent" | "settled" | "refunded" = "spent";
    let settledUtn: string | null = null;
    const { tis } = makeRealTisHarness();
    const issue: typeof tis.issue = async (orgId, request, meta) => {
      events.push("issue");
      return tis.issue(orgId, request, meta);
    };
    const { passkey, approve } = await site({
      recordCheckoutOrder: async ({ reconcileKey }: { readonly reconcileKey: string }) => {
        events.push("record");
        boundKeys.push(reconcileKey);
        return { ok: true, value: { recorded: true } };
      },
      settings: { TIS: { ...tis, issue } },
    });
    expect((await approve(await passkey.signRootProof(terms()))).status).toBe(200);
    expect(events).toEqual(["record", "issue"]);
    expect(boundKeys).toHaveLength(1);

    // Recovered ticket via POST /recover settles with the ticket UTN using the stored key, and repeats do nothing.
    const storedKey = "sale:aaaaaaaaaaaaaaaa:PAD-CDF:11200:single";
    const secret = "s".repeat(43);
    const collectCalls: Array<{ readonly reconcileKey: string; readonly pickupSecret: string }> = [];
    const settleCalls: Array<{ readonly utn: string }> = [];
    const recovered = await site({
      checkoutOrder: async () => ({ ok: true, value: { status: intentState, reconcileKey: storedKey } }),
      settleCheckout: async ({ utn }: { readonly utn: string }) => {
        settleCalls.push({ utn });
        intentState = "settled";
        settledUtn = utn;
        return { ok: true, value: { settled: true } };
      },
      checkoutView: async () => ({
        ok: true,
        value:
          intentState === "settled"
            ? { kind: "closed", reason: "settled", back: `https://app.example/bought?intent=${INTENT}&utn=${settledUtn}` }
            : { kind: "closed", reason: "used", back: null },
      }),
      settings: {
        TIS: {
          collectOrder: async (_org: string, req: { readonly reconcileKey: string; readonly pickupSecret: string }) => {
            collectCalls.push(req);
            return {
              ok: true,
              value: {
                reconcileKey: req.reconcileKey,
                status: "resolved_retry",
                updatedAt: new Date().toISOString(),
                ticket: { utn: "ZZRECOVERED", barcode233: "A".repeat(233), totalPence: FARE },
              },
            };
          },
        },
      },
    });
    // A page showing another passenger is refused before touching the ledger or settling.
    expect(await recovered.recover({ pickupSecret: secret }, "01JGBR0000000000000000000Z")).toMatchObject({
      status: 409,
      body: { code: "passenger_changed" },
    });
    expect([collectCalls, settleCalls]).toEqual([[], []]);

    expect(await recovered.recover({ pickupSecret: secret })).toMatchObject({
      status: 200,
      body: { data: { kind: "closed", reason: "settled", back: `https://app.example/bought?intent=${INTENT}&utn=ZZRECOVERED` } },
    });
    // Repeat makes no further ledger call or settlement.
    expect(await recovered.recover({ pickupSecret: secret })).toMatchObject({
      status: 200,
      body: { data: { kind: "closed", reason: "settled" } },
    });
    expect(collectCalls).toEqual([{ reconcileKey: storedKey, pickupSecret: secret }]);
    expect(settleCalls).toEqual([{ utn: "ZZRECOVERED" }]);

    // Rejects a caller trying to supply a foreign reconcileKey.
    expect((await recovered.recover({ pickupSecret: secret, reconcileKey: "sale:foreign000000000000" })).status).toBe(400);

    // Refund closes on GET view via orderStatus without pickupSecret, and fails closed when ORDER_LIMIT refuses.
    let refundState: "spent" | "refunded" = "spent";
    let statusCalls = 0;
    const refunded = await site({
      checkoutOrder: async () => ({ ok: true, value: { status: refundState, reconcileKey: storedKey } }),
      refundCheckout: async () => {
        refundState = "refunded";
        return { ok: true, value: { refunded: true } };
      },
      checkoutView: async () => ({
        ok: true,
        value:
          refundState === "refunded"
            ? { kind: "closed", reason: "refunded", back: `https://app.example/bought?intent=${INTENT}&status=refunded` }
            : { kind: "closed", reason: "used", back: null },
      }),
      settings: {
        ORDER_LIMIT: { limit: async () => ({ success: false }) },
        TIS: {
          orderStatus: async () => {
            statusCalls += 1;
            return { ok: true, value: { reconcileKey: storedKey, status: "resolved_refund", updatedAt: new Date().toISOString() } };
          },
          collectOrder: async () => {
            statusCalls += 1;
            return { ok: true, value: { reconcileKey: storedKey, status: "resolved_refund", updatedAt: new Date().toISOString(), ticket: null } };
          },
        },
      },
    });
    expect(await refunded.view()).toMatchObject({ status: 200, body: { data: { kind: "closed", reason: "used", back: null } } });
    expect((await refunded.recover({ pickupSecret: secret })).status).toBe(429);
    expect(statusCalls).toBe(0);

    // Missing ORDER_LIMIT fails closed without touching the ledger.
    const unconfigured = await site({
      checkoutOrder: async () => ({ ok: true, value: { status: "spent", reconcileKey: storedKey } }),
      settings: {
        ORDER_LIMIT: undefined,
        TIS: {
          collectOrder: async () => {
            statusCalls += 1;
            return { ok: true, value: { reconcileKey: storedKey, status: "resolved_refund", updatedAt: new Date().toISOString(), ticket: null } };
          },
        },
      },
    });
    expect((await unconfigured.recover({ pickupSecret: secret })).status).toBe(503);
    expect(statusCalls).toBe(0);

    const refundedAllowed = await site({
      checkoutOrder: async () => ({ ok: true, value: { status: refundState, reconcileKey: storedKey } }),
      refundCheckout: async () => {
        refundState = "refunded";
        return { ok: true, value: { refunded: true } };
      },
      checkoutView: async () => ({
        ok: true,
        value:
          refundState === "refunded"
            ? { kind: "closed", reason: "refunded", back: `https://app.example/bought?intent=${INTENT}&status=refunded` }
            : { kind: "closed", reason: "used", back: null },
      }),
      settings: {
        TIS: {
          orderStatus: async () => {
            statusCalls += 1;
            return { ok: true, value: { reconcileKey: storedKey, status: "resolved_refund", updatedAt: new Date().toISOString() } };
          },
        },
      },
    });
    expect(await refundedAllowed.view()).toMatchObject({
      status: 200,
      body: { data: { kind: "closed", reason: "refunded", back: `https://app.example/bought?intent=${INTENT}&status=refunded` } },
    });
    expect(statusCalls).toBe(1);
    // Repeat view skips orderStatus once refunded.
    expect((await refundedAllowed.view()).body.data.reason).toBe("refunded");
    expect(statusCalls).toBe(1);
  });

  // admits: integration: proves third-party delay_repay checkout intents refuse unlinked boardAt before Darwin and settle linked boardAt end-to-end through ceremony approval and TisLedger.
  test("opens and settles a diverted-terminal delay_repay checkout intent and refuses unlinked stations before Darwin", async () => {
    const { tis } = makeRealTisHarness();
    const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
    const auth = await createSoftAuthenticator(SITE);
    const serve = createGatewayFetch({ now: NOW, expectedRpId: SITE.rpId, expectedOrigin: SITE.origin });
    let darwinCalls = 0;
    const darwin = {
      async board(query: { readonly crs: string; readonly to?: string }) {
        darwinCalls += 1;
        return {
          ok: true as const,
          value: {
            source: "fixture" as const,
            generatedAt: "2027-01-08T12:00:00Z",
            crs: query.crs,
            stationName: query.crs,
            services:
              query.crs === "EUS" && query.to === "BGN"
                ? [
                    {
                      serviceId: "CO_DIVERTED_EUS_BGN",
                      operatorCode: "GW",
                      scheduledDeparture: "10:36",
                      delay: { minutes: 40, basis: "arrival" as const },
                      alightingCrs: "BGN",
                      cancelled: false,
                    },
                  ]
                : [],
          },
        };
      },
    };
    const issueRes = await serve(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: "PAD",
          to: "BGN",
          date: "2027-01-12",
          mandate: await auth.signRootProof(terms(scope("PAD-BGN", 50_000))),
        }),
      }),
      {
        SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min",
        TIS_ATTESTATION_KEY: "test-tis-attestation-key",
        DARWIN: darwin,
        JOURNEY: Reflect.construct(JourneyEntrypoint, [{}, {}]),
        TIS: tis,
      } as never,
    );
    expect(issueRes.status).toBe(200);
    const { barcode233, utn, totalPence } = ((await issueRes.json()) as any).data.eticket;

    const openedOrders: Array<typeof NewCheckout.Type> = [];
    const door = {
      env: { OAUTH_ISSUER: SITE.origin, API_ORIGIN: "https://api.rail.example" },
      clients: {
        darwin: { board: (query: { readonly crs: string; readonly to?: string }) => Effect.promise(() => darwin.board(query).then((r) => r.value)) } as never,
        journey: undefined,
        tis: {
          verifyEticket: (b: string) =>
            Effect.promise(() => tis.verifyEticket(b)).pipe(Effect.map((r) => (r.ok ? r.value : null))),
        } as never,
        registry: {
          openCheckout: (input: typeof NewCheckout.Type) => {
            openedOrders.push(input);
            return Effect.succeed({ intentId: INTENT, expiresAt: new Date((NOW + 600) * 1000).toISOString() });
          },
        } as never,
      },
    };

    // Unlinked boardAt refuses before Darwin or registry.openCheckout.
    darwinCalls = 0;
    const refused = await Effect.runPromise(
      Effect.flip(
        openCheckout(
          door as never,
          new Request("https://api.rail.example/v1/checkout/intents", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              kind: "delay_repay",
              redirectUri: "https://app.example/claimed",
              barcode233,
              from: "PAD",
              to: "BGN",
              boardAt: "MAN",
              leg: "outward",
              serviceId: "CO_DIVERTED_EUS_BGN",
            }),
          }),
          { clientId: APP as ClientId, passenger: PASSENGER as never },
          Effect.void,
        ),
      ),
    );
    expect(refused).toMatchObject({ httpStatus: 400, code: "station_not_linked" });
    expect(darwinCalls).toBe(0);
    expect(openedOrders).toHaveLength(0);

    // Linked boardAt opens the intent storing boardAt: "EUS", then ceremony approves and settles once.
    const opened = await Effect.runPromise(
      openCheckout(
        door as never,
        new Request("https://api.rail.example/v1/checkout/intents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind: "delay_repay",
            redirectUri: "https://app.example/claimed",
            barcode233,
            from: "PAD",
            to: "BGN",
            boardAt: "EUS",
            leg: "outward",
            serviceId: "CO_DIVERTED_EUS_BGN",
          }),
        }),
        { clientId: APP as ClientId, passenger: PASSENGER as never },
        Effect.void,
      ),
    );
    expect(opened.maxPence).toBe(totalPence);
    expect(openedOrders).toHaveLength(1);
    const savedOrder = openedOrders[0]!.order;
    expect(savedOrder).toMatchObject({ kind: "delay_repay", from: "PAD", to: "BGN", boardAt: "EUS" });

    const ceremony = await site({
      settings: {
        TIS: tis,
        DARWIN: darwin,
        CLIENTS: {
          spendCheckout: async () => ({ ok: true, value: { clientId: APP, maxPence: totalPence, order: savedOrder } }),
          recordCheckoutOrder: ok({ recorded: true }),
          settleCheckout: ok({ settled: true }),
        },
      },
    });
    const claimProof = await ceremony.passkey.signRootProof(
      terms({ scopes: [buildDelayRepayScope({ utn, maxPence: pence(totalPence) })] }),
    );
    const settled = await ceremony.approve(claimProof, PASSENGER);
    expect(settled.status).toBe(200);
    expect(settled.body.data).toMatchObject({ kind: "delay_repay", utn, eligible: true, duplicate: false });
  });

  // admits: integration: crosses createGatewayFetch, checkout.ts settleOrder, booking.ts sellQuoted, real TisLedger ticketRecord, and real RSPS3001 barcode verification to pin priced ticketCode persistence, standard travelClass, and non-3-char omission guard.
  test("records priced ticketCode and standard travelClass in tis_tickets and RSPS3001 barcode while omitting malformed codes", async () => {
    const splitOrder: CheckoutOrder = {
      ...order,
      ticketBand: "offPeak",
      legs: [
        { from: "PAD", to: "SWI", farePence: 6500, ticketType: "SSS", tocCode: "GW" },
        { from: "SWI", to: "CDF", farePence: 4700, ticketType: "SDS", tocCode: "GW" },
      ],
    };
    const splitSite = await site({ order: splitOrder });
    const splitReply = await splitSite.approve(await splitSite.passkey.signRootProof(terms()));
    expect([splitReply.status, splitReply.body.data.kind]).toEqual([200, "ticket"]);
    expect(splitSite.issueCalls).toMatchObject([{ request: { quote: { ticketCode: "SSS", travelClass: "standard" } } }]);
    const splitBarcode: string = splitReply.body.data.ticket.barcode233;
    const splitRecord = await splitSite.tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, splitBarcode);
    expect(splitRecord.ok && splitRecord.value).toMatchObject({ ticketCode: "SSS", travelClass: "standard" });
    const splitDecoded = await splitSite.tis.verifyEticket(splitBarcode);
    expect(splitDecoded.ok && splitDecoded.value.payload).toMatchObject({
      fareTicketType: "SSS",
      lennonTicketType: "SSS",
      travelClass: "standard",
    });

    const singleFare = 20_480;
    const singleOrder: CheckoutOrder = {
      kind: "ticket",
      from: "PAD",
      fromName: "London Paddington",
      to: "EDB",
      toName: "Edinburgh Waverley",
      date: "2027-01-12",
      departs: "07:28",
      arrives: "11:45",
      railcard: null,
      ticketBand: "anytime",
      legs: [{ from: "PAD", to: "EDB", farePence: singleFare, ticketType: "SOS", tocCode: "GR" }],
    };
    const singleSite = await site({ order: singleOrder, maxPence: singleFare });
    const singleReply = await singleSite.approve(await singleSite.passkey.signRootProof(terms(scope("PAD-EDB", singleFare))));
    expect([singleReply.status, singleReply.body.data.kind]).toEqual([200, "ticket"]);
    const singleBarcode: string = singleReply.body.data.ticket.barcode233;
    const singleRecord = await singleSite.tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, singleBarcode);
    expect(singleRecord.ok && singleRecord.value).toMatchObject({ ticketCode: "SOS", travelClass: "standard" });
    const singleDecoded = await singleSite.tis.verifyEticket(singleBarcode);
    expect(singleDecoded.ok && singleDecoded.value.payload).toMatchObject({
      fareTicketType: "SOS",
      lennonTicketType: "SOS",
      travelClass: "standard",
    });

    for (const badType of ["OFF-PEAK", "sss"]) {
      const malformedOrder: CheckoutOrder = {
        ...order,
        legs: [{ from: "PAD", to: "CDF", farePence: FARE, ticketType: badType, tocCode: "GW" }],
      };
      const malformedSite = await site({ order: malformedOrder });
      const malformedReply = await malformedSite.approve(await malformedSite.passkey.signRootProof(terms()));
      expect([malformedReply.status, malformedReply.body.data.kind]).toEqual([200, "ticket"]);
      const quote = (malformedSite.issueCalls[0] as { readonly request: { readonly quote: Record<string, unknown> } }).request.quote;
      expect(quote.travelClass).toBe("standard");
      expect("ticketCode" in quote).toBe(false);
      const malformedBarcode: string = malformedReply.body.data.ticket.barcode233;
      const malformedRecord = await malformedSite.tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, malformedBarcode);
      expect(malformedRecord.ok && malformedRecord.value).toMatchObject({ ticketCode: null, travelClass: "standard" });
      const malformedDecoded = await malformedSite.tis.verifyEticket(malformedBarcode);
      expect(malformedDecoded.ok && malformedDecoded.value.payload).toMatchObject({
        fareTicketType: "SVR",
        lennonTicketType: "SVR",
        travelClass: "standard",
      });
    }
  });
});
