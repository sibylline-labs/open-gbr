/** Refunds and changes through the gateway, over the real ledger, journey service and Mandate verifier. */
import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { rootRequestDigest } from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import { orderPickupSecret, pence } from "@open-gbr/rail-core";
import type { DarwinBoardBinding, DepartureService } from "../../darwin-ingest/src/contract.ts";
import type { TicketRecord } from "../../tis/src/contract.ts";
import type { TisBinding } from "../../tis/src/index.ts";
import type { JourneyBinding } from "../src/index.ts";

const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
const { makeRealTisHarness } = await import("./support/tis.ts");
const { soldFare } = await import("../src/booking.ts");
const { createRailTwinSuite } = await import("../../../packages/rail-twins/src/index.ts");
const { makeTestSignerTisPortsLayer, OPEN_GBR_DEFAULT_ORG_ID } = await import("../../tis/src/index.ts");
const { buildDelayRepayScope, buildRailTicketScope, buildTicketChangeScope, buildTicketRefundScope, createGatewayFetch } = await import("../src/index.ts");

const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
/** A week before the tickets sold here are for. */
const TODAY = "2027-01-12T09:00:00Z";
const DAY = "2027-01-20";
const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
const at = (time: string) => void setSystemTime(new Date(time));
const seconds = () => Math.floor(Date.now() / 1000);

beforeAll(() => at(TODAY));
beforeEach(() => at(TODAY));
afterAll(() => void setSystemTime());

let requests = 0;
const sign = (scope: string, lifetime = 600) =>
  auth.signRootProof({
    request_id: `req_aftercare_${++requests}`,
    iat: seconds() - 10,
    exp: seconds() + lifetime,
    max_depth: 0,
    max_uses: 1,
    scopes: [scope],
    principal: { _tag: "member", member_id: "passenger" },
  });

const train = (over: Partial<DepartureService>): DepartureService => ({
  serviceId: "late",
  operator: "GWR",
  operatorCode: "GW",
  origin: "London Paddington",
  destination: "Cardiff Central",
  alightingCrs: "CDF",
  platform: null,
  scheduledDeparture: "10:16",
  expectedDeparture: null,
  cancelled: false,
  delay: null,
  reason: null,
  ...over,
});

/**
 * The stack behind the gateway, with what the live board says and a record of every call that could move money.
 * `onRecord` changes what the ledger says about a ticket.
 */
