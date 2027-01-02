import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, setSystemTime, test } from "bun:test";
import type { AccountsBinding } from "../../accounts/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { makeChatRoutes } = await import("../src/chat.ts");
const { clients } = await import("../src/clients.ts");

const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;
const USER = "01JGBR00000000000000000000";
const SECRETS = ["lovelace@example.com", "barcode-of-the-ticket", "a note to the guard", "a name on the ticket", USER];
const TURN = { sessionId: "3f0c8f6e-2b0a-4a53-9d0e-5a1f6a1f0c11", messages: [{ role: "user", content: "Trains to Cardiff?" }] };

const railcard = (code: string, expiresOn: string | null, isDefault = false) => ({ code, label: "", expiresOn, isDefault });
const NOTES = JSON.stringify({ trip: { couponType: "single", passengerName: "a name on the ticket" } });
const VAULT: Readonly<Record<string, unknown>> = {
  account: { userId: USER, email: SECRETS[0], passkeys: [] },
  railcards: [railcard("SRN", "2020-01-01"), railcard("2TR", null), railcard("YNG", "2999-01-01", true)],
  tickets: [{ utn: "ZZ123456789", originCrs: "PAD", destCrs: "CDF", travelDate: "2027-01-12", farePence: 6_020, barcode233: SECRETS[1], meta: NOTES }],
  assistProfile: { wheelchair: true, rampNeeded: false, visualAid: false, hearingAid: false, notes: SECRETS[2] },
  delayRepay: { scheme: "dr30", autoClaim: false, payout: "rail_voucher" },
};

/** The route over a vault that answers, or fails one call with `refusal`, and a chat Worker that keeps what it is sent. */
function gateway({ allow = 9, limited = true, bound = true, refusal = {} as Record<string, object> } = {}) {
  const sent: { readonly body: any; readonly requestId: string | null }[] = [];
  let asked = 0;
  const vault = new Proxy({} as AccountsBinding, {
    get: (_target, method) => async () => refusal[String(method)] ?? { ok: true, value: VAULT[String(method)] },
  });
  const route = makeChatRoutes({
    env: limited ? { CHAT_LIMIT: { limit: async () => ({ success: (asked += 1) <= allow }) } } : {},
    clients: {
      accounts: clients.accounts({ ACCOUNTS: vault }),
      chat: bound
        ? {
            fetch: async (request) => {
              sent.push({ body: await request.json(), requestId: request.headers.get("x-request-id") });
              return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
            },
          }
        : undefined,
    },
  });
  const ask = (body: unknown = TURN, bearer?: string) =>
    route(
      new Request("https://gateway/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify(body),
      }),
    );
  return { ask, sent };
}
const failure = (status: number, code: string) => ({ ok: false, status, code, error: code, message: code });
const leg = (fromCrs: unknown, toCrs: unknown) => ({ fromCrs, toCrs });
const savedTicket = (utn: string, originCrs: string, destCrs: string, meta: string) => ({
  utn,
  originCrs,
  destCrs,
  travelDate: "2027-01-12",
  farePence: 6_020,
  barcode233: SECRETS[1],
  meta,
});

describe("the concierge's route", () => {
  // admits: integration: who a passenger is may come from their vault alone, and five fields of it must not go on.
  test("takes the passenger from the vault and nothing from the body", async () => {
    const door = gateway();
    const claimed = { userId: "someone-else", accountKey: "f".repeat(64), passenger: { railcards: ["SRN"] }, passengerContext: { railcards: ["SRN"] } };
    expect((await door.ask({ ...TURN, ...claimed }, BEARER)).status).toBe(200);
    const [{ body, requestId }] = door.sent as [(typeof door.sent)[number]];
    expect(body).toEqual({
      sessionKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      accountKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      passenger: {
        railcards: ["YNG", "2TR"],
        tickets: [{ utn: "ZZ123456789", from: "PAD", to: "CDF", travelDate: "2027-01-12", farePence: 6_020, isReturn: false }],
        delayRepayScheme: "dr30",
        assist: { wheelchair: true, rampNeeded: false, visualAid: false, hearingAid: false },
      },
      messages: TURN.messages,
    });
    expect(body.accountKey).not.toBe(claimed.accountKey);
    expect(requestId).toMatch(/^req_/);
    for (const secret of SECRETS) expect(JSON.stringify(body)).not.toContain(secret);

    // A return, and notes that say nothing, are both paid by the leg, which never promises too much.
    for (const meta of [NOTES.replace("single", "return"), "{}", "not JSON"]) {
      const held = gateway({ refusal: { tickets: { ok: true, value: [{ ...(VAULT["tickets"] as object[])[0], meta }] } } });
      await held.ask(TURN, BEARER);
      expect(held.sent[0]!.body.passenger.tickets).toMatchObject([{ isReturn: true }]);
    }

    // A guest who names a passenger's conversation does not share its budget.
    await door.ask({ ...TURN, ...claimed });
    expect(door.sent[1]!.body).toEqual({ sessionKey: expect.any(String), accountKey: null, passenger: null, messages: TURN.messages });
    expect(door.sent[1]!.body.sessionKey).not.toBe(body.sessionKey);
  });

  // admits: integration: treating an outage as a guest would take the account's daily cap off it.
  test("makes a guest of an ended session, and refuses when the vault cannot be read", async () => {
    const ended = gateway({ refusal: { account: failure(401, "unauthenticated") } });
    expect((await ended.ask(TURN, BEARER)).status).toBe(200);
    expect(ended.sent[0]!.body).toMatchObject({ accountKey: null, passenger: null });
    for (const method of ["account", "railcards", "tickets", "assistProfile", "delayRepay"]) {
      const down = gateway({ refusal: { [method]: failure(503, "unavailable") } });
      expect((await down.ask(TURN, BEARER)).status).toBe(503);
      expect(down.sent).toEqual([]);
    }
  });

  // admits: boundary-io: a missing limiter or Worker must refuse, and not let turns through uncounted.
  test("refuses over the limit, without a limiter, and without the Worker", async () => {
    const door = gateway({ allow: 1 });
    expect([(await door.ask()).status, (await door.ask()).status]).toEqual([200, 429]);
    expect((await gateway({ limited: false }).ask()).status).toBe(503);
    expect(await (await gateway({ bound: false }).ask()).json()).toMatchObject({ status: 503, code: "chat_unavailable" });
  });

  // admits: integration: gateway resolves read-only Assist status without notes/needs/barcode, counts Slide 11 orders against ORDER_LIMIT, and computes refund/change quotes from verified vault tickets.
  test("resolves read-only Aftercare snapshots inside gateway without leaking notes/needs/barcodes and enforces ORDER_LIMIT", async () => {
    const orderKey = "sale:0123456789abcdef0123456789abcdef";
    let orderLimitCalls = 0;
    const sent: any[] = [];
    const vault = new Proxy({} as AccountsBinding, {
      get: (_target, method) => async () => ({ ok: true, value: VAULT[String(method)] }),
    });
    const tisStub = {
      readAssist: async () => ({
        ok: true,
        value: [
          {
            requestId: "11111111-2222-4333-8444-555555555555",
            utn: "ZZ123456789",
            leg: "outward",
            date: "2027-01-12",
            status: "pending_timeout",
            trains: [{ from: "PAD", to: "CDF", operator: "GW", departs: "10:00", acknowledged: false }],
            needs: { wheelchair: true, rampNeeded: true, visualAid: false, hearingAid: false },
            notes: "secret assist note do not leak",
            answerBy: "2027-01-12T08:00:00Z",
          },
        ],
      }),
      orderStatus: async () => ({
        ok: true,
        value: { reconcileKey: orderKey, status: "needs_review", updatedAt: "2027-01-12T08:10:00Z" },
      }),
      ticketRecord: async () => ({
        ok: true,
        value: {
          utn: "ZZ123456789",
          status: "issued",
          originCrs: "PAD",
          destinationCrs: "CDF",
          totalPence: 6_020,
          isReturn: false,
          band: "offPeak",
          delayRepayScheme: "dr15",
          ticketCode: "SOS",
          travelClass: "standard",
          travelDate: "2027-01-12",
          departureTime: "10:00",
          party: { adults: 1, children: 0, railcard: null },
          paidBackPence: 0,
        },
      }),
      quoteRefund: async () => ({
        ok: true,
        value: { refundable: true, utn: "ZZ123456789", farePence: 6_020, alreadyPaidPence: 0, grossPence: 6_020, adminFeePence: 500, netPence: 5_520 },
      }),
    };
    const route = makeChatRoutes({
      env: {
        CHAT_LIMIT: { limit: async () => ({ success: true }) },
        ORDER_LIMIT: { limit: async () => ({ success: (orderLimitCalls += 1) <= 1 }) },
      },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: vault }),
        tis: clients.tis({ TIS: tisStub as never }),
        chat: {
          fetch: async (request) => {
            sent.push(await request.json());
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const send = (content: string, more: object = {}, bearer?: string) =>
      route(
        new Request("https://gateway/v1/chat/stream", {
          method: "POST",
          headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
          body: JSON.stringify({ sessionId: TURN.sessionId, messages: [{ role: "user", content }], ...more }),
        }),
      );

    expect((await send("Check my Passenger Assist status and refund my ticket", { route: { page: "tickets", utn: "ZZ123456789", orderKey } }, BEARER)).status).toBe(200);
    expect(sent[0].aftercare.assist).toEqual([
      {
        ok: true,
        utn: "ZZ123456789",
        requests: [
          expect.objectContaining({ status: "pending_timeout", turnUpAndGo: expect.stringContaining("turn up and go") }),
        ],
      },
    ]);
    expect(sent[0].aftercare.refundQuotes).toMatchObject([{ ok: true, utn: "ZZ123456789", netPence: 5_520, maxPence: 5_520 }]);
    const serialized = JSON.stringify(sent[0]);
    for (const secret of [...SECRETS, "secret assist note do not leak", "needs"]) expect(serialized).not.toContain(secret);

    // Order status counts against ORDER_LIMIT: first succeeds, second refuses fail-closed without calling tis.orderStatus.
    expect((await send(`Check order ${orderKey}`)).status).toBe(200);
    expect(sent[1].aftercare.orders).toEqual([{ ok: true, reconcileKey: orderKey, status: "needs_review", updatedAt: "2027-01-12T08:10:00Z" }]);
    expect((await send(`Check order ${orderKey}`)).status).toBe(200);
    expect(sent[2].aftercare.orders).toMatchObject([{ ok: false, reconcileKey: orderKey, code: "rate_limited" }]);
    expect(orderLimitCalls).toBe(2);
  });

  // admits: boundary-io: simulates deploy/rollback skew where an older closed-struct chat Worker refuses the new aftercare field with 400.
  test("retries without aftercare snapshot when an older chat Worker refuses the field with 400", async () => {
    const orderKey = "sale:0123456789abcdef0123456789abcdef";
    const received: any[] = [];
    const route = makeChatRoutes({
      env: {
        CHAT_LIMIT: { limit: async () => ({ success: true }) },
        ORDER_LIMIT: { limit: async () => ({ success: true }) },
      },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: {} as never }),
        tis: clients.tis({
          TIS: {
            orderStatus: async () => ({ ok: true, value: { reconcileKey: orderKey, status: "reconciling", updatedAt: "2027-01-12T08:10:00Z" } }),
          } as never,
        }),
        chat: {
          fetch: async (request) => {
            const body = (await request.json()) as Record<string, unknown>;
            received.push(body);
            if ("aftercare" in body) return Response.json({ code: "invalid_request" }, { status: 400 });
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const res = await route(
      new Request("https://gateway/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({
          sessionId: TURN.sessionId,
          messages: [{ role: "user", content: "Where is my ticket? I paid" }],
          route: { page: "tickets", orderKey },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(received).toHaveLength(2);
    expect(received[0]).toHaveProperty("aftercare");
    expect(received[1]).not.toHaveProperty("aftercare");
    expect(received[1].route).toEqual({ page: "tickets" });
  });

  // admits: integration: spans makeChatRoutes, passengerOf, aftercareForChat, orderStatus, and quoteTicketChange across gateway modules.
  test("validates OrderKey before ORDER_LIMIT, prioritizes pasted barcodes & message UTN/corridor, enforces past-date/tomorrow/multi-turn change context, propagates legs/restrictionCode, and excludes ended tickets", async () => {
    const BARCODE_A = "A".repeat(233);
    const BARCODE_B = "B".repeat(233);
    const BARCODE_C = "C".repeat(233);
    const twoTickets = [
      { utn: "ZZ111111111", originCrs: "PAD", destCrs: "CDF", travelDate: "2027-01-12", farePence: 6_020, barcode233: BARCODE_A, meta: NOTES },
      { utn: "ZZ222222222", originCrs: "EDB", destCrs: "KGX", travelDate: "2027-01-14", farePence: 12_000, barcode233: BARCODE_B, meta: NOTES },
      {
        utn: "ZZ333333333",
        originCrs: "PAD",
        destCrs: "CDF",
        travelDate: "2027-01-20",
        farePence: 6_020,
        barcode233: BARCODE_C,
        meta: NOTES,
        ended: { how: "refunded" as const },
      },
    ];
    let orderLimitCalls = 0;
    const assistBarcodes: string[] = [];
    const journeyUrls: string[] = [];
    const sent: any[] = [];
    const vault = new Proxy({} as AccountsBinding, {
      get: (_target, method) => async () => ({
        ok: true,
        value: String(method) === "tickets" ? twoTickets : VAULT[String(method)],
      }),
    });
    const tisStub = {
      readAssist: async (_org: string, barcode: string) => {
        assistBarcodes.push(barcode);
        if (barcode === BARCODE_C) {
          return {
            ok: true,
            value: [
              {
                requestId: "22222222-3333-4444-8555-666666666666",
                utn: "ZZ999999999",
                leg: "outward",
                date: "2027-01-15",
                status: "confirmed",
                trains: [{ from: "PAD", to: "CDF", operator: "GW", departs: "10:00", acknowledged: true }],
                needs: { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false },
                notes: "private",
                answerBy: "2027-01-15T08:00:00Z",
              },
            ],
          };
        }
        return { ok: true, value: [] };
      },
      orderStatus: async (_org: string, reconcileKey: string) => ({
        ok: true,
        value: { reconcileKey, status: "issued", updatedAt: "2027-01-12T08:00:00Z" },
      }),
      ticketRecord: async (_org: string, barcode: string) => {
        const isSecond = barcode === BARCODE_B;
        return {
          ok: true,
          value: {
            utn: isSecond ? "ZZ222222222" : "ZZ111111111",
            status: "issued",
            originCrs: isSecond ? "EDB" : "PAD",
            destinationCrs: isSecond ? "KGX" : "CDF",
            totalPence: isSecond ? 12_000 : 6_020,
            isReturn: false,
            band: "offPeak",
            delayRepayScheme: "dr15",
            ticketCode: "SOS",
            travelClass: "standard",
            travelDate: isSecond ? "2027-01-14" : "2027-01-12",
            departureTime: "10:00",
            party: { adults: 1, children: 0, railcard: null },
            paidBackPence: 0,
          },
        };
      },
      quoteRefund: async (_org: string, req: { utn: string }) => ({
        ok: true,
        value: {
          refundable: true,
          utn: req.utn,
          farePence: req.utn === "ZZ222222222" ? 12_000 : 6_020,
          alreadyPaidPence: 0,
          grossPence: req.utn === "ZZ222222222" ? 12_000 : 6_020,
          adminFeePence: 500,
          netPence: req.utn === "ZZ222222222" ? 11_500 : 5_520,
        },
      }),
      quoteChange: async (_org: string, req: { utn: string; newFarePence: number }) => ({
        ok: true,
        value: {
          changeable: true,
          utn: req.utn,
          oldFarePence: 6_020,
          newFarePence: req.newFarePence,
          fareDifferencePence: Math.max(0, req.newFarePence - 6_020),
          adminFeePence: 500,
          totalDuePence: Math.max(0, req.newFarePence - 6_020) + 500,
        },
      }),
    };
    const journeyStub = {
      handle: async (req: { url: string }) => {
        journeyUrls.push(req.url);
        const url = new URL(req.url);
        const departAfter = url.searchParams.get("departAfter") ?? "10:00";
        const departs = departAfter === "15:00" ? "15:18" : departAfter;
        const arrives = departAfter === "15:00" ? "17:06" : "14:06";
        return {
          status: 200,
          headers: [["content-type", "application/json"]],
          body: new TextEncoder().encode(
            JSON.stringify({
              from: { crs: "PAD", name: "London Paddington" },
              to: { crs: "CDF", name: "Cardiff Central" },
              date: url.searchParams.get("date") ?? "2027-01-12",
              journeys: [
                {
                  departure: { time: departs, dayOffset: 0 },
                  arrival: { time: arrives, dayOffset: 0 },
                  legs: [
                    {
                      toc: "GW",
                      from: { crs: "PAD", name: "London Paddington" },
                      to: { crs: "CDF", name: "Cardiff Central" },
                      departure: { time: departs, dayOffset: 0 },
                      arrival: { time: arrives, dayOffset: 0 },
                    },
                  ],
                  splitTicket: {
                    throughPence: 6_520,
                    splitPence: 6_520,
                    savingsPence: 0,
                    bookingFeePence: 0,
                    isSplit: false,
                    splitStations: [],
                    routeing: { permitted: true, reason: "direct", matchedMaps: [] },
                    legs: [
                      {
                        from: { crs: "PAD", name: "London Paddington" },
                        to: { crs: "CDF", name: "Cardiff Central" },
                        amountPence: 6_520,
                        ticket: { code: "SOS", description: "Off-Peak Single" },
                        toc: "GW",
                      },
                    ],
                  },
                  ticketOptions: [
                    {
                      id: "sos-std",
                      ticketCode: "SOS",
                      description: "Off-Peak Single",
                      band: "offPeak",
                      kind: "single",
                      travelClass: "standard",
                      amountPence: 6_520,
                      partyTotalPence: 6_520,
                      undiscountedPartyTotalPence: 6_520,
                      railcardExclusion: null,
                      restrictionCode: "B1",
                      validForDeparture: true,
                    },
                  ],
                },
              ],
            }),
          ).buffer,
        };
      },
    };
    const route = makeChatRoutes({
      env: {
        CHAT_LIMIT: { limit: async () => ({ success: true }) },
        ORDER_LIMIT: { limit: async () => ({ success: (orderLimitCalls += 1) <= 10 }) },
      },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: vault }),
        tis: clients.tis({ TIS: tisStub as never }),
        journey: clients.journey({ JOURNEY: journeyStub as never }),
        chat: {
          fetch: async (request) => {
            sent.push(await request.json());
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const send = (messages: readonly { role: "user" | "assistant"; content: string }[], more: object = {}, bearer?: string) =>
      route(
        new Request("https://gateway/v1/chat/stream", {
          method: "POST",
          headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
          body: JSON.stringify({ sessionId: TURN.sessionId, messages, ...more }),
        }),
      );

    // Sub-16-char key fails OrderKey ({16,256}), consumes zero ORDER_LIMIT calls, and never triggers a 400 retry.
    expect((await send([{ role: "user", content: "Check order sale:0123456789" }])).status).toBe(200);
    expect(orderLimitCalls).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("aftercare");

    // Ended ticket ZZ333333333 is excluded from PassengerContext.tickets even though its travelDate is newest.
    expect((await send([{ role: "user", content: "Refund my ticket from Edinburgh to London Kings Cross" }], { route: { page: "tickets", utn: "ZZ111111111" } }, BEARER)).status).toBe(200);
    expect(sent[1].passenger.tickets.map(({ utn }: { utn: string }) => utn)).toEqual(["ZZ222222222", "ZZ111111111"]);
    // Explicit corridor in the message selects ZZ222222222 over route.utn (ZZ111111111).
    expect(sent[1].aftercare.refundQuotes).toMatchObject([{ ok: true, utn: "ZZ222222222", netPence: 11_500 }]);

    // Explicitly pasted 233-char barcode wins over vault ticket when signed in, without stamping vault UTN.
    expect((await send([{ role: "user", content: `Check Passenger Assist status for ${BARCODE_C}` }], { route: { page: "tickets", utn: "ZZ111111111" } }, BEARER)).status).toBe(200);
    expect(assistBarcodes).toEqual([BARCODE_C]);
    expect(sent[2].aftercare.assist).toMatchObject([{ ok: true, utn: "ZZ999999999", requests: [{ status: "confirmed" }] }]);

    // Explicit past date returns new_train_departed instead of substituting record.travelDate.
    expect((await send([{ role: "user", content: "Change my ticket to 2026-01-01 at 12:00" }], { route: { page: "tickets", utn: "ZZ111111111" } }, BEARER)).status).toBe(200);
    expect(sent[3].aftercare.changeQuotes).toMatchObject([{ ok: false, utn: "ZZ111111111", code: "new_train_departed" }]);

    // An earlier unrelated search date must not override current-turn "tomorrow".
    journeyUrls.length = 0;
    expect(
      (
        await send(
          [
            { role: "user", content: "Find trains on 2027-01-25" },
            { role: "assistant", content: "Here are trains on 2027-01-25." },
            { role: "user", content: "Change my ticket to tomorrow" },
          ],
          { route: { page: "tickets", utn: "ZZ111111111" } },
          BEARER,
        )
      ).status,
    ).toBe(200);
    expect(journeyUrls.length).toBeGreaterThan(0);
    expect(journeyUrls.every((u) => !u.includes("date=2027-01-25"))).toBe(true);
    expect(sent[4].aftercare.changeQuotes[0]).toMatchObject({ ok: true, utn: "ZZ111111111" });
    expect(sent[4].aftercare.changeQuotes[0].date).not.toBe("2027-01-25");

    // Multi-turn change follow-ups resolve candidate trains and propagate replacement legs and restrictionCode.
    journeyUrls.length = 0;
    expect(
      (
        await send(
          [
            { role: "user", content: "Change my ticket" },
            { role: "assistant", content: "What time would you like?" },
            { role: "user", content: "What about 15:00 instead?" },
          ],
          { route: { page: "tickets", utn: "ZZ111111111" } },
          BEARER,
        )
      ).status,
    ).toBe(200);
    expect(journeyUrls.some((u) => u.includes("departAfter=15%3A00"))).toBe(true);
    expect(sent[5].aftercare.changeQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZ111111111",
      departs: "15:18",
      restrictionCode: "B1",
      legs: [{ from: "PAD", to: "CDF", operator: "GW", departs: "15:18", arrives: "17:06" }],
    });
  });

  // admits: algorithmic: pins max(bumpClock(record.departureTime), bumpClock(now.time)) on same-day unscheduled-time change requests, preserves future booked departure, and keeps explicit past-time new_train_departed refusal; types and lint cannot express London-clock ordering.
  test("clamps same-day unscheduled-time change departAfter to at least now.time when booked train has passed", async () => {
    setSystemTime(new Date("2027-01-12T11:12:00Z"));
    try {
      let bookedDeparture = "09:00";
      const journeyUrls: string[] = [];
      const sent: any[] = [];
      const vault = new Proxy({} as AccountsBinding, {
        get: (_target, method) => async () => ({ ok: true, value: VAULT[String(method)] }),
      });
      const tisStub = {
        ticketRecord: async () => ({
          ok: true,
          value: {
            utn: "ZZ123456789",
            status: "issued",
            originCrs: "PAD",
            destinationCrs: "CDF",
            totalPence: 6_020,
            isReturn: false,
            band: "offPeak",
            delayRepayScheme: "dr15",
            ticketCode: "SOS",
            travelClass: "standard",
            travelDate: "2027-01-12",
            departureTime: bookedDeparture,
            party: { adults: 1, children: 0, railcard: null },
            paidBackPence: 0,
          },
        }),
        quoteChange: async (_org: string, req: { utn: string; newFarePence: number }) => ({
          ok: true,
          value: {
            changeable: true,
            utn: req.utn,
            oldFarePence: 6_020,
            newFarePence: req.newFarePence,
            fareDifferencePence: Math.max(0, req.newFarePence - 6_020),
            adminFeePence: 500,
            totalDuePence: Math.max(0, req.newFarePence - 6_020) + 500,
          },
        }),
      };
      const journeyStub = {
        handle: async (req: { url: string }) => {
          journeyUrls.push(req.url);
          const url = new URL(req.url);
          const departAfter = url.searchParams.get("departAfter") ?? "09:00";
          const trains =
            departAfter < "11:13"
              ? [
                  { departs: "09:15", arrives: "11:03" },
                  { departs: "09:45", arrives: "11:33" },
                  { departs: "10:15", arrives: "12:03" },
                  { departs: "10:45", arrives: "12:33" },
                ]
              : [{ departs: departAfter >= "14:01" ? "14:30" : "11:30", arrives: departAfter >= "14:01" ? "16:18" : "13:18" }];
          return {
            status: 200,
            headers: [["content-type", "application/json"]],
            body: new TextEncoder().encode(
              JSON.stringify({
                from: { crs: "PAD", name: "London Paddington" },
                to: { crs: "CDF", name: "Cardiff Central" },
                date: url.searchParams.get("date") ?? "2027-01-12",
                journeys: trains.map(({ departs, arrives }) => ({
                  departure: { time: departs, dayOffset: 0 },
                  arrival: { time: arrives, dayOffset: 0 },
                  legs: [
                    {
                      toc: "GW",
                      from: { crs: "PAD", name: "London Paddington" },
                      to: { crs: "CDF", name: "Cardiff Central" },
                      departure: { time: departs, dayOffset: 0 },
                      arrival: { time: arrives, dayOffset: 0 },
                    },
                  ],
                  splitTicket: {
                    throughPence: 6_520,
                    splitPence: 6_520,
                    savingsPence: 0,
                    bookingFeePence: 0,
                    isSplit: false,
                    splitStations: [],
                    routeing: { permitted: true, reason: "direct", matchedMaps: [] },
                    legs: [
                      {
                        from: { crs: "PAD", name: "London Paddington" },
                        to: { crs: "CDF", name: "Cardiff Central" },
                        amountPence: 6_520,
                        ticket: { code: "SOS", description: "Off-Peak Single" },
                        toc: "GW",
                      },
                    ],
                  },
                  ticketOptions: [
                    {
                      id: "sos-std",
                      ticketCode: "SOS",
                      description: "Off-Peak Single",
                      band: "offPeak",
                      kind: "single",
                      travelClass: "standard",
                      amountPence: 6_520,
                      partyTotalPence: 6_520,
                      undiscountedPartyTotalPence: 6_520,
                      railcardExclusion: null,
                      restrictionCode: "B1",
                      validForDeparture: true,
                    },
                  ],
                })),
              }),
            ).buffer,
          };
        },
      };
      const darwinStub = {
        board: async ({ crs }: { crs: string }) => ({
          ok: true,
          value: {
            source: "live",
            attribution: "",
            generatedAt: "2027-01-12T11:12:00Z",
            crs,
            stationName: crs,
            services: [
              {
                serviceId: "svc-0900",
                operator: "GWR",
                operatorCode: "GW",
                origin: "London Paddington",
                destination: "Cardiff Central",
                alightingCrs: "CDF",
                platform: null,
                scheduledDeparture: "09:00",
                expectedDeparture: null,
                cancelled: true,
                delay: null,
                reason: "Signal failure",
              },
            ],
          },
        }),
      };
      const route = makeChatRoutes({
        env: { CHAT_LIMIT: { limit: async () => ({ success: true }) } },
        clients: {
          accounts: clients.accounts({ ACCOUNTS: vault }),
          darwin: clients.darwin({ DARWIN: darwinStub as never }),
          tis: clients.tis({ TIS: tisStub as never }),
          journey: clients.journey({ JOURNEY: journeyStub as never }),
          chat: {
            fetch: async (request) => {
              sent.push(await request.json());
              return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
            },
          },
        },
      });
      const send = (content: string) =>
        route(
          new Request("https://gateway/v1/chat/stream", {
            method: "POST",
            headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${BEARER}` },
            body: JSON.stringify({
              sessionId: TURN.sessionId,
              messages: [{ role: "user", content }],
              route: { page: "tickets", utn: "ZZ123456789" },
            }),
          }),
        );

      // Booked 09:00 cancelled, current London time 11:12, no explicit time -> searches from 11:13 instead of 09:01.
      expect((await send("My train was cancelled, change my ticket")).status).toBe(200);
      const searchUrls = journeyUrls.filter((u) => new URL(u).searchParams.get("limit") === "4");
      expect(searchUrls).toHaveLength(1);
      expect(new URL(searchUrls[0]!).searchParams.get("departAfter")).toBe("11:13");
      expect(sent[0].aftercare.changeQuotes[0]).toMatchObject({
        ok: true,
        utn: "ZZ123456789",
        date: "2027-01-12",
        departs: "11:30",
        circumstance: "disruption",
        serviceId: "svc-0900",
      });

      // Booked 14:00 still ahead at 11:12, no explicit time -> keeps bumped booked departure 14:01.
      journeyUrls.length = 0;
      bookedDeparture = "14:00";
      expect((await send("Change my ticket")).status).toBe(200);
      const futureSearchUrls = journeyUrls.filter((u) => new URL(u).searchParams.get("limit") === "4");
      expect(futureSearchUrls).toHaveLength(1);
      expect(new URL(futureSearchUrls[0]!).searchParams.get("departAfter")).toBe("14:01");
      expect(sent[1].aftercare.changeQuotes[0]).toMatchObject({ ok: true, utn: "ZZ123456789", date: "2027-01-12", departs: "14:30" });

      // Explicit same-day past time (10:00 <= 11:12) still fails closed with new_train_departed.
      journeyUrls.length = 0;
      bookedDeparture = "09:00";
      expect((await send("Change my ticket to 10:00")).status).toBe(200);
      expect(journeyUrls).toHaveLength(0);
      expect(sent[2].aftercare.changeQuotes).toMatchObject([{ ok: false, utn: "ZZ123456789", code: "new_train_departed" }]);
    } finally {
      setSystemTime();
    }
  });

  // admits: algorithmic: validates first/last leg extraction, areLinkedTerminals gating, self-loop rejection, and isReturn isolation across malformed legs.
  test("extracts validated linked boardAt and alightAt from diverted ticket meta and drops unlinked or malformed legs fail-closed", async () => {
    const cases = [
      // Diverted origin (single leg and multi-leg)
      savedTicket("ZZ000000001", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "BGN")] } })),
      savedTicket("ZZ000000002", "PAD", "BGN", JSON.stringify({ trip: { couponType: "return", legs: [leg("EUS", "SWI"), leg("SWI", "BGN")] } })),
      // Diverted destination
      savedTicket("ZZ000000003", "BGN", "PAD", JSON.stringify({ trip: { couponType: "single", legs: [leg("BGN", "EUS")] } })),
      // Diverted at both ends (London + Manchester linked terminals)
      savedTicket("ZZ000000004", "PAD", "MAN", JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "MCV")] } })),
      // Ordinary ticket (sold === leg endpoints)
      savedTicket("ZZ000000005", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("PAD", "BGN")] } })),
      // Unlinked origin -> dropped fail-closed, isReturn preserved
      savedTicket("ZZ000000006", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("MAN", "BGN")] } })),
      // Linked origin paired with unlinked destination -> entire diverted override dropped fail-closed
      savedTicket("ZZ000000007", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "PLY")] } })),
      // Self-loop (effective board === alight) -> dropped fail-closed
      savedTicket("ZZ000000008", "PAD", "EUS", JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "EUS")] } })),
      // Malformed CRS in legs -> dropped fail-closed without breaking isReturn
      savedTicket("ZZ000000009", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("bad", "BGN")] } })),
    ];
    const door = gateway({ refusal: { tickets: { ok: true, value: cases } } });
    expect((await door.ask(TURN, BEARER)).status).toBe(200);
    const projected = door.sent[0]!.body.passenger.tickets;
    expect(projected).toEqual([
      { utn: "ZZ000000001", from: "PAD", to: "BGN", boardAt: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000002", from: "PAD", to: "BGN", boardAt: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: true },
      { utn: "ZZ000000003", from: "BGN", to: "PAD", alightAt: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000004", from: "PAD", to: "MAN", boardAt: "EUS", alightAt: "MCV", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000005", from: "PAD", to: "BGN", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000006", from: "PAD", to: "BGN", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000007", from: "PAD", to: "BGN", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000008", from: "PAD", to: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
      { utn: "ZZ000000009", from: "PAD", to: "BGN", travelDate: "2027-01-12", farePence: 6_020, isReturn: false },
    ]);
  });

  // admits: boundary-io: simulates deploy/rollback skew where an older closed-struct chat Worker refuses diverted boardAt/alightAt fields with HTTP 400.
  test("retries without diverted boardAt and alightAt when an older chat Worker refuses them with 400", async () => {
    const received: any[] = [];
    const divertedMeta = JSON.stringify({ trip: { couponType: "single", legs: [{ fromCrs: "EUS", toCrs: "BGN" }] } });
    const vault = new Proxy({} as AccountsBinding, {
      get: (_target, method) => async () => ({
        ok: true,
        value:
          String(method) === "tickets"
            ? [{ utn: "ZZDIVERT001", originCrs: "PAD", destCrs: "BGN", travelDate: "2027-01-12", farePence: 6_020, barcode233: SECRETS[1], meta: divertedMeta }]
            : VAULT[String(method)],
      }),
    });
    const route = makeChatRoutes({
      env: { CHAT_LIMIT: { limit: async () => ({ success: true }) } },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: vault }),
        chat: {
          fetch: async (request) => {
            const body = (await request.json()) as any;
            received.push(body);
            if (body.passenger?.tickets?.some((t: Record<string, unknown>) => "boardAt" in t || "alightAt" in t)) {
              return Response.json({ code: "invalid_request" }, { status: 400 });
            }
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const res = await route(
      new Request("https://gateway/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${BEARER}` },
        body: JSON.stringify(TURN),
      }),
    );
    expect(res.status).toBe(200);
    expect(received).toHaveLength(2);
    expect(received[0].passenger.tickets[0]).toMatchObject({ from: "PAD", to: "BGN", boardAt: "EUS" });
    expect(received[1].passenger.tickets[0]).not.toHaveProperty("boardAt");
    expect(received[1].passenger.tickets[0]).toMatchObject({ from: "PAD", to: "BGN" });
  });

  // admits: integration: spans makeChatRoutes, divertedRouteOf, selectTicket, findDisruptedService with matchesBookedDeparture, quoteTicketRefund, and quoteTicketChange across gateway modules.
  test("resolves diverted-terminal disruption refund and change quotes on linked boards, omits outward diversion on outwardUsed, and leaves ordinary tickets unchanged", async () => {
    const darwinQueries: Array<{ readonly crs: string; readonly to?: string; readonly rows?: number }> = [];
    const sent: any[] = [];
    const barcode1 = SECRETS[1]!;
    const records: Record<string, any> = {
      [barcode1]: {
        utn: "ZZDIVERT001",
        status: "issued",
        originCrs: "PAD",
        destinationCrs: "BGN",
        totalPence: 5_460,
        isReturn: false,
        band: "advance",
        delayRepayScheme: "dr15",
        ticketCode: "ADV",
        travelClass: "standard",
        travelDate: "2027-01-12",
        departureTime: "10:03",
        party: { adults: 1, children: 0, railcard: null },
        paidBackPence: 0,
      },
      ["B".repeat(233)]: {
        utn: "ZZDIVERT002",
        status: "issued",
        originCrs: "BGN",
        destinationCrs: "PAD",
        totalPence: 5_460,
        isReturn: false,
        band: "advance",
        delayRepayScheme: "dr15",
        ticketCode: "ADV",
        travelClass: "standard",
        travelDate: "2027-01-12",
        departureTime: "16:40",
        party: { adults: 1, children: 0, railcard: null },
        paidBackPence: 0,
      },
      ["C".repeat(233)]: {
        utn: "ZZDIVRET003",
        status: "issued",
        originCrs: "PAD",
        destinationCrs: "BGN",
        totalPence: 9_000,
        isReturn: true,
        band: "offPeak",
        delayRepayScheme: "dr15",
        ticketCode: "SVR",
        travelClass: "standard",
        travelDate: "2027-01-12",
        departureTime: "10:03",
        party: { adults: 1, children: 0, railcard: null },
        paidBackPence: 0,
      },
      ["D".repeat(233)]: {
        utn: "ZZORD000004",
        status: "issued",
        originCrs: "PAD",
        destinationCrs: "CDF",
        totalPence: 6_020,
        isReturn: false,
        band: "offPeak",
        delayRepayScheme: "dr15",
        ticketCode: "SOS",
        travelClass: "standard",
        travelDate: "2027-01-12",
        departureTime: "11:00",
        party: { adults: 1, children: 0, railcard: null },
        paidBackPence: 0,
      },
      ["E".repeat(233)]: {
        utn: "ZZUNLINK005",
        status: "issued",
        originCrs: "PAD",
        destinationCrs: "BGN",
        totalPence: 6_020,
        isReturn: false,
        band: "offPeak",
        delayRepayScheme: "dr15",
        ticketCode: "SOS",
        travelClass: "standard",
        travelDate: "2027-01-12",
        departureTime: "11:00",
        party: { adults: 1, children: 0, railcard: null },
        paidBackPence: 0,
      },
    };
    const vaultTickets = [
      { ...savedTicket("ZZDIVERT001", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "BGN")] } })), barcode233: SECRETS[1], farePence: 5_460 },
      { ...savedTicket("ZZDIVERT002", "BGN", "PAD", JSON.stringify({ trip: { couponType: "single", legs: [leg("BGN", "EUS")] } })), barcode233: "B".repeat(233), farePence: 5_460 },
      { ...savedTicket("ZZDIVRET003", "PAD", "BGN", JSON.stringify({ trip: { couponType: "return", legs: [leg("EUS", "BGN")] } })), barcode233: "C".repeat(233), farePence: 9_000 },
      { ...savedTicket("ZZORD000004", "PAD", "CDF", JSON.stringify({ trip: { couponType: "single", legs: [leg("PAD", "CDF")] } })), barcode233: "D".repeat(233), farePence: 6_020 },
      { ...savedTicket("ZZUNLINK005", "PAD", "BGN", JSON.stringify({ trip: { couponType: "single", legs: [leg("MAN", "BGN")] } })), barcode233: "E".repeat(233), farePence: 6_020 },
    ];
    const vault = new Proxy({} as AccountsBinding, {
      get: (_target, method) => async () => ({
        ok: true,
        value: String(method) === "tickets" ? vaultTickets : VAULT[String(method)],
      }),
    });
    const darwinStub = {
      board: async (query: { crs: string; to?: string }) => {
        darwinQueries.push(query);
        const services =
          query.crs === "EUS" && query.to === "BGN"
            ? [
                {
                  serviceId: "DIVERTED_EUS_BGN_0936",
                  operator: "GWR",
                  operatorCode: "GW",
                  origin: "London Euston",
                  destination: "Bridgend",
                  alightingCrs: "BGN",
                  platform: "1",
                  scheduledDeparture: "09:36",
                  expectedDeparture: null,
                  cancelled: true,
                  delay: null,
                  reason: "Earlier disruption",
                },
                {
                  serviceId: "DIVERTED_EUS_BGN_1036",
                  operator: "GWR",
                  operatorCode: "GW",
                  origin: "London Euston",
                  destination: "Bridgend",
                  alightingCrs: "BGN",
                  platform: "1",
                  scheduledDeparture: "10:36",
                  expectedDeparture: "11:11",
                  cancelled: false,
                  delay: { minutes: 35, basis: "arrival" },
                  reason: null,
                },
              ]
            : query.crs === "BGN" && query.to === "EUS"
              ? [
                  {
                    serviceId: "DIVERTED_BGN_EUS_1640",
                    operator: "GWR",
                    operatorCode: "GW",
                    origin: "Bridgend",
                    destination: "London Euston",
                    alightingCrs: "EUS",
                    platform: "2",
                    scheduledDeparture: "16:40",
                    expectedDeparture: null,
                    cancelled: true,
                    delay: null,
                    reason: "Signal failure",
                  },
                ]
              : query.crs === "PAD" && query.to === "CDF"
                ? [
                    {
                      serviceId: "ORD_PAD_CDF_1100",
                      operator: "GWR",
                      operatorCode: "GW",
                      origin: "London Paddington",
                      destination: "Cardiff Central",
                      alightingCrs: "CDF",
                      platform: "3",
                      scheduledDeparture: "11:00",
                      expectedDeparture: null,
                      cancelled: true,
                      delay: null,
                      reason: "Points failure",
                    },
                  ]
                : [];
        return {
          ok: true,
          value: { source: "live", attribution: "", generatedAt: "2027-01-12T12:00:00Z", crs: query.crs, stationName: query.crs, services },
        };
      },
    };
    const tisStub = {
      ticketRecord: async (_org: string, barcode233: string) => ({ ok: true, value: records[barcode233] }),
      quoteRefund: async (_org: string, req: { utn: string; circumstance: string; usedOutwardFarePence?: number }) => {
        const rec = Object.values(records).find((r) => r.utn === req.utn)!;
        if (rec.band === "advance" && req.circumstance !== "disruption") {
          return { ok: true, value: { refundable: false, reason: "advance_not_refundable" } };
        }
        const used = req.usedOutwardFarePence ?? 0;
        const gross = Math.max(0, rec.totalPence - used);
        const adminFeePence = req.circumstance === "disruption" ? 0 : 500;
        return {
          ok: true,
          value: {
            refundable: true,
            farePence: rec.totalPence,
            alreadyPaidPence: 0,
            grossPence: gross,
            adminFeePence,
            netPence: Math.max(0, gross - adminFeePence),
          },
        };
      },
      quoteChange: async (_org: string, req: { utn: string; newFarePence: number; circumstance: string }) => {
        const rec = Object.values(records).find((r) => r.utn === req.utn)!;
        const adminFeePence = req.circumstance === "disruption" ? 0 : 500;
        const diff = Math.max(0, req.newFarePence - rec.totalPence);
        return {
          ok: true,
          value: {
            changeable: true,
            utn: req.utn,
            oldFarePence: rec.totalPence,
            newFarePence: req.newFarePence,
            fareDifferencePence: diff,
            adminFeePence,
            totalDuePence: diff + adminFeePence,
          },
        };
      },
    };
    const journeyStub = {
      handle: async (req: { url: string }) => {
        const url = new URL(req.url);
        const from = url.searchParams.get("from") ?? "PAD";
        const to = url.searchParams.get("to") ?? "BGN";
        return {
          status: 200,
          headers: [["content-type", "application/json"]],
          body: new TextEncoder().encode(
            JSON.stringify({
              from: { crs: from, name: from },
              to: { crs: to, name: to },
              date: url.searchParams.get("date") ?? "2027-01-19",
              journeys: [
                {
                  departure: { time: "10:48", dayOffset: 0 },
                  arrival: { time: "12:58", dayOffset: 0 },
                  legs: [{ toc: "GW", from: { crs: from, name: from }, to: { crs: to, name: to }, departure: { time: "10:48", dayOffset: 0 }, arrival: { time: "12:58", dayOffset: 0 } }],
                  splitTicket: {
                    throughPence: 5_460,
                    splitPence: 5_460,
                    savingsPence: 0,
                    bookingFeePence: 0,
                    isSplit: false,
                    splitStations: [],
                    routeing: { permitted: true, reason: "direct", matchedMaps: [] },
                    legs: [{ from: { crs: from, name: from }, to: { crs: to, name: to }, amountPence: 5_460, ticket: { code: "ADV", description: "Advance Single" }, toc: "GW" }],
                  },
                  ticketOptions: [
                    { id: "adv-std", ticketCode: "ADV", description: "Advance Single", band: "advance", kind: "single", travelClass: "standard", amountPence: 5_460, partyTotalPence: 5_460, undiscountedPartyTotalPence: 5_460, railcardExclusion: null, restrictionCode: null, validForDeparture: true },
                    { id: "sos-std", ticketCode: "SOS", description: "Off-Peak Single", band: "offPeak", kind: "single", travelClass: "standard", amountPence: 5_000, partyTotalPence: 5_000, undiscountedPartyTotalPence: 5_000, railcardExclusion: null, restrictionCode: null, validForDeparture: true },
                    { id: "svr-std", ticketCode: "SVR", description: "Off-Peak Return", band: "offPeak", kind: "return", travelClass: "standard", amountPence: 9_000, partyTotalPence: 9_000, undiscountedPartyTotalPence: 9_000, railcardExclusion: null, restrictionCode: null, validForDeparture: true },
                  ],
                },
              ],
            }),
          ).buffer,
        };
      },
    };
    const route = makeChatRoutes({
      env: { CHAT_LIMIT: { limit: async () => ({ success: true }) } },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: vault }),
        darwin: clients.darwin({ DARWIN: darwinStub as never }),
        tis: clients.tis({ TIS: tisStub as never }),
        journey: clients.journey({ JOURNEY: journeyStub as never }),
        chat: {
          fetch: async (request) => {
            sent.push(await request.json());
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const send = (content: string, routeCtx?: object) =>
      route(
        new Request("https://gateway/v1/chat/stream", {
          method: "POST",
          headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${BEARER}` },
          body: JSON.stringify({
            sessionId: TURN.sessionId,
            messages: [{ role: "user", content }],
            ...(routeCtx === undefined ? {} : { route: routeCtx }),
          }),
        }),
      );

    // 1. Diverted origin Advance ticket (10:03 startWithLink -> 10:36 EUS): disruption refund matches 10:36 (not 09:36) via matchesBookedDeparture & sets boardAt: "EUS", adminFeePence: 0.
    expect((await send("My train from London Euston to Bridgend is disrupted, refund my ticket")).status).toBe(200);
    expect(darwinQueries).toContainEqual({ crs: "EUS", to: "BGN", rows: 20 });
    expect(sent[0].aftercare.refundQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZDIVERT001",
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      circumstance: "disruption",
      serviceId: "DIVERTED_EUS_BGN_1036",
      adminFeePence: 0,
      netPence: 5_460,
    });
    expect(sent[0].aftercare.refundQuotes[0]).not.toHaveProperty("alightAt");

    // 2. Diverted origin Advance ticket: disruption change waives fee and surfaces boardAt: "EUS".
    expect((await send("My train from London Euston to Bridgend was delayed, change my ticket to 2027-01-19")).status).toBe(200);
    expect(sent[1].aftercare.changeQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZDIVERT001",
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      crsRoute: "PAD-BGN",
      circumstance: "disruption",
      serviceId: "DIVERTED_EUS_BGN_1036",
      adminFeePence: 0,
      totalDuePence: 0,
      maxPence: 0,
    });
    expect(sent[1].aftercare.changeQuotes[0]).not.toHaveProperty("alightAt");

    // 3. Diverted destination Advance ticket (BGN -> PAD, alightAt: EUS): disruption refund queries BGN -> EUS and surfaces alightAt: "EUS".
    expect((await send("My train from Bridgend to London Euston was cancelled, refund my ticket")).status).toBe(200);
    expect(darwinQueries).toContainEqual({ crs: "BGN", to: "EUS", rows: 20 });
    expect(sent[2].aftercare.refundQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZDIVERT002",
      from: "BGN",
      to: "PAD",
      alightAt: "EUS",
      circumstance: "disruption",
      serviceId: "DIVERTED_BGN_EUS_1640",
      adminFeePence: 0,
    });
    expect(sent[2].aftercare.refundQuotes[0]).not.toHaveProperty("boardAt");

    // 4. Diverted open return with outwardUsed: true omits outward boardAt so return-half refund succeeds without station_not_linked.
    darwinQueries.length = 0;
    expect((await send("My train was cancelled, refund ticket ZZDIVRET003, outward used")).status).toBe(200);
    expect(darwinQueries).toEqual([{ crs: "BGN", to: "PAD", rows: 20 }]);
    expect(sent[3].aftercare.refundQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZDIVRET003",
      from: "PAD",
      to: "BGN",
      outwardUsed: true,
    });
    expect(sent[3].aftercare.refundQuotes[0]).not.toHaveProperty("boardAt");
    expect(sent[3].aftercare.refundQuotes[0]).not.toHaveProperty("alightAt");

    // 5. Ordinary ticket and unlinked diverted meta omit boardAt/alightAt and query sold boards only.
    darwinQueries.length = 0;
    expect((await send("My train was cancelled, refund ticket ZZORD000004")).status).toBe(200);
    expect(sent[4].aftercare.refundQuotes[0]).toMatchObject({
      ok: true,
      utn: "ZZORD000004",
      from: "PAD",
      to: "CDF",
      circumstance: "disruption",
      serviceId: "ORD_PAD_CDF_1100",
      adminFeePence: 0,
    });
    expect(sent[4].aftercare.refundQuotes[0]).not.toHaveProperty("boardAt");
    expect(sent[4].aftercare.refundQuotes[0]).not.toHaveProperty("alightAt");

    darwinQueries.length = 0;
    expect((await send("My train was cancelled, refund ticket ZZUNLINK005")).status).toBe(200);
    expect(darwinQueries).toEqual([{ crs: "PAD", to: "BGN", rows: 20 }]);
    expect(sent[5].aftercare.refundQuotes[0]).toMatchObject({ ok: true, utn: "ZZUNLINK005", from: "PAD", to: "BGN" });
    expect(sent[5].aftercare.refundQuotes[0]).not.toHaveProperty("boardAt");
    expect(sent[5].aftercare.refundQuotes[0]).not.toHaveProperty("alightAt");
  });

  // admits: boundary-io: simulates deploy/rollback skew where an older closed-struct chat Worker refuses diverted boardAt/alightAt on aftercare refundQuotes with HTTP 400.
  test("retries without aftercare when an older chat Worker rejects diverted refund quote boardAt with 400", async () => {
    const received: any[] = [];
    const divertedMeta = JSON.stringify({ trip: { couponType: "single", legs: [leg("EUS", "BGN")] } });
    const vault = new Proxy({} as AccountsBinding, {
      get: (_target, method) => async () => ({
        ok: true,
        value:
          String(method) === "tickets"
            ? [{ utn: "ZZDIVERT001", originCrs: "PAD", destCrs: "BGN", travelDate: "2027-01-12", farePence: 5_460, barcode233: SECRETS[1], meta: divertedMeta }]
            : VAULT[String(method)],
      }),
    });
    const tisStub = {
      ticketRecord: async () => ({
        ok: true,
        value: {
          utn: "ZZDIVERT001",
          status: "issued",
          originCrs: "PAD",
          destinationCrs: "BGN",
          totalPence: 5_460,
          isReturn: false,
          band: "offPeak",
          delayRepayScheme: "dr15",
          ticketCode: "SOS",
          travelClass: "standard",
          travelDate: "2027-01-12",
          departureTime: "10:03",
          party: { adults: 1, children: 0, railcard: null },
          paidBackPence: 0,
        },
      }),
      quoteRefund: async () => ({
        ok: true,
        value: { refundable: true, farePence: 5_460, alreadyPaidPence: 0, grossPence: 5_460, adminFeePence: 500, netPence: 4_960 },
      }),
    };
    const route = makeChatRoutes({
      env: { CHAT_LIMIT: { limit: async () => ({ success: true }) } },
      clients: {
        accounts: clients.accounts({ ACCOUNTS: vault }),
        tis: clients.tis({ TIS: tisStub as never }),
        chat: {
          fetch: async (request) => {
            const body = (await request.json()) as any;
            received.push(body);
            if (body.aftercare?.refundQuotes?.some((q: Record<string, unknown>) => "boardAt" in q || "alightAt" in q)) {
              return Response.json({ code: "invalid_request" }, { status: 400 });
            }
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        },
      },
    });
    const res = await route(
      new Request("https://gateway/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", authorization: `Bearer ${BEARER}` },
        body: JSON.stringify({
          sessionId: TURN.sessionId,
          messages: [{ role: "user", content: "Refund my ticket" }],
          route: { page: "tickets", utn: "ZZDIVERT001" },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(received).toHaveLength(2);
    expect(received[0].aftercare.refundQuotes[0]).toMatchObject({ ok: true, utn: "ZZDIVERT001", boardAt: "EUS" });
    expect(received[1]).not.toHaveProperty("aftercare");
    expect(received[1].passenger.tickets[0]).not.toHaveProperty("boardAt");
  });
});