function open(services: readonly DepartureService[] = [], onRecord: Partial<TicketRecord> = {}) {
  const { tis: real, ledger } = makeRealTisHarness();
  const money: string[] = [];
  const issueSeats: unknown[] = [];
  const seats: unknown[] = [];
  let toLose = 0;
  const through = async <T>(door: string, call: () => Promise<T>): Promise<T> => {
    money.push(door);
    const reply = await call();
    if (toLose-- > 0) throw new Error("Network connection lost.");
    return reply;
  };
  const tis: TisBinding = {
    ...real,
    issue: (...args) => {
      issueSeats.push(args[1].quote.seatReservation?.seats);
      return real.issue(...args);
    },
    ticketRecord: async (...args) => {
      const reply = await real.ticketRecord(...args);
      return reply.ok ? { ...reply, value: { ...reply.value, ...onRecord } } : reply;
    },
    change: (...args) => {
      seats.push(args[1].quote.seatReservation?.seats);
      return through("change", () => real.change(...args));
    },
    refund: (...args) => through("refund", () => real.refund(...args)),
  };
  const DARWIN: DarwinBoardBinding = {
    board: async ({ crs }) => ({
      ok: true,
      value: { source: "live", attribution: "", generatedAt: new Date().toISOString(), crs, stationName: crs, services: [...services] },
    }),
  };
  const env = {
    SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min",
    TIS_ATTESTATION_KEY: "test-tis-attestation-key",
    DARWIN,
    JOURNEY: Reflect.construct(JourneyEntrypoint, [{}, {}]) as JourneyBinding,
    TIS: tis,
    ORDER_LIMIT: { limit: async () => ({ success: true }) },
  };
  const post = async (path: string, body: unknown, over: Partial<Record<keyof typeof env, string | undefined>> = {}) => {
    const reply = await createGatewayFetch({ now: seconds(), expectedRpId: RP_ID, expectedOrigin: ORIGIN })(
      new Request(`https://gateway.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { ...env, ...over } as never,
    );
    return { status: reply.status, body: (await reply.json()) as any };
  };
  const buy = async (over: Record<string, unknown> = {}): Promise<{ readonly barcode233: string; readonly utn: string }> => {
    const ask = { from: "PAD", to: "CDF", date: DAY, departAfter: "10:16", ticketCode: "SSS", farePence: 6_020, ...over };
    const mandate = await sign(buildRailTicketScope({ crsRoute: `${ask.from}-${ask.to}`, maxPence: pence(ask.farePence) }));
    const { status, body } = await post("/v1/tickets/issue", { ...ask, mandate });
    expect(status).toBe(200);
    return body.data.eticket;
  };
  /** From here the railway does not answer, as it may not for a change. */
  const loseRailway = () => {
    const twins = createRailTwinSuite({});
    twins.rars2.setFault({ transientUnavailable: true });
    Reflect.set(ledger, "defaultPortsLayer", makeTestSignerTisPortsLayer(twins));
  };
  return {
    post,
    buy,
    money,
    issueSeats,
    seats,
    verify: (barcode233: string) => real.verifyEticket(barcode233),
    record: (barcode233: string) => real.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, barcode233),
    loseNext: () => void (toLose = 1),
    loseRailway,
  };
}

/** The seeded fares to Cardiff have no Advance. */
const ADVANCE = { to: "PNZ", departAfter: "10:06", ticketCode: "ADV", farePence: 8_315 } as const;
const REFUND = "/v1/tickets/refund";
const CHANGE = "/v1/tickets/change";
const refundMandate = (utn: string, maxPence: number) => sign(buildTicketRefundScope({ utn, maxPence: pence(maxPence) }));
const changeMandate = (utn: string, maxPence: number, crsRoute = "PAD-CDF") =>
  sign(buildTicketChangeScope({ utn, crsRoute, maxPence: pence(maxPence) }));
const told = ({ status, body }: { status: number; body: any }) => [status, body.code ?? body.data?.ok ?? "quote"];

describe("refunds", () => {
  // admits: integration: quote, Mandate, signature and ledger have to agree on one amount, and only a replay across both Workers shows one payout.
  test("quotes, pays once, and answers a lost reply with the same receipt", async () => {
    const { post, buy, money, loseNext } = open();
    const { barcode233, utn } = await buy();
    const quote = await post(`${REFUND}/quote`, { barcode233 });
    expect(quote.body.data).toMatchObject({
      circumstance: "passenger_choice",
      farePence: 6_020,
      alreadyPaidPence: 0,
      usedOutwardPence: 0,
      adminFeePence: 500,
      netPence: 5_520,
      maxPence: 5_520,
    });
    expect(money).toEqual([]);

    const mandate = await refundMandate(utn, 5_520);
    loseNext();
    expect((await post(REFUND, { barcode233, mandate })).status).toBe(503);
    const receipt = { utn, status: "refunded", netRefundPence: 5_520, adminFeePence: 500, duplicate: true };
    expect((await post(REFUND, { barcode233, mandate })).body.data).toMatchObject(receipt);
    expect(told(await post(REFUND, { barcode233, mandate: await refundMandate(utn, 5_520) }))).toEqual([409, "ticket_void"]);
    expect(told(await post(`${REFUND}/quote`, { barcode233 }))).toEqual([409, "ticket_void"]);
    // Workers that disagree on the key are a fault to report. They say nothing about the ticket.
    const otherKey = { TIS_ATTESTATION_KEY: "another-attestation-key" };
    expect(told(await post(REFUND, { barcode233, mandate }, otherKey))).toEqual([403, "forbidden"]);
  });

  // admits: integration: each row gets past every layer but one, and the money door must not hear of any of them.
  test("refuses every way around the rules before the money door", async () => {
    const { post, buy, money } = open([train({ serviceId: "other", scheduledDeparture: "09:18", cancelled: true })]);
    const { barcode233, utn } = await buy();
    const other = await buy({ departAfter: "09:18", ticketCode: "SDS", farePence: 14_950 });
    const advance = await buy(ADVANCE);
    const ask = { barcode233 };
    const expired = await sign(buildTicketRefundScope({ utn, maxPence: pence(5_520) }), -5);
    const rows: ReadonlyArray<readonly [string, string, unknown, number, string]> = [
      ["no Mandate", REFUND, ask, 403, "forbidden"],
      ["an expired Mandate", REFUND, { ...ask, mandate: expired }, 403, "forbidden"],
      ["a penny under", REFUND, { ...ask, mandate: await refundMandate(utn, 5_519) }, 403, "forbidden"],
      ["another ticket's Mandate", REFUND, { ...ask, mandate: await refundMandate(other.utn, 5_520) }, 403, "forbidden"],
      ["a Delay Repay Mandate", REFUND, { ...ask, mandate: await sign(buildDelayRepayScope({ utn, maxPence: pence(6_020) })) }, 403, "forbidden"],
      ["a Mandate to change", REFUND, { ...ask, mandate: await changeMandate(utn, 6_020) }, 403, "forbidden"],
      ["a circumstance of their own", REFUND, { ...ask, circumstance: "disruption", mandate: await refundMandate(utn, 6_020) }, 400, "invalid_request"],
      ["a used fare of their own", `${REFUND}/quote`, { ...ask, usedOutwardFarePence: 1 }, 400, "invalid_request"],
      ["a forged barcode", `${REFUND}/quote`, { barcode233: `${barcode233.slice(0, -4)}AAAA` }, 400, "bad_request"],
      ["an Advance ticket", `${REFUND}/quote`, { barcode233: advance.barcode233 }, 409, "advance_not_refundable"],
      ["the unused half of a single", `${REFUND}/quote`, { ...ask, outwardUsed: true }, 409, "not_a_return"],
      ["a cancellation on another day", `${REFUND}/quote`, { ...ask, serviceId: "other" }, 409, "conflict"],
    ];
    for (const [label, path, body, status, code] of rows) {
      expect([label, ...told(await post(path, body))]).toEqual([label, status, code]);
    }
    const mandate = await refundMandate(utn, 5_520);
    expect((await post(REFUND, { ...ask, mandate }, { TIS_ATTESTATION_KEY: undefined })).status).toBe(503);
    expect(money).toEqual([]);
  });

  // admits: integration: who is at fault comes from the board, the booked train from the ledger, and the waiver from the rules.
  test("waives the fee and the Advance rule only for the ticket's own disrupted train", async () => {
    const { post, buy } = open([
      train({ serviceId: "mine", scheduledDeparture: ADVANCE.departAfter, cancelled: true }),
      train({ serviceId: "next", scheduledDeparture: "09:18", cancelled: true }),
      train({ serviceId: "slow", scheduledDeparture: "14:18", delay: { minutes: 14, basis: "arrival" } }),
      train({ serviceId: "late", scheduledDeparture: "15:18", delay: { minutes: 15, basis: "arrival" } }),
    ]);
    const advance = await buy(ADVANCE);
    const flexible = await buy();
    at(`${DAY}T09:00:00Z`);
    const ask = (ticket: { barcode233: string }, serviceId?: string) =>
      post(`${REFUND}/quote`, { barcode233: ticket.barcode233, ...(serviceId === undefined ? {} : { serviceId }) });
    expect(told(await ask(advance, "next"))).toEqual([409, "other_train"]);
    expect((await ask(advance, "mine")).body.data).toMatchObject({ circumstance: "disruption", adminFeePence: 0, netPence: ADVANCE.farePence });
    expect(told(await ask(flexible, "slow"))).toEqual([409, "train_not_disrupted"]);
    expect((await ask(flexible, "late")).body.data).toMatchObject({ circumstance: "disruption", netPence: 6_020 });
    expect(told(await ask(flexible))).toEqual([409, "ticket_already_valid"]);

    const unrecorded = open([train({ serviceId: "mine", cancelled: true })], { band: null, departureTime: null });
    const { barcode233 } = await unrecorded.buy();
    at(`${DAY}T09:00:00Z`);
    expect(told(await unrecorded.post(`${REFUND}/quote`, { barcode233, serviceId: "mine" }))).toEqual([409, "sale_record_incomplete"]);
  });

  // admits: boundary-io: the board's clock is UTC and a ticket's day is London's, so they name different days for an hour each summer night.
  test("takes the board's day from London's clock", async () => {
    const { post, buy } = open([train({ serviceId: "mine", cancelled: true })]);
    at("2027-07-12T09:00:00Z");
    const [yesterday, today] = [await buy({ date: "2027-07-15", farePence: 6_220 }), await buy({ date: "2027-07-16", farePence: 6_220 })];
    at("2027-07-15T23:30:00Z");
    const ask = ({ barcode233 }: { barcode233: string }) => post(`${REFUND}/quote`, { barcode233, serviceId: "mine" });
    expect(told(await ask(yesterday))).toEqual([409, "conflict"]);
    expect((await ask(today)).body.data).toMatchObject({ circumstance: "disruption", adminFeePence: 0 });
  });

  // admits: integration: a low figure for the used half over-refunds, and it is worked out from three Workers' answers.
  test("takes the used outward fare off a part-used return", async () => {
    const { post, buy } = open();
    const returns = { ticketCode: "SOR", farePence: 29_900, couponType: "return" };
    const ticket = await buy(returns);
    at("2027-01-22T09:00:00Z");
    const quote = (await post(`${REFUND}/quote`, { barcode233: ticket.barcode233, outwardUsed: true })).body.data;
    expect(quote).toMatchObject({ farePence: 29_900, usedOutwardPence: 14_950, grossPence: 14_950, netPence: 14_450 });
    const mandate = await refundMandate(ticket.utn, quote.maxPence);
    expect((await post(REFUND, { barcode233: ticket.barcode233, outwardUsed: true, mandate })).body.data).toMatchObject({
      status: "partially_refunded",
      netRefundPence: 14_450,
    });

    // This train sells two off-peak singles. The cheaper one is a Super Off-Peak, which an Off-Peak Return is not.
    at(TODAY);
    const offPeak = await buy({ ticketCode: "SVR", farePence: 13_710, couponType: "return" });
    at("2027-01-22T09:00:00Z");
    expect((await post(`${REFUND}/quote`, { barcode233: offPeak.barcode233, outwardUsed: true })).body.data).toMatchObject({
      usedOutwardPence: 8_150,
      netPence: 5_060,
    });
  });

  // admits: integration: crosses JourneyEntrypoint, booking.ts, TisLedger, and aftercare.ts priceUsedOutward to prove omitting ticketCode on a return purchase persists its resolved code instead of failing outwardUsed refund quote with 409 used_fare_unknown.
  test("records resolved ticketCode on a return issued without ticketCode so outwardUsed refund quote succeeds", async () => {
    const { post, record } = open();
    const mandate = await sign(buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(13_710) }));
    const issued = await post("/v1/tickets/issue", {
      from: "PAD",
      to: "CDF",
      date: DAY,
      departAfter: "10:16",
      couponType: "return",
      farePence: 13_710,
      mandate,
    });
    expect(issued.status).toBe(200);
    const barcode233: string = issued.body.data.eticket.barcode233;
    const stored = await record(barcode233);
    expect(stored.ok && stored.value).toMatchObject({ ticketCode: "SVR", travelClass: "standard" });

    at("2027-01-22T09:00:00Z");
    const quote = await post(`${REFUND}/quote`, { barcode233, outwardUsed: true });
    expect(quote.status).toBe(200);
    expect(quote.body.data).toMatchObject({ usedOutwardPence: 8_150, netPence: 5_060 });
  });
});

describe("changes", () => {
  const to = { date: "2027-01-21", departs: "10:16", ticketCode: "SDS" };

  // admits: integration: a lost reply here would cost the passenger both tickets, so the same Mandate must bring back the new one.
  test("quotes, swaps the ticket once, and answers a lost reply with the same new ticket", async () => {
    const { post, buy, money, loseNext } = open();
    const { barcode233, utn } = await buy();
    const quote = (await post(`${CHANGE}/quote`, { barcode233, ...to })).body.data;
    expect(quote).toMatchObject({
      crsRoute: "PAD-CDF",
      band: "anytime",
      oldFarePence: 6_020,
      newFarePence: 14_950,
      fareDifferencePence: 8_930,
      adminFeePence: 500,
      totalDuePence: 9_430,
      maxPence: 9_430,
    });
    expect(money).toEqual([]);

    const mandate = await changeMandate(utn, 9_430);
    loseNext();
    expect((await post(CHANGE, { barcode233, ...to, mandate })).status).toBe(503);
    const again = (await post(CHANGE, { barcode233, ...to, mandate })).body.data;
    expect(again).toMatchObject({ oldUtn: utn, totalDuePence: 9_430, duplicate: true, ticket: { date: to.date, departs: "10:16", farePence: 14_950 } });
    expect(again.ticket.utn).not.toBe(utn);
    // The new ticket carries its own band, so it can be refunded in turn. The old one is over.
    expect((await post(`${REFUND}/quote`, { barcode233: again.ticket.barcode233 })).body.data).toMatchObject({ netPence: 14_450 });
    expect(told(await post(`${CHANGE}/quote`, { barcode233, ...to }))).toEqual([409, "ticket_void"]);
    // The same Mandate cannot be turned to another train.
    expect(told(await post(CHANGE, { barcode233, ...to, departs: "09:18", mandate }))).toEqual([409, "ticket_void"]);
  });

  // admits: integration: the ledger may finish a change after the passenger has stopped listening, and the old ticket is then void.
  test("gives the new ticket to whoever signed the change, without the change being sent again", async () => {
    const { post, buy } = open();
    const { barcode233, utn } = await buy();
    const mandate = await changeMandate(utn, 9_430);
    const reconcileKey = `change:${await rootRequestDigest(mandate.root.request)}`;
    const sent = (await post(CHANGE, { barcode233, ...to, mandate })).body.data;
    expect(sent.exchangeReconcileKey).toBe(reconcileKey);
    const collected = await post("/v1/orders/pickup", { reconcileKey, pickupSecret: await orderPickupSecret(mandate, reconcileKey) });
    expect(collected.body.data?.ticket).toMatchObject({ utn: sent.ticket.utn, barcode233: sent.ticket.barcode233 });
  });

  // admits: integration: each row gets past every layer but one, and the money door must not hear of any of them.
  test("refuses a wrong route, cap, train or fare before the money door", async () => {
    const { post, buy, money } = open();
    const { barcode233, utn } = await buy();
    const ask = { barcode233, ...to };
    const rows: ReadonlyArray<readonly [string, string, unknown, number, string]> = [
      ["no Mandate", CHANGE, ask, 403, "forbidden"],
      ["another route", CHANGE, { ...ask, mandate: await changeMandate(utn, 9_430, "PAD-EDB") }, 403, "forbidden"],
      ["a penny under", CHANGE, { ...ask, mandate: await changeMandate(utn, 9_429) }, 403, "forbidden"],
      ["another ticket", CHANGE, { ...ask, mandate: await changeMandate("ZZ000000000", 9_430) }, 403, "forbidden"],
      ["a Mandate to refund", CHANGE, { ...ask, mandate: await refundMandate(utn, 9_430) }, 403, "forbidden"],
      ["a party of their own", `${CHANGE}/quote`, { ...ask, adults: 1 }, 400, "invalid_request"],
      ["a Railcard of their own", `${CHANGE}/quote`, { ...ask, railcard: "DIS" }, 400, "invalid_request"],
      ["a price of their own", CHANGE, { ...ask, newFarePence: 1, mandate: await changeMandate(utn, 9_430) }, 400, "invalid_request"],
      ["a time no train leaves", `${CHANGE}/quote`, { ...ask, departs: "10:17" }, 404, "no_such_fare"],
      ["a fare that train does not sell", `${CHANGE}/quote`, { ...ask, departs: "08:18", ticketCode: "SSS" }, 404, "no_such_fare"],
      ["a day gone by", `${CHANGE}/quote`, { ...ask, date: "2027-01-11" }, 409, "new_train_departed"],
    ];
    for (const [label, path, body, status, code] of rows) {
      expect([label, ...told(await post(path, body))]).toEqual([label, status, code]);
    }
    expect(money).toEqual([]);
  });

  // admits: integration: the sale, the ledger and the new fare have to agree on who is travelling, and then on the next change too.
  test("prices a change for the party and Railcard the ticket was sold to", async () => {
    const { post, buy, issueSeats, seats, verify } = open();
    const two = await buy({ adults: 2, farePence: 12_040 });
    expect(issueSeats).toEqual([2]);
    const twoDecoded = await verify(two.barcode233);
    expect(twoDecoded.ok && twoDecoded.value.payload).toMatchObject({
      hasDiscountCardNumber: false,
      discountStatusCode: 0,
      purchaseDetails: { discounted: false },
    });
    const quote = (await post(`${CHANGE}/quote`, { barcode233: two.barcode233, ...to })).body.data;
    expect(quote).toMatchObject({ newFarePence: 29_900, totalDuePence: 18_360 });
    const mandate = await changeMandate(two.utn, quote.maxPence);
    const { ticket } = (await post(CHANGE, { barcode233: two.barcode233, ...to, mandate })).body.data;
    expect(seats).toEqual([2]);
    expect((await post(`${CHANGE}/quote`, { barcode233: ticket.barcode233, ...to })).body.data).toMatchObject({ newFarePence: 29_900 });

    const family = await buy({ adults: 2, children: 1, farePence: 15_050 });
    expect(issueSeats).toEqual([2, 3]);
    expect(family.utn).toBeTruthy();

    const withCard = await buy({ railcard: "DIS", farePence: 4_005 });
    const cardDecoded = await verify(withCard.barcode233);
    expect(cardDecoded.ok && cardDecoded.value.payload).toMatchObject({
      hasDiscountCardNumber: true,
      discountStatusCode: 40,
      purchaseDetails: { discounted: true },
    });
    const discounted = (await post(`${CHANGE}/quote`, { barcode233: withCard.barcode233, ...to })).body.data;
    expect(discounted.newFarePence).toBeLessThan(14_950);

    const unrecorded = open([], { party: null });
    const { barcode233 } = await unrecorded.buy();
    expect(told(await unrecorded.post(`${CHANGE}/quote`, { barcode233, ...to }))).toEqual([409, "sale_record_incomplete"]);
  });

  // admits: integration: a free change still needs a signature, for nothing, and both Workers have to take zero as a real cap.
  test("moves a passenger off a cancelled train at the same fare for nothing", async () => {
    const { post, buy } = open([train({ serviceId: "mine", cancelled: true })]);
    const { barcode233, utn } = await buy({ ticketCode: "SDS", farePence: 14_950 });
    at(`${DAY}T09:00:00Z`);
    const ask = { barcode233, ...to, serviceId: "mine" };
    expect((await post(`${CHANGE}/quote`, ask)).body.data).toMatchObject({ adminFeePence: 0, totalDuePence: 0, maxPence: 0 });
    expect(told(await post(CHANGE, ask))).toEqual([403, "forbidden"]);
    expect((await post(CHANGE, { ...ask, mandate: await changeMandate(utn, 0) })).body.data).toMatchObject({ ok: true, totalDuePence: 0 });
  });

  // admits: integration: the ledger knows the day alone, so whether the train has gone rests on its booked time, the clock and the board.
  test("closes when the booked train leaves, and not while the live board still has it", async () => {
    const [gone, waiting] = [open(), open([train({ delay: { minutes: 5, basis: "departure" } })])];
    const tickets = [await gone.buy(), await waiting.buy()];
    const ask = (stack: typeof gone, ticket: { barcode233: string } | undefined) =>
      stack.post(`${CHANGE}/quote`, { barcode233: ticket?.barcode233, ...to });
    at(`${DAY}T10:15:00Z`);
    expect((await ask(gone, tickets[0])).status).toBe(200);
    at(`${DAY}T10:20:00Z`);
    expect(told(await ask(gone, tickets[0]))).toEqual([409, "already_departed"]);
    expect((await ask(waiting, tickets[1])).status).toBe(200);
  });
});

// admits: boundary-io: an agent reads JSON-RPC, where a refused Mandate is a 403 with -32003 and a stray key never reaches a tool.
test("the MCP tools quote, refuse and refund as the routes do", async () => {
  const { post, buy, money } = open();
  const { barcode233, utn } = await buy();
  const call = (name: string, args: unknown) =>
    post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect((await call("rail_quote_refund", { barcode233 })).body.result.structuredContent).toMatchObject({ netPence: 5_520 });
  const change = { barcode233, date: "2027-01-21", departs: "10:16", ticketCode: "SSS" };
  expect((await call("rail_quote_change", change)).body.result.structuredContent).toMatchObject({ totalDuePence: 500 });
  for (const [name, args] of [["rail_refund_ticket", { barcode233 }], ["rail_change_ticket", change]] as const) {
    expect(await call(name, args)).toMatchObject({ status: 403, body: { error: { code: -32003 } } });
    expect((await call(name, { ...args, circumstance: "disruption" })).body.error.code).toBe(-32602);
  }
  expect(money).toEqual([]);
  const paid = await call("rail_refund_ticket", { barcode233, mandate: await refundMandate(utn, 5_520) });
  expect(paid.body.result.structuredContent).toMatchObject({ status: "refunded", netRefundPence: 5_520 });
});

// admits: integration: the agent cannot work out the key or the secret, so the failed tool call is the only place it can get them.
test("a change with no clear answer over MCP says what to ask about and collect it with", async () => {
  const { post, buy, loseRailway } = open();
  const { utn, barcode233 } = await buy();
  const call = async (name: string, args: unknown) =>
    (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).body.result;
  const mandate = await changeMandate(utn, 500);
  loseRailway();
  const held = await call("rail_change_ticket", { barcode233, date: "2027-01-21", departs: "10:16", ticketCode: "SSS", mandate });
  expect(held).toMatchObject({ isError: true, structuredContent: { error: { code: "order_reconciling", status: 409 } } });
  const { reconcileKey, pickupSecret } = held.structuredContent.error;
  expect(reconcileKey).toBe(`change:${await rootRequestDigest(mandate.root.request)}`);
  expect(pickupSecret).toBe(await orderPickupSecret(mandate, reconcileKey));
  expect((await call("rail_check_order_status", { reconcileKey, pickupSecret })).structuredContent).toMatchObject({ status: "reconciling" });
});

const option = (ticketCode: string, band: "advance" | "offPeak" | "anytime", partyTotalPence: number, kind = "single", validForDeparture = true) =>
  ({ ticketCode, band, partyTotalPence, kind, travelClass: "standard", validForDeparture }) as never;
const classedOption = (
  ticketCode: string,
  band: "advance" | "offPeak" | "anytime",
  partyTotalPence: number,
  travelClass: "standard" | "first",
  description: string,
) => ({ ticketCode, band, partyTotalPence, kind: "single", travelClass, validForDeparture: true, description, routeDescription: "Any Permitted" }) as never;
const bandOf = (...sale: Parameters<typeof soldFare>) => soldFare(...sale)?.band;
const leg = (code: string, description: string) => ({ ticket: { code, description } }) as never;

// admits: algorithmic: the caller names the code and the price, so a fare that fits only one of them must not pick up flexible rules.
test("a sale takes its band from a fare that matches the code and the price", () => {
  const sold = {
    ticketOptions: [option("SDS", "anytime", 9_000), option("FAP", "advance", 3_000), option("SVR", "offPeak", 9_000, "return")],
    splitTicket: { splitPence: 5_000, legs: [leg("SDS", "ANYTIME DAY S"), leg("XYZ", "ADVANCE SINGLE")] },
  } as never;
  const single = { kind: "single", people: 1 } as const;
  expect(bandOf(sold, { ...single, farePence: 9_000, ticketCode: "SDS" })).toBe("anytime");
  expect(bandOf(sold, { ...single, farePence: 3_000, ticketCode: "SDS" })).toBeUndefined();
  expect(bandOf(sold, { ...single, farePence: 3_000 })).toBe("advance");
  expect(bandOf(sold, { ...single, kind: "return", farePence: 9_000 })).toBe("offPeak");
  // One Advance part makes the whole split Advance, whatever its first code is.
  expect(bandOf(sold, { ...single, farePence: 5_000, ticketCode: "SDS" })).toBe("advance");
  const flexible = { ticketOptions: [], splitTicket: { splitPence: 5_000, legs: [leg("SDS", "ANYTIME DAY S")] } } as never;
  const split = { ...single, farePence: 5_000, ticketCode: "SDS", travelClass: "standard" } as const;
  expect(bandOf(flexible, split)).toBe("anytime");
  // A split is standard singles under its own codes. Its price under anything else is no fare.
  expect(bandOf(flexible, { ...split, ticketCode: "ADV" })).toBeUndefined();
  expect(bandOf(flexible, { ...split, travelClass: "first" })).toBeUndefined();
  expect(bandOf(flexible, { ...split, kind: "return" })).toBeUndefined();
  // One adult's split price does not pay for two, and a party's price is not one adult's.
  expect(bandOf(flexible, { ...split, people: 2 })).toBeUndefined();
  const party = { ...(flexible as object), groupPricing: { totalPence: 10_000 } } as never;
  expect(bandOf(party, { ...split, people: 2, farePence: 10_000 })).toBe("anytime");
  expect(bandOf(party, { ...split, people: 2 })).toBeUndefined();
  const barred = { ...(flexible as object), ticketOptions: [option("SSS", "offPeak", 3_000, "single", false)] } as never;
  expect(bandOf(barred, { ...single, farePence: 3_000 })).toBeUndefined();
});

// admits: algorithmic: pins equal-price class tie-breaking (preferring standard over first when travelClass is omitted, including alongside a standard split) and same-class strictest-band option selection in soldFare, which no type or lint rule can express.
test("soldFare prefers standard on equal-price class ties and keeps option metadata aligned with band", () => {
  const classTie = {
    ticketOptions: [
      classedOption("FOS", "anytime", 10_000, "first", "First Anytime S"),
      classedOption("SDS", "anytime", 10_000, "standard", "Anytime Day S"),
    ],
    splitTicket: { splitPence: null, legs: [] },
  } as never;
  expect(soldFare(classTie, { kind: "single", people: 1, farePence: 10_000 })).toMatchObject({
    ticketCode: "SDS",
    travelClass: "standard",
    band: "anytime",
    description: "Anytime Day S",
  });
  expect(soldFare(classTie, { kind: "single", people: 1, farePence: 10_000, travelClass: "first" })).toMatchObject({
    ticketCode: "FOS",
    travelClass: "first",
    band: "anytime",
    description: "First Anytime S",
  });

  const splitVsFirst = {
    ticketOptions: [classedOption("FOS", "anytime", 5_000, "first", "First Anytime S")],
    splitTicket: { splitPence: 5_000, legs: [leg("SDS", "ANYTIME DAY S")] },
  } as never;
  expect(soldFare(splitVsFirst, { kind: "single", people: 1, farePence: 5_000 })).toMatchObject({
    ticketCode: "SDS",
    travelClass: "standard",
    band: "anytime",
    description: "ANYTIME DAY S",
    isSplit: true,
  });

  const bandTie = {
    ticketOptions: [
      classedOption("SVR", "offPeak", 8_000, "standard", "Off-Peak Single"),
      classedOption("ADV", "advance", 8_000, "standard", "Advance Single"),
    ],
    splitTicket: { splitPence: null, legs: [] },
  } as never;
  expect(soldFare(bandTie, { kind: "single", people: 1, farePence: 8_000 })).toMatchObject({
    ticketCode: "ADV",
    travelClass: "standard",
    band: "advance",
    description: "Advance Single",
  });
});

// admits: integration: verifies stored child party and dual return barcodes survive TicketExchange end to end across JourneyEntrypoint and TisLedger.
test("changes a child ticket at child fare and preserves returnBarcode233 when changing an open return", async () => {
  const { post, buy, verify } = open();
  const child = await buy({ adults: 0, children: 1, farePence: 3_010 });
  const childDec = await verify(child.barcode233);
  expect(childDec.ok && childDec.value.payload.passengerType).toBe("child");
  const childQuote = (await post(`${CHANGE}/quote`, { barcode233: child.barcode233, date: "2027-01-21", departs: "10:16", ticketCode: "SDS" })).body.data;
  expect(childQuote).toMatchObject({ oldFarePence: 3_010, newFarePence: 7_475, fareDifferencePence: 4_465, adminFeePence: 500, totalDuePence: 4_965 });
  const childChanged = (await post(CHANGE, {
    barcode233: child.barcode233,
    date: "2027-01-21",
    departs: "10:16",
    ticketCode: "SDS",
    mandate: await changeMandate(child.utn, childQuote.maxPence),
  })).body.data;
  const newChildDec = await verify(childChanged.ticket.barcode233);
  expect(newChildDec.ok && newChildDec.value.payload.passengerType).toBe("child");

  const openRet = await buy({ ticketCode: "SVR", farePence: 13_710, couponType: "return" });
  const retQuote = (await post(`${CHANGE}/quote`, { barcode233: openRet.barcode233, date: "2027-01-21", departs: "10:16", ticketCode: "SOR" })).body.data;
  const retChanged = (await post(CHANGE, {
    barcode233: openRet.barcode233,
    date: "2027-01-21",
    departs: "10:16",
    ticketCode: "SOR",
    mandate: await changeMandate(openRet.utn, retQuote.maxPence),
  })).body.data;
  expect(retChanged.ticket.returnBarcode233).toMatch(/^[A-Z0-9]{233}$/);
  const retChangedDec = await verify(retChanged.ticket.returnBarcode233);
  expect(retChangedDec.ok && retChangedDec.value.payload.couponType).toBe("return");
  expect(retChangedDec.ok && retChangedDec.value.utn).toBe(retChanged.ticket.utn);
});

function openDiverted(
  boards: Readonly<Record<string, readonly DepartureService[]>>,
  onRecord: Partial<TicketRecord> = {},
) {
  const { tis: real } = makeRealTisHarness();
  let darwinCalls = 0;
  let ticketRecordCalls = 0;
  let quoteCalls = 0;
  let moneyCalls = 0;
  const tis: TisBinding = {
    ...real,
    ticketRecord: async (...args) => {
      ticketRecordCalls += 1;
      const reply = await real.ticketRecord(...args);
      return reply.ok ? { ...reply, value: { ...reply.value, ...onRecord } } : reply;
    },
    quoteRefund: (...args) => {
      quoteCalls += 1;
      return real.quoteRefund(...args);
    },
    quoteChange: (...args) => {
      quoteCalls += 1;
      return real.quoteChange(...args);
    },
    refund: (...args) => {
      moneyCalls += 1;
      return real.refund(...args);
    },
    change: (...args) => {
      moneyCalls += 1;
      return real.change(...args);
    },
  };
  const DARWIN: DarwinBoardBinding = {
    board: async ({ crs, to }) => {
      darwinCalls += 1;
      const services = boards[`${crs}->${to ?? ""}`] ?? [];
      return {
        ok: true,
        value: { source: "live", attribution: "", generatedAt: new Date().toISOString(), crs, stationName: crs, services: [...services] },
      };
    },
  };
  const env = {
    SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min",
    TIS_ATTESTATION_KEY: "test-tis-attestation-key",
    DARWIN,
    JOURNEY: Reflect.construct(JourneyEntrypoint, [{}, {}]) as JourneyBinding,
    TIS: tis,
    ORDER_LIMIT: { limit: async () => ({ success: true }) },
  };
  const post = async (path: string, body: unknown) => {
    const reply = await createGatewayFetch({ now: seconds(), expectedRpId: RP_ID, expectedOrigin: ORIGIN })(
      new Request(`https://gateway.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      env as never,
    );
    return { status: reply.status, body: (await reply.json()) as any };
  };
  const buyPadBgn = async (over: { readonly band?: string; readonly couponType?: "return" | "single" } = {}) => {
    const ask = { from: "PAD", to: "BGN", date: DAY, departAfter: "07:54" };
    // Search first to get a valid sold fare for PAD -> BGN.
    const searchRes = await createGatewayFetch({ now: seconds(), expectedRpId: RP_ID, expectedOrigin: ORIGIN })(
      new Request(`https://gateway.test/v1/journeys/search?from=${ask.from}&to=${ask.to}&date=${ask.date}&departAfter=${ask.departAfter}&adults=1&children=0`),
      env as never,
    );
    const searchJson = (await searchRes.json()) as any;
    const journey = searchJson.journeys[0];
    const kind = over.couponType === "return" ? "return" : "single";
    const picked =
      (over.band
        ? journey.ticketOptions.find((o: any) => o.kind === kind && o.band === over.band && o.travelClass === "standard" && o.validForDeparture)
        : undefined) ??
      journey.ticketOptions.find((o: any) => o.kind === kind && o.travelClass === "standard" && o.validForDeparture);
    const mandate = await sign(buildRailTicketScope({ crsRoute: `${ask.from}-${ask.to}`, maxPence: pence(picked.partyTotalPence) }));
    const issued = await post("/v1/tickets/issue", {
      from: ask.from,
      to: ask.to,
      date: ask.date,
      departAfter: journey.departure.time,
      ticketCode: picked.ticketCode,
      farePence: picked.partyTotalPence,
      ...(over.couponType === undefined ? {} : { couponType: over.couponType }),
      mandate,
    });
    expect(issued.status).toBe(200);
    return {
      barcode233: issued.body.data.eticket.barcode233 as string,
      utn: issued.body.data.eticket.utn as string,
      farePence: issued.body.data.eticket.totalPence as number,
      nextTrain: searchJson.journeys[1] ?? journey,
      option: picked,
    };
  };
  const counts = () => ({ darwinCalls, ticketRecordCalls, quoteCalls, moneyCalls });
  const resetCounts = () => {
    darwinCalls = 0;
    ticketRecordCalls = 0;
    quoteCalls = 0;
    moneyCalls = 0;
  };
  return { post, buyPadBgn, counts, resetCounts };
}

describe("diverted-terminal refunds and changes", () => {

  // admits: integration: crosses JourneyEntrypoint, booking.ts, real TisLedger, Darwin board, and Mandate verifier to verify diverted Advance departure matching, fee waivers, hasDeparted board lookup, part-used return alightAt, and zero Darwin/TIS quote/money calls on unlinked stations.
  test("waives refund and change fees for diverted linked terminals, matches planned-diversion Advance departures, and refuses unlinked stations before Darwin or TIS", async () => {
    const eusDelayed = train({
      serviceId: "DIVERTED_EUS_BGN_1036",
      origin: "London Euston",
      destination: "Bridgend",
      alightingCrs: "BGN",
      scheduledDeparture: "10:36",
      delay: { minutes: 35, basis: "arrival" },
    });
    const eusOther = train({
      serviceId: "DIVERTED_EUS_BGN_1236",
      origin: "London Euston",
      destination: "Bridgend",
      alightingCrs: "BGN",
      scheduledDeparture: "12:36",
      cancelled: true,
    });
    const bgnToEus = train({
      serviceId: "DIVERTED_BGN_EUS_1640",
      origin: "Bridgend",
      destination: "London Euston",
      alightingCrs: "EUS",
      scheduledDeparture: "16:40",
      cancelled: true,
    });

    // 1. Planned-diversion Advance ticket (record.departureTime "10:03" = 10:36 - 18m Tube - 15m EUS MCT).
    const advStack = openDiverted(
      { "EUS->BGN": [eusDelayed, eusOther] },
      { band: "advance", departureTime: "10:03" },
    );
    const adv = await advStack.buyPadBgn();
    at(`${DAY}T09:00:00Z`);

    // Without boardAt, PAD->BGN board has no train -> 404.
    expect(told(await advStack.post(`${REFUND}/quote`, { barcode233: adv.barcode233, serviceId: eusDelayed.serviceId }))).toEqual([404, "not_found"]);
    // Wrong train on EUS board still fails closed with 409 other_train.
    expect(told(await advStack.post(`${REFUND}/quote`, { barcode233: adv.barcode233, boardAt: "EUS", serviceId: eusOther.serviceId }))).toEqual([409, "other_train"]);
    // Linked boardAt "EUS" matches planned-diversion 10:36 train, waiving Advance rule and £5 fee.
    const advQuote = await advStack.post(`${REFUND}/quote`, { barcode233: adv.barcode233, boardAt: "EUS", serviceId: eusDelayed.serviceId });
    expect(advQuote.status).toBe(200);
    expect(advQuote.body.data).toMatchObject({ circumstance: "disruption", adminFeePence: 0, netPence: adv.farePence });
    const advMandate = await refundMandate(adv.utn, advQuote.body.data.maxPence);
    const advRefunded = await advStack.post(REFUND, { barcode233: adv.barcode233, boardAt: "EUS", serviceId: eusDelayed.serviceId, mandate: advMandate });
    expect(advRefunded.status).toBe(200);
    expect(advRefunded.body.data).toMatchObject({ status: "refunded", adminFeePence: 0, netRefundPence: adv.farePence, duplicate: false });
    // Replaying the same Mandate on the void ticket with linked boardAt still returns the same receipt idempotently.
    const advReplay = await advStack.post(REFUND, { barcode233: adv.barcode233, boardAt: "EUS", serviceId: eusDelayed.serviceId, mandate: advMandate });
    expect(advReplay.status).toBe(200);
    expect(advReplay.body.data).toMatchObject({ status: "refunded", netRefundPence: adv.farePence, duplicate: true });

    // 2. Diverted-origin change quote, execute, and hasDeparted live-board lookup.
    const changeStack = openDiverted(
      { "EUS->BGN": [eusDelayed] },
      { departureTime: "10:03" },
    );
    const flex = await changeStack.buyPadBgn({ band: "offPeak" });
    const nextDate = "2027-01-21";
    const changeAsk = {
      barcode233: flex.barcode233,
      date: nextDate,
      departs: flex.nextTrain.departure.time,
      ticketCode: flex.option.ticketCode,
    };

    // Fail-closed 400 station_not_linked before Darwin, Journey, Mandate, or TIS quote/money calls across all 4 routes (with and without serviceId).
    at(`${DAY}T09:00:00Z`);
    const dummyRefundMandate = await refundMandate(flex.utn, flex.farePence);
    const dummyChangeMandate = await changeMandate(flex.utn, flex.farePence, "PAD-BGN");
    changeStack.resetCounts();
    const unlinkedCases: ReadonlyArray<readonly [string, string, unknown, boolean]> = [
      ["refund/quote unlinked boardAt with serviceId", `${REFUND}/quote`, { barcode233: flex.barcode233, boardAt: "MAN", serviceId: eusDelayed.serviceId }, false],
      ["refund/quote unlinked boardAt without serviceId", `${REFUND}/quote`, { barcode233: flex.barcode233, boardAt: "MAN" }, false],
      ["refund/quote unlinked alightAt", `${REFUND}/quote`, { barcode233: flex.barcode233, alightAt: "PLY" }, false],
      ["refund/quote self-collapsed boardAt===alightAt", `${REFUND}/quote`, { barcode233: flex.barcode233, boardAt: "EUS", alightAt: "EUS" }, true],
      ["refund execute unlinked boardAt", REFUND, { barcode233: flex.barcode233, boardAt: "MAN", mandate: dummyRefundMandate }, false],
      ["change/quote unlinked boardAt without serviceId", `${CHANGE}/quote`, { ...changeAsk, boardAt: "MAN" }, false],
      ["change/quote unlinked alightAt with serviceId", `${CHANGE}/quote`, { ...changeAsk, alightAt: "PLY", serviceId: eusDelayed.serviceId }, false],
      ["change execute unlinked boardAt", CHANGE, { ...changeAsk, boardAt: "MAN", mandate: dummyChangeMandate }, false],
    ];
    for (const [label, path, body, beforeRecord] of unlinkedCases) {
      changeStack.resetCounts();
      const res = await changeStack.post(path, body);
      expect({ label, status: res.status, code: res.body.code, type: res.body.type }).toEqual({
        label,
        status: 400,
        code: "station_not_linked",
        type: "urn:hera:error:station_not_linked",
      });
      const c = changeStack.counts();
      expect({ label, darwinCalls: c.darwinCalls, quoteCalls: c.quoteCalls, moneyCalls: c.moneyCalls }).toEqual({
        label,
        darwinCalls: 0,
        quoteCalls: 0,
        moneyCalls: 0,
      });
      if (beforeRecord) expect(c.ticketRecordCalls).toBe(0);
    }

    // hasDeparted at 10:15 (after 10:03 Tube start, while 10:36 EUS->BGN train is still on live EUS board):
    // without boardAt -> PAD board empty -> 409 already_departed; with boardAt: "EUS" -> 200 passenger_choice.
    at(`${DAY}T10:15:00Z`);
    expect(told(await changeStack.post(`${CHANGE}/quote`, changeAsk))).toEqual([409, "already_departed"]);
    const liveChoice = await changeStack.post(`${CHANGE}/quote`, { ...changeAsk, boardAt: "EUS" });
    expect(liveChoice.status).toBe(200);
    expect(liveChoice.body.data).toMatchObject({ circumstance: "passenger_choice", adminFeePence: 500 });

    // Disrupted change with boardAt: "EUS" waives £5 fee and swaps ticket once on sold route PAD-BGN.
    const disruptedChangeQuote = await changeStack.post(`${CHANGE}/quote`, {
      ...changeAsk,
      boardAt: "EUS",
      serviceId: eusDelayed.serviceId,
    });
    expect(disruptedChangeQuote.status).toBe(200);
    expect(disruptedChangeQuote.body.data).toMatchObject({ circumstance: "disruption", adminFeePence: 0, totalDuePence: 0, maxPence: 0 });
    const swapped = await changeStack.post(CHANGE, {
      ...changeAsk,
      boardAt: "EUS",
      serviceId: eusDelayed.serviceId,
      mandate: await changeMandate(flex.utn, 0, "PAD-BGN"),
    });
    expect(swapped.status).toBe(200);
    expect(swapped.body.data).toMatchObject({ ok: true, oldUtn: flex.utn, totalDuePence: 0, ticket: { from: "PAD", to: "BGN" } });

    // 3. Part-used return with diverted return destination (outwardUsed: true, alightAt: "EUS" on BGN->EUS).
    const retStack = openDiverted({ "BGN->EUS": [bgnToEus] });
    const retTicket = await retStack.buyPadBgn({ couponType: "return", band: "offPeak" });
    at("2027-01-22T09:00:00Z");
    // On return leg (BGN->PAD), boardAt: "EUS" is not linked to BGN -> 400 station_not_linked.
    expect(told(await retStack.post(`${REFUND}/quote`, { barcode233: retTicket.barcode233, outwardUsed: true, boardAt: "EUS" }))).toEqual([
      400,
      "station_not_linked",
    ]);
    // alightAt: "EUS" is linked to PAD -> matches disrupted BGN->EUS train and waives admin fee.
    const retQuote = await retStack.post(`${REFUND}/quote`, {
      barcode233: retTicket.barcode233,
      outwardUsed: true,
      alightAt: "EUS",
      serviceId: bgnToEus.serviceId,
    });
    expect(retQuote.status).toBe(200);
    expect(retQuote.body.data).toMatchObject({ circumstance: "disruption", adminFeePence: 0 });
  });

  // admits: boundary-io: proves Streamable HTTP JSON-RPC MCP tools accept linked boardAt/alightAt, fail closed with 400 station_not_linked before Darwin/TIS on unlinked stations, and reject stray keys with -32602.
  test("MCP refund and change tools accept linked boardAt/alightAt, refuse unlinked terminals, and reject stray keys", async () => {
    const eusDelayed = train({
      serviceId: "MCP_DIVERTED_EUS_BGN_1036",
      origin: "London Euston",
      destination: "Bridgend",
      alightingCrs: "BGN",
      scheduledDeparture: "10:36",
      delay: { minutes: 35, basis: "arrival" },
    });
    const stack = openDiverted({ "EUS->BGN": [eusDelayed] }, { departureTime: "10:03" });
    const ticket = await stack.buyPadBgn({ band: "offPeak" });
    const call = (name: string, args: unknown) =>
      stack.post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

    at(`${DAY}T09:00:00Z`);
    const changeArgs = {
      barcode233: ticket.barcode233,
      date: "2027-01-21",
      departs: ticket.nextTrain.departure.time,
      ticketCode: ticket.option.ticketCode,
    };

    // Unlinked boardAt fails closed with 400 station_not_linked and zero Darwin/TIS quote/money calls on all 4 MCP tools.
    for (const [tool, args] of [
      ["rail_quote_refund", { barcode233: ticket.barcode233, boardAt: "MAN", serviceId: eusDelayed.serviceId }],
      ["rail_refund_ticket", { barcode233: ticket.barcode233, boardAt: "MAN", mandate: await refundMandate(ticket.utn, ticket.farePence) }],
      ["rail_quote_change", { ...changeArgs, boardAt: "MAN", serviceId: eusDelayed.serviceId }],
      ["rail_change_ticket", { ...changeArgs, boardAt: "MAN", mandate: await changeMandate(ticket.utn, 0, "PAD-BGN") }],
    ] as const) {
      stack.resetCounts();
      const res = await call(tool, args);
      expect(res.status).toBe(200);
      expect(res.body.result).toMatchObject({
        isError: true,
        structuredContent: { error: { status: 400, code: "station_not_linked" } },
      });
      const c = stack.counts();
      expect({ tool, darwinCalls: c.darwinCalls, quoteCalls: c.quoteCalls, moneyCalls: c.moneyCalls }).toEqual({
        tool,
        darwinCalls: 0,
        quoteCalls: 0,
        moneyCalls: 0,
      });
    }

    // Stray keys alongside boardAt still fail with JSON-RPC -32602.
    expect(
      (await call("rail_quote_refund", { barcode233: ticket.barcode233, boardAt: "EUS", circumstance: "disruption" })).body.error.code,
    ).toBe(-32602);
    expect(
      (await call("rail_quote_change", { ...changeArgs, boardAt: "EUS", newFarePence: 0 })).body.error.code,
    ).toBe(-32602);

    // Linked boardAt quotes fee-waived refund and fee-waived change, and executes change via MCP.
    const quotedRefund = await call("rail_quote_refund", {
      barcode233: ticket.barcode233,
      boardAt: "EUS",
      serviceId: eusDelayed.serviceId,
    });
    expect(quotedRefund.body.result.structuredContent).toMatchObject({ circumstance: "disruption", adminFeePence: 0, netPence: ticket.farePence });

    const quotedChange = await call("rail_quote_change", {
      ...changeArgs,
      boardAt: "EUS",
      serviceId: eusDelayed.serviceId,
    });
    expect(quotedChange.body.result.structuredContent).toMatchObject({ circumstance: "disruption", adminFeePence: 0, totalDuePence: 0 });

    const changed = await call("rail_change_ticket", {
      ...changeArgs,
      boardAt: "EUS",
      serviceId: eusDelayed.serviceId,
      mandate: await changeMandate(ticket.utn, 0, "PAD-BGN"),
    });
    expect(changed.body.result.structuredContent).toMatchObject({ ok: true, oldUtn: ticket.utn, totalDuePence: 0 });
  });
});
