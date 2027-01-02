import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { Effect, Layer } from "effect";
import { createRailTwinSuite, type RailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import type { ChangeTicketRequest, QuotedTicketInput, RefundTicketRequest } from "../src/contract.ts";
import { makeTestSignerTisPortsLayer } from "../src/eticket.ts";
import { giveBackRail } from "../src/fulfilment.ts";
import { Rars2Port, type TisPorts } from "../src/ports.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { TenantDurableObject } = await import("@sibylline-labs/hera");
const { attestTicketRequest, default: tisWorker, OPEN_GBR_DEFAULT_ORG_ID, TIS_LEDGER_MIGRATIONS, TisEntrypoint, TisLedger } = await import("../src/index.ts");

const ENV = { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv;
const TRAIN = "GW:2027-01-20:PAD-CDF";

beforeAll(() => void setSystemTime(new Date("2027-01-12T09:00:00Z")));
afterAll(() => void setSystemTime());

function open(options: { readonly seats?: number; readonly sqliteDb?: never } = {}) {
  const twins = createRailTwinSuite({ defaultRars2Capacity: options.seats ?? 8 });
  const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
    orgId: OPEN_GBR_DEFAULT_ORG_ID,
    env: ENV,
    ...(options.sqliteDb === undefined ? {} : { sqliteDb: options.sqliteDb }),
  });
  return { twins, harness, ledger: harness.instance, ports: makeTestSignerTisPortsLayer(twins) };
}

const quote = (id: string, over: Partial<QuotedTicketInput> = {}): QuotedTicketInput => ({
  reconcileKey: `sale-${id}`,
  sequence9: id,
  couponType: "single",
  validDate: "2027-01-20",
  fulfilmentMethod: "eticket",
  retailerId: "open-gbr-ref",
  isReturnTicket: false,
  delayRepayScheme: "dr15",
  ticketBand: "anytime",
  legs: [
    {
      originCrs: "PAD",
      destinationCrs: "CDF",
      farePence: 6020,
      ticketType: "SDS",
      tocShares: [
        { tocCode: "GW", weight: 2 },
        { tocCode: "XC", weight: 1 },
      ],
    },
  ],
  seatReservation: { holdId: `hold-${id}`, trainKey: TRAIN, seats: 1 },
  ...over,
});
const route = { allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" };
const sale = (id: string, over?: Partial<QuotedTicketInput>) => ({
  quote: quote(id, over),
  mandate: { mandateId: "m-sale", maxPence: 20_000, ...route },
});
const refundOf = (id: string, over: Partial<RefundTicketRequest> = {}): RefundTicketRequest => ({
  refundReconcileKey: `refund-${id}`,
  utn: `ZZ${id}`,
  circumstance: "passenger_choice",
  mandate: { mandateId: "m-refund", maxPence: 20_000, ticketUtn: `ZZ${id}` },
  ...over,
});
const changeOf = (from: string, to: string, over: Partial<ChangeTicketRequest> = {}): ChangeTicketRequest => ({
  utn: `ZZ${from}`,
  quote: quote(to, { reconcileKey: `change-${to}` }),
  circumstance: "passenger_choice",
  departed: false,
  mandate: { mandateId: "m-change", maxPence: 20_000, ticketUtn: `ZZ${from}`, ...route },
  ...over,
});
const delayRepay = (id: string, delayMinutes: number) => ({
  claimReconcileKey: `dr-${id}-${delayMinutes}`,
  utn: `ZZ${id}`,
  legIndex: 0 as const,
  delayMinutes,
  delayedToc: "GW",
  mandate: { mandateId: "m-dr", maxPence: 20_000, ...route },
});
const reason = (reply: { readonly ok: boolean; readonly fields?: unknown }) =>
  reply.ok ? "ok" : (reply.fields as { readonly reason: string }).reason;
const liveHolds = (twins: RailTwinSuite) => twins.rars2.activeHolds().map(({ holdId }) => holdId);

/** The same ports, with something else happening while RARS2 answers. */
const whileReserving = (ports: Layer.Layer<TisPorts>, meanwhile: () => Promise<unknown>): Layer.Layer<TisPorts> =>
  Layer.merge(
    ports,
    Layer.effect(
      Rars2Port,
      Effect.map(Rars2Port, (rail) =>
        Rars2Port.of({
          ...rail,
          reserveSeat: (input) => Effect.tap(rail.reserveSeat(input), () => Effect.promise(meanwhile)),
        }),
      ),
    ).pipe(Layer.provide(ports)),
  );

describe("ticket refunds", () => {
  // admits: integration: payouts, journal, outbox, rail settlement and replay have to agree across the real ledger and ports.
  test("pays what is left after Delay Repay once, and retries the rail until it settles", async () => {
    const { twins, harness, ledger, ports } = open();
    await ledger.issueTicket(sale("REF000001", { fulfilmentMethod: "tod" }), ports);
    await ledger.claimDelayRepay(delayRepay("REF000001", 15));
    const ask = refundOf("REF000001");
    expect(await ledger.quoteRefundRpc(ask)).toMatchObject({
      ok: true,
      value: { refundable: true, farePence: 6020, alreadyPaidPence: 1505, grossPence: 4515, netPence: 4015 },
    });

    twins.rspSigning.setFault({ transientUnavailable: true });
    const paid = await ledger.refundTicket(ask);
    expect(paid).toMatchObject({ status: "refunded", grossReversedPence: 4515, adminFeePence: 500, netRefundPence: 4015, duplicate: false });
    expect(await ledger.refundTicket(ask)).toEqual({ ...paid, duplicate: true });
    expect(harness.inspectOutbox().map(({ type }) => type)).toContain("tis.ticket.refunded@1");

    await harness.triggerAlarm();
    expect(liveHolds(twins)).toEqual(["hold-REF000001"]);
    // The rail is still down, and the ledger already refuses the barcode.
    expect(await ledger.isTicketVoidRpc("ZZREF000001")).toEqual({ ok: true, value: true });
    twins.rspSigning.resetFaults();
    await harness.triggerAlarm("10 seconds");
    expect(twins.rspSigning.isHotlisted("ZZREF000001")).toBe(true);
    expect(liveHolds(twins)).toEqual([]);
    expect(twins.tod.lookupCtr("sale-REF000001")?.status).toBe("cancelled");

    expect(reason(await ledger.claimDelayRepayRpc(delayRepay("REF000001", 120)))).toBe("ticket_not_issued");
    expect(reason(await ledger.refundTicketRpc(refundOf("REF000001", { refundReconcileKey: "again" })))).toBe("ticket_not_issued");
    const event = { kind: "darwin_event", eventId: "ev1", boardingCrs: "PAD", alightingCrs: "CDF", delayMinutes: 130, delayedToc: "GW", serviceId: "s", scheduledDeparture: "09:18", observedAt: "2027-01-20T12:00:00Z", source: "fixture" } as const;
    expect(await ledger.processDarwinDelayEvent(event)).toMatchObject({ matchedTickets: 0, settledCount: 0 });

    const nightly = await ledger.exportNightlyLennon(
      { batchId: "b", reconcileKey: "night", businessDate: "2027-01-12", mandate: { mandateId: "m", maxPence: 50_000, ...route } },
      ports,
    );
    expect(nightly.records.filter((line) => /ticket_refund|refund_admin_fee|^TOC/.test(line))).toEqual([
      "TXN|refund-REF000001:credit:admin-fee|refund_admin_fee|ZZREF000001|ZZ|retailer:admin-fee|CREDIT|500",
      "TXN|refund-REF000001:credit:passenger|ticket_refund|ZZREF000001|ZZ|passenger:cash|CREDIT|4015",
      "TXN|refund-REF000001:debit:GW|ticket_refund|ZZREF000001|GW|toc:GW:revenue|DEBIT|3010",
      "TXN|refund-REF000001:debit:XC|ticket_refund|ZZREF000001|XC|toc:XC:revenue|DEBIT|1505",
      "TOC|GW|REVENUE_P=4013|DELAY_REPAY_P=1505|NET_P=-502|REFUND_P=3010",
      "TOC|XC|REVENUE_P=2007|DELAY_REPAY_P=0|NET_P=502|REFUND_P=1505",
    ]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ balanced: true });
  });

  // admits: integration: each refusal must leave the stored ticket untouched, which only the real transaction shows.
  test("refuses what the rules, the Mandate or the key do not allow, and keeps the ticket", async () => {
    const { ledger, ports } = open();
    await ledger.issueTicket(sale("REF000002", { ticketBand: "advance" }), ports);
    await ledger.issueTicket(sale("REF000003"), ports);
    const mandate = { mandateId: "m", maxPence: 20_000, ticketUtn: "ZZREF000003" };
    const refusals = await Promise.all([
      ledger.refundTicketRpc(refundOf("REF000002")),
      ledger.refundTicketRpc(refundOf("REF000003", { mandate: { ...mandate, ticketUtn: "ZZREF000002" } })),
      ledger.refundTicketRpc(refundOf("REF000003", { mandate: { ...mandate, maxPence: 5519 } })),
      ledger.refundTicketRpc(refundOf("REF000003", { refundReconcileKey: "sale-REF000003" })),
      ledger.refundTicketRpc(refundOf("REF000003", { usedOutwardFarePence: 100 })),
      ledger.refundTicketRpc(refundOf("REF000009")),
    ]);
    expect(refusals.map(reason)).toEqual([
      "advance_not_refundable",
      "mandate is for another ticket",
      "amount 5520p exceeds mandate cap 5519p",
      "reconcile_key_reused",
      "usedOutwardFarePence needs a return ticket and a fare above zero",
      "ticket_not_found",
    ]);
    // From the first day it is valid, a whole ticket may have been used. 00:30 in London is that day in summer before it is in UTC.
    await ledger.issueTicket(sale("REF000005", { validDate: "2027-07-20" }), ports);
    setSystemTime(new Date("2027-07-19T23:30:00Z"));
    expect(reason(await ledger.refundTicketRpc(refundOf("REF000005")))).toBe("ticket_already_valid");
    setSystemTime(new Date("2027-01-12T09:00:00Z"));
    expect(await ledger.refundTicket(refundOf("REF000002", { circumstance: "disruption" }))).toMatchObject({ netRefundPence: 6020 });
    expect(await ledger.refundTicket(refundOf("REF000003"))).toMatchObject({ netRefundPence: 5520 });
  });

  // admits: integration: an unused return leg ends the ticket in its own state, with the travelled leg kept back.
  test("refunds the unused half of a return", async () => {
    const { ledger, ports } = open();
    await ledger.issueTicket(sale("REF000004", { isReturnTicket: true, couponType: "return" }), ports);
    const half = await ledger.refundTicket(refundOf("REF000004", { usedOutwardFarePence: 4000 }));
    expect(half).toMatchObject({ status: "partially_refunded", grossReversedPence: 2020, netRefundPence: 1520 });
    expect(reason(await ledger.claimDelayRepayRpc(delayRepay("REF000004", 120)))).toBe("ticket_not_issued");
  });
});

// admits: integration: the price is read before the transaction that pays it, so another payout can land between the two.
test("refuses a payout priced before another one landed", async () => {
  const { ledger, ports } = open();
  for (const id of ["MID000001", "MID000002", "MID000003"]) await ledger.issueTicket(sale(id), ports);
  beforeCommit(ledger, () => ledger.claimDelayRepay(delayRepay("MID000001", 120)));
  expect(reason(await ledger.refundTicketRpc(refundOf("MID000001")))).toBe("ticket_payouts_moved");
  beforeCommit(ledger, () => ledger.refundTicket(refundOf("MID000002")));
  expect(reason(await ledger.claimDelayRepayRpc(delayRepay("MID000002", 120)))).toBe("ticket_not_issued");
  beforeCommit(ledger, () => ledger.refundTicket(refundOf("MID000003")));
  const event = { kind: "darwin_event", eventId: "ev2", boardingCrs: "PAD", alightingCrs: "CDF", delayMinutes: 130, delayedToc: "GW", serviceId: "s", scheduledDeparture: "09:18", observedAt: "2027-01-20T12:00:00Z", source: "fixture" } as const;
  expect(reason(await ledger.processDarwinDelayEventRpc(event))).toBe("ticket_not_issued");
});

describe("ticket changes", () => {
  // admits: integration: the old ticket, the new one, both seats and the journal change together in the real ledger.
  test("swaps the ticket, charges the difference and the fee, and replays", async () => {
    const { twins, harness, ledger, ports } = open();
    await ledger.issueTicket(sale("CHG000001", { ticketBand: "advance" }), ports);
    const dearer = quote("CHG000002", {
      reconcileKey: "change-1",
      legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence: 7525, ticketType: "SDS", tocShares: [{ tocCode: "GW", weight: 1 }] }],
    });
    const ask = changeOf("CHG000001", "CHG000002", { quote: dearer });
    expect(await ledger.quoteChangeRpc({ ...ask, newFarePence: 7525 })).toMatchObject({ ok: true, value: { totalDuePence: 2005 } });
    const changed = await ledger.changeTicket(ask, ports);
    expect(changed).toMatchObject({ oldUtn: "ZZCHG000001", fareDifferencePence: 1505, adminFeePence: 500, totalDuePence: 2005 });
    expect(changed.ticket).toMatchObject({ utn: "ZZCHG000002", totalPence: 7525, rars2HoldId: "hold-CHG000002" });
    expect(await ledger.changeTicket(ask, ports)).toEqual({ ...changed, duplicate: true });
    expect(harness.inspectOutbox().map(({ type }) => type)).toContain("tis.ticket.exchanged@1");

    await harness.triggerAlarm();
    expect(liveHolds(twins)).toEqual(["hold-CHG000002"]);
    expect(twins.rspSigning.isHotlisted("ZZCHG000001")).toBe(true);
    expect(await ledger.isTicketVoidRpc("ZZCHG000002")).toEqual({ ok: true, value: false });
    expect(await ledger.getLedgerSummary()).toMatchObject({
      balanced: true,
      tocSummaries: [
        { tocCode: "GW", exchangeNetPence: 7525 - 4013, netSettlementPence: 7525 },
        { tocCode: "XC", exchangeNetPence: -2007, netSettlementPence: 0 },
      ],
    });
    // It was bought with an Advance fare, so an Anytime ticket does not make that money refundable.
    expect(reason(await ledger.refundTicketRpc(refundOf("CHG000002")))).toBe("advance_not_refundable");
  });

  // admits: integration: faults land between real port calls and the commit; the old ticket and its seat must survive each one.
  test("keeps the old ticket when the train is full or the rail is down, and the alarm finishes the change", async () => {
    const { twins, harness, ledger, ports } = open({ seats: 1 });
    await ledger.issueTicket(sale("CHG000003"), ports);
    await expect(ledger.changeTicket(changeOf("CHG000003", "CHG000004"), ports)).rejects.toThrow();
    expect(liveHolds(twins)).toEqual(["hold-CHG000003"]);

    const otherTrain = quote("CHG000005", { reconcileKey: "change-5", fulfilmentMethod: "tod", seatReservation: { holdId: "hold-CHG000005", trainKey: "other", seats: 1 } });
    const ask = changeOf("CHG000003", "CHG000005", { quote: otherTrain });
    twins.tod.failNextCall("transient_unavailable");
    await expect(ledger.changeTicket(ask, ports)).rejects.toMatchObject({ code: "order_reconciling" });
    expect(liveHolds(twins)).toEqual(["hold-CHG000003", "hold-CHG000005"]);
    expect(await ledger.isTicketVoidRpc("ZZCHG000003")).toEqual({ ok: true, value: false });

    twins.rars2.failNextCall("timeout_after_mutation");
    twins.tod.failNextCall("timeout_after_mutation");
    await harness.triggerAlarm("5 seconds");
    expect(await ledger.changeTicket(ask, ports)).toMatchObject({ duplicate: true, ticket: { utn: "ZZCHG000005" } });
    expect(twins.rars2.allocatedSeats("other")).toBe(1);
  });

  // admits: integration: Delay Repay arrives while the rail is answering, between the change's read and its commit.
  test("gives the new seat back when Delay Repay lands mid-change", async () => {
    const { twins, ledger, ports } = open();
    await ledger.issueTicket(sale("CHG000006"), ports);
    const interrupted = whileReserving(ports, () => ledger.claimDelayRepay(delayRepay("CHG000006", 30)));
    const both = await Promise.allSettled([
      ledger.changeTicket(changeOf("CHG000006", "CHG000007"), interrupted),
      ledger.changeTicket(changeOf("CHG000006", "CHG000008"), interrupted),
    ]);
    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(liveHolds(twins)).toEqual(["hold-CHG000006"]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 1, claimCount: 1, balanced: true });
    expect(reason(await ledger.changeTicketRpc(changeOf("CHG000006", "CHG000009")))).toBe("ticket_has_payouts");
  });

  // admits: integration: two deliveries of one change share a seat hold, and the loser must not release the winner's.
  test("the same change sent twice at once makes one ticket, which keeps its seat", async () => {
    const { twins, harness, ledger, ports } = open();
    await ledger.issueTicket(sale("CHG000014"), ports);
    const slow = whileReserving(ports, () => Bun.sleep(1));
    const ask = changeOf("CHG000014", "CHG000015");
    const both = await Promise.allSettled([ledger.changeTicket(ask, slow), ledger.changeTicket(ask, slow)]);
    expect(both.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
    await harness.triggerAlarm();
    expect(liveHolds(twins)).toEqual(["hold-CHG000015"]);
  });

  // admits: integration: an object that dies mid-change leaves a held seat and a pending key, and only a refused retry can give it back.
  test("a retry that is refused releases the seat its cut-off attempt took", async () => {
    const { twins, harness, ledger, ports } = open();
    await ledger.issueTicket(sale("CHG000010"), ports);
    const ask = changeOf("CHG000010", "CHG000011");
    const payload = JSON.stringify({ oldUtn: ask.utn, sequence9: "CHG000011", holdId: "hold-CHG000011" });
    harness.sqliteDb
      .prepare("INSERT INTO tis_reconcile_keys VALUES ('change-CHG000011', 'ticket_change', 500, 'pending', ?, 0)")
      .all(payload);
    twins.rars2.reserve(ask.quote.seatReservation!);
    await ledger.claimDelayRepay(delayRepay("CHG000010", 15));
    await expect(ledger.changeTicket(ask, ports)).rejects.toThrow();
    expect(liveHolds(twins)).toEqual(["hold-CHG000010"]);
  });

  // admits: integration: refusals come from four modules, and none may reserve a seat on the way.
  test("refuses a departed train, another route, another ticket's hold or UTN, and a short Mandate", async () => {
    const { twins, ledger, ports } = open();
    await ledger.issueTicket(sale("CHG000012"), ports);
    const ask = (over: Partial<ChangeTicketRequest>) => ledger.changeTicketRpc(changeOf("CHG000012", "CHG000013", over));
    const elsewhere = quote("CHG000013", { legs: [{ ...quote("X").legs[0]!, destinationCrs: "SWA" }] });
    const sameHold = quote("CHG000013", { seatReservation: { holdId: "hold-CHG000012", trainKey: TRAIN, seats: 1 } });
    const mandate = changeOf("CHG000012", "CHG000013").mandate;
    const replies = [
      await ask({ departed: true }),
      await ask({ quote: { ...elsewhere, reconcileKey: "k1" } }),
      await ask({ quote: { ...sameHold, reconcileKey: "k2" } }),
      await ask({ quote: { ...quote("CHG000012"), reconcileKey: "k3" } }),
      await ask({ mandate: { ...mandate, maxPence: 499 } }),
      await ask({ quote: quote("CHG000013", { reconcileKey: "k4", validDate: "2027-01-11" }) }),
    ];
    expect(replies.map(reason)).toEqual([
      "already_departed",
      "a change keeps the ticket's route, and its single or return kind",
      "new_ticket_or_hold_already_used",
      "new_ticket_or_hold_already_used",
      "amount 500p exceeds mandate cap 499p",
      "the new ticket's validDate must be YYYY-MM-DD, today or later",
    ]);
    expect(liveHolds(twins)).toEqual(["hold-CHG000012"]);
    setSystemTime(new Date("2027-01-21T00:30:00Z"));
    expect(reason(await ask({}))).toBe("already_departed");
    setSystemTime(new Date("2027-01-12T09:00:00Z"));
  });
});

const commitFails = (harness: ReturnType<typeof open>["harness"]) => {
  harness.sqliteDb.exec("CREATE TRIGGER stop BEFORE INSERT ON tis_tickets BEGIN SELECT RAISE(ABORT, 'disk'); END");
  return () => harness.sqliteDb.exec("DROP TRIGGER stop");
};
const onHold = (holdId: string) => ({ seatReservation: { holdId, trainKey: TRAIN, seats: 1 } });
/** Why each loser was refused. */
const race = async (...asks: readonly Promise<unknown>[]): Promise<unknown[]> =>
  (await Promise.allSettled(asks)).flatMap((end) =>
    end.status === "fulfilled" ? [] : [Reflect.get(end.reason as object, "reason") ?? end.reason],
  );
/** Lands `meanwhile` after the next payout is priced and before it commits. */
const beforeCommit = (ledger: ReturnType<typeof open>["ledger"], meanwhile: () => Promise<unknown>) => {
  const { db } = ledger;
  const settle = (value: unknown) => Object.defineProperty(ledger, "db", { value, configurable: true });
  settle(
    new Proxy(db, {
      get: (target, name) =>
        name === "transactWithOutbox"
          ? (body: Parameters<typeof db.transactWithOutbox>[0]) =>
              Effect.andThen(
                Effect.promise(() => {
                  settle(db);
                  return meanwhile();
                }),
                db.transactWithOutbox(body),
              )
          : Reflect.get(target, name, target),
    }),
  );
};

describe("one seat, one collection reference and one key belong to one ticket", () => {
  const taken = "new_ticket_or_hold_already_used";

  // admits: integration: two requests meet between the rail's answer and the commit, and the loser must not release what the winner holds.
  test("of two requests at once for one hold or one UTN, one gets it and keeps its seat", async () => {
    const { twins, harness, ledger, ports } = open({ seats: 20 });
    for (const id of ["ONE000001", "ONE000002", "ONE000003", "ONE000004"]) await ledger.issueTicket(sale(id), ports);
    const slow = whileReserving(ports, () => Bun.sleep(1));
    const sameHold = (to: string) => ({ quote: quote(to, { reconcileKey: `change-${to}`, ...onHold("hold-A") }) });
    const sameUtn = (key: string) => ({ quote: quote("ONE000013", { reconcileKey: key, ...onHold(`hold-${key}`) }) });
    expect([
      await race(
        ledger.changeTicket(changeOf("ONE000001", "ONE000011", sameHold("ONE000011")), slow),
        ledger.changeTicket(changeOf("ONE000002", "ONE000012", sameHold("ONE000012")), slow),
      ),
      await race(
        ledger.changeTicket(changeOf("ONE000003", "ONE000013", sameUtn("k3")), slow),
        ledger.changeTicket(changeOf("ONE000004", "ONE000013", sameUtn("k4")), slow),
      ),
      await race(
        ledger.issueTicket(sale("ONE000014", onHold("hold-C")), slow),
        ledger.issueTicket(sale("ONE000015", onHold("hold-C")), slow),
      ),
      await race(
        ledger.issueTicket(sale("ONE000016", { reconcileKey: "k5", ...onHold("hold-k5") }), slow),
        ledger.issueTicket(sale("ONE000016", { reconcileKey: "k6", ...onHold("hold-k6") }), slow),
      ),
    ]).toEqual([["request_in_progress"], [taken], ["request_in_progress"], [taken]]);

    await harness.triggerAlarm();
    const valid = harness.sqliteDb.prepare("SELECT rars2_hold_id AS hold FROM tis_tickets WHERE status = 'issued'").all();
    expect(valid).toHaveLength(6);
    expect(liveHolds(twins).toSorted()).toEqual(valid.map((row) => String(Reflect.get(row as object, "hold"))).toSorted());
    expect(twins.rars2.allocatedSeats(TRAIN)).toBe(6);
  });

  // admits: integration: the one that fails has the same seat or reference in hand as the one still waiting, and gives back only its own.
  test("a request that fails beside another leaves that one's seat and collection reference alone", async () => {
    const { twins, ledger, ports } = open();
    const slow = whileReserving(ports, () => Bun.sleep(5));
    const shared = { ...onHold("hold-S"), fulfilmentMethod: "tod" } as const;
    const first = ledger.issueTicket(sale("TWO000001", onHold("hold-S")), slow);
    twins.tod.failNextCall("transient_unavailable");
    expect(reason(await ledger.issueTicketRpc(sale("TWO000002", shared)))).toBe("request_in_progress");
    await first;
    expect(liveHolds(twins)).toEqual(["hold-S"]);
    twins.tod.resetFaults();

    // The same key again, naming another seat: it would share the collection reference.
    const tod = sale("TWO000003", { fulfilmentMethod: "tod" });
    const again = sale("TWO000003", { fulfilmentMethod: "tod", ...onHold("hold-T") });
    expect(await race(ledger.issueTicket(tod, slow), ledger.issueTicket(again, ports))).toMatchObject([{ code: "order_reconciling" }]);
    expect(twins.tod.lookupCtr("sale-TWO000003")?.status).toBe("issued");
    expect(liveHolds(twins)).toEqual(["hold-S", "hold-TWO000003"]);
  });

  // admits: integration: a dead ticket's seat is free at the rail, so only the ledger knows its hold id is spent.
  test("refuses a hold or UTN any ticket has had, and takes no seat for it", async () => {
    const { twins, harness, ledger, ports } = open();
    for (const id of ["HAD000001", "HAD000002"]) await ledger.issueTicket(sale(id), ports);
    await ledger.refundTicket(refundOf("HAD000001"));
    await harness.triggerAlarm();
    const spent = onHold("hold-HAD000001");
    const replies = [
      await ledger.issueTicketRpc(sale("HAD000003", spent)),
      await ledger.changeTicketRpc(changeOf("HAD000002", "HAD000003", { quote: quote("HAD000003", { reconcileKey: "k", ...spent }) })),
      await ledger.issueTicketRpc(sale("had000002", { reconcileKey: "k2" })),
    ];
    expect(replies.map(reason)).toEqual([taken, taken, taken]);
    expect(liveHolds(twins)).toEqual(["hold-HAD000002"]);
  });

  // admits: integration: a commit can land and still report a failure, and the clean-up that follows must not strip the ticket it made.
  test("giving back takes nothing from a ticket that was issued", async () => {
    const { twins, ledger, ports } = open();
    const sold = sale("GIV000001", { fulfilmentMethod: "tod" });
    await ledger.issueTicket(sold, ports);
    await ledger.runWithTenantCtx(giveBackRail(ledger.db, sold.quote).pipe(Effect.provide(ports)));
    expect(liveHolds(twins)).toEqual(["hold-GIV000001"]);
    expect(twins.tod.lookupCtr("sale-GIV000001")?.status).toBe("issued");
  });

  // admits: integration: the rail has answered when the commit fails, so only the compensation and the retry together show nothing is stranded or dead.
  test("a commit that fails gives back the seat and the collection reference, and the retry takes both afresh", async () => {
    const { twins, harness, ledger, ports } = open();
    const sold = sale("BAK000001", { fulfilmentMethod: "tod" });
    await ledger.issueTicket(sale("BAK000002"), ports);
    const change = changeOf("BAK000002", "BAK000003", { quote: quote("BAK000003", { reconcileKey: "change-3", fulfilmentMethod: "tod" }) });
    for (const [key, attempt] of [
      ["sale-BAK000001", () => ledger.issueTicket(sold, ports)],
      ["change-3", () => ledger.changeTicket(change, ports)],
    ] as const) {
      const before = liveHolds(twins);
      const repair = commitFails(harness);
      await expect(attempt()).rejects.toThrow();
      expect(liveHolds(twins)).toEqual(before);
      expect(twins.tod.lookupCtr(key)?.status).toBe("cancelled");
      repair();
      await attempt();
      expect(twins.tod.lookupCtr(key)?.status).toBe("issued");
    }
    await harness.triggerAlarm();
    expect(liveHolds(twins).toSorted()).toEqual(["hold-BAK000001", "hold-BAK000003"]);
  });

  // admits: integration: a rail that answers "issued before" for a reference it has cancelled must not end the old ticket.
  test("keeps the old ticket when the rail answers with a cancelled collection reference", async () => {
    const { twins, ledger, ports } = open();
    await ledger.issueTicket(sale("CAN000001"), ports);
    const { issueCtr } = twins.tod;
    Object.assign(twins.tod, {
      issueCtr: (input: Parameters<typeof issueCtr>[0]) => {
        const reply = issueCtr(input);
        return reply.ok ? { ok: true, value: { ...reply.value, status: "cancelled", duplicate: true } } : reply;
      },
    });
    const tod = quote("CAN000002", { reconcileKey: "change-c", fulfilmentMethod: "tod" });
    await expect(ledger.changeTicket(changeOf("CAN000001", "CAN000002", { quote: tod }), ports)).rejects.toThrow();
    expect(await ledger.isTicketVoidRpc("ZZCAN000001")).toEqual({ ok: true, value: false });
    expect(liveHolds(twins)).toEqual(["hold-CAN000001"]);
  });

  // admits: integration: one key table serves every door, so only the ledger sees a key cross from one kind of request to another.
  test("refuses a sale or a claim under a key that paid a refund or a change", async () => {
    const { ledger, ports } = open();
    for (const id of ["KEY000001", "KEY000002", "KEY000003"]) await ledger.issueTicket(sale(id), ports);
    await ledger.refundTicket(refundOf("KEY000001"));
    await ledger.changeTicket(changeOf("KEY000002", "KEY000004"), ports);
    const replies = [
      await ledger.issueTicketRpc(sale("KEY000005", { reconcileKey: "refund-KEY000001" })),
      await ledger.issueTicketRpc(sale("KEY000004", { reconcileKey: "change-KEY000004" })),
      await ledger.claimDelayRepayRpc({ ...delayRepay("KEY000003", 15), claimReconcileKey: "refund-KEY000001" }),
    ];
    expect(replies.map(reason)).toEqual(Array(3).fill("reconcile_key_reused"));
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 4, claimCount: 0, balanced: true });
  });

  // admits: boundary-io: both values arrive over RPC and are stored, so the type that names them has already been erased.
  test("refuses an unknown fare band or circumstance before it asks the rail for anything", async () => {
    const { twins, ledger, ports } = open();
    await ledger.issueTicket(sale("BAD000001"), ports);
    const odd = { ticketBand: "superOffPeak" as never, fulfilmentMethod: "tod" } as const;
    const circumstance = "bogus" as never;
    const replies = [
      await ledger.issueTicketRpc(sale("BAD000002", odd)),
      await ledger.changeTicketRpc(changeOf("BAD000001", "BAD000003", { quote: quote("BAD000003", { ...odd, reconcileKey: "k" }) })),
      await ledger.changeTicketRpc(changeOf("BAD000001", "BAD000003", { circumstance })),
      await ledger.refundTicketRpc(refundOf("BAD000001", { circumstance })),
      await ledger.quoteRefundRpc(refundOf("BAD000001", { circumstance })),
    ];
    expect(replies.map((reply) => !reply.ok && reply.status)).toEqual(Array(5).fill(400));
    expect(liveHolds(twins)).toEqual(["hold-BAD000001"]);
    expect(twins.tod.lookupCtr("sale-BAD000002")).toBeNull();
  });

  // admits: integration: a change the railway caused costs nothing, and the passenger signs a Mandate for exactly that.
  test("changes a ticket for nothing under a zero-pence Mandate, which buys nothing else", async () => {
    const { ledger, ports } = open();
    await ledger.issueTicket(sale("NIL000001"), ports);
    await ledger.issueTicket(sale("NIL000003"), ports);
    const free = changeOf("NIL000001", "NIL000002", { circumstance: "disruption" });
    const capped = (maxPence: number) => ({ mandate: { ...free.mandate, maxPence } });
    expect(reason(await ledger.changeTicketRpc({ ...free, ...capped(-1) }))).toBe("verified mandate requires a maxPence of zero or more whole pence");
    expect(await ledger.changeTicket({ ...free, ...capped(0) }, ports)).toMatchObject({ totalDuePence: 0 });
    const refund = refundOf("NIL000003", { mandate: { mandateId: "m", maxPence: 0, ticketUtn: "ZZNIL000003" } });
    expect(reason(await ledger.refundTicketRpc(refund))).toBe("amount 5520p exceeds mandate cap 0p");
  });
});

// admits: boundary-io: rows stored before the migration have no band or travel date, and must read as the strictest ticket.
test("a ticket sold before the migration follows Advance rules and still gets Delay Repay", async () => {
  class LedgerV1 extends TenantDurableObject.configure<TisEnv>({
    service: "open-gbr-tis",
    migrations: TIS_LEDGER_MIGRATIONS.slice(0, 1),
  }) {
    sell(): Promise<unknown> {
      return this.runWithTenantCtx(
        this.db.exec(
          `INSERT INTO tis_tickets VALUES ('ZZOLD000001', 'rk', 'm', 'PAD', 'CDF', 6020, 0, 'dr15', NULL, NULL, '{}',
           '[{"tocCode":"GW","pence":6020}]', 'issued', 1)`,
        ),
      );
    }
  }
  const before = HeraTest.makeTestTenantDoHarness(LedgerV1, { orgId: OPEN_GBR_DEFAULT_ORG_ID, env: ENV });
  await before.instance.runWithTenantCtx(before.instance.db.transactSync((tx) => tx.succeed(null)));
  await before.instance.sell();
  const { ledger } = open({ sqliteDb: before.sqliteDb as never });
  expect(await ledger.ticketFactsRpc("ZZOLD000001")).toMatchObject({
    ok: true,
    value: { status: "issued", band: null, travelDate: null, departureTime: null, party: null, paidBackPence: 0 },
  });
  expect(reason(await ledger.refundTicketRpc(refundOf("OLD000001")))).toBe("advance_not_refundable");
  expect(reason(await ledger.changeTicketRpc(changeOf("OLD000001", "OLD000002")))).toBe("travel_date_unknown");
  expect(await ledger.claimDelayRepay(delayRepay("OLD000001", 15))).toMatchObject({ deltaPence: 1505 });
  expect(await ledger.refundTicket(refundOf("OLD000001", { circumstance: "disruption" }))).toMatchObject({ netRefundPence: 4515 });
});

const entry = (env: object) => Reflect.construct(TisEntrypoint, [{}, env]) as InstanceType<typeof TisEntrypoint>;

describe("the entrypoint", () => {
  // admits: integration: the barcode's signature stays good for ever, so only RPC, decoder and ledger together can refuse it.
  test("stops verifying and redrawing a ticket from the moment it is refunded, and fails closed with no ledger", async () => {
    const { ledger } = open();
    const namespace = { jurisdiction: () => namespace, idFromName: (name: string) => name, get: () => ledger };
    const tis = entry({ ...ENV, TisLedger: namespace });
    const signedSale = await Effect.runPromise(
      attestTicketRequest(ENV.TIS_ATTESTATION_KEY, "issue", OPEN_GBR_DEFAULT_ORG_ID, sale("ENT000001")),
    );
    const sold = await tis.issue(OPEN_GBR_DEFAULT_ORG_ID, signedSale);
    if (!sold.ok) throw new Error(sold.message);
    const barcode233 = sold.value.barcode.payload;
    const drawn = { barcode233, originCrs: "PAD", destinationCrs: "CDF" };
    expect((await tis.verifyEticket(barcode233)).ok).toBe(true);
    expect((await tis.fulfilEticket(drawn)).ok).toBe(true);
    expect(await entry(ENV).verifyEticket(barcode233)).toMatchObject({ ok: false, status: 503 });

    expect(await tis.quoteRefund(OPEN_GBR_DEFAULT_ORG_ID, refundOf("ENT000001"))).toMatchObject({ ok: true });
    const signed = await Effect.runPromise(
      attestTicketRequest(ENV.TIS_ATTESTATION_KEY, "refund", OPEN_GBR_DEFAULT_ORG_ID, refundOf("ENT000001")),
    );
    expect(await tis.refund(OPEN_GBR_DEFAULT_ORG_ID, signed)).toMatchObject({ ok: true });
    expect(await tis.verifyEticket(barcode233)).toMatchObject({ ok: false, status: 409 });
    expect(await tis.fulfilEticket(drawn)).toMatchObject({ ok: false, status: 409 });
  });

  // admits: boundary-io: the request arrives over RPC, so no type can say the gateway signed it, for this door, and left it alone.
  test("refuses a refund or change the gateway did not sign as sent, before it opens the ledger", async () => {
    const tis = entry(ENV);
    const key = ENV.TIS_ATTESTATION_KEY;
    const org = OPEN_GBR_DEFAULT_ORG_ID;
    const refund = refundOf("ATT000001");
    const change = changeOf("ATT000001", "ATT000002");
    const signed = await Effect.runPromise(attestTicketRequest(key, "refund", org, refund));
    const signedChange = await Effect.runPromise(attestTicketRequest(key, "change", org, change));
    const foreign = await Effect.runPromise(attestTicketRequest("another-attestation-key", "refund", org, refund));
    // A well-shaped refund signed for the other door: only the signature can tell.
    const otherDoor = await Effect.runPromise(attestTicketRequest(key, "change", org, refund as never));
    const refused = await Promise.all([
      tis.refund(org, otherDoor as never),
      tis.refund(org, { ...signed, attestation: "" }),
      tis.refund(org, foreign),
      tis.refund(org, { ...signed, mandate: { ...signed.mandate, maxPence: 99_999 } }),
      tis.refund(org, { ...signed, circumstance: "disruption" }),
      tis.change(org, { ...signedChange, departed: true }),
    ]);
    expect(refused.map((reply) => !reply.ok && reply.status)).toEqual(Array(6).fill(403));
    // The request is decoded first, so a wrong shape, unsigned or another door's, never reaches the signature.
    const misshapen = await Promise.all([
      tis.refund(org, refund as never),
      tis.refund(org, signedChange as never),
      tis.change(org, change as never),
    ]);
    expect(misshapen.map((reply) => !reply.ok && reply.status)).toEqual([400, 400, 400]);
    for (const nothing of [null, undefined, "refund"]) {
      expect(await tis.refund(org, nothing as never)).toMatchObject({ ok: false, status: 400 });
      expect(await tis.change(org, nothing as never)).toMatchObject({ ok: false, status: 400 });
    }
    // A key too short to trust signs nothing, even when the signature matches it.
    for (const weak of [undefined, "", " ".repeat(32), "k", `${" ".repeat(16)}short`]) {
      expect(await entry({ TIS_ATTESTATION_KEY: weak }).refund(org, signed)).toMatchObject({ ok: false, status: 503, code: "secret_unconfigured" });
      await expect(Effect.runPromise(attestTicketRequest(weak as never, "refund", org, refund))).rejects.toThrow();
    }

    // Past the check, this environment has no ledger. Field order does not matter.
    const reordered = { attestation: signed.attestation, ...Object.fromEntries(Object.entries(refund).toReversed()) };
    expect(await tis.refund(org, reordered as never)).toMatchObject({ ok: false, status: 503 });
    expect(await tis.change(org, signedChange)).toMatchObject({ ok: false, status: 503 });
  });

  // admits: boundary-io: the org id arrives over RPC from another Worker, so no type can say it is the one served here.
  test("refuses refunds and changes for a tenant it does not serve", async () => {
    const tis = entry(ENV);
    const stranger = HeraTest.SAMPLE_IDS.orgId;
    // Signed for the tenant served here, so only the tenant check stands in the way.
    const sign = <Door extends "change" | "refund">(door: Door, request: Parameters<typeof attestTicketRequest<Door>>[3]) =>
      Effect.runPromise(attestTicketRequest(ENV.TIS_ATTESTATION_KEY, door, OPEN_GBR_DEFAULT_ORG_ID, request));
    const change = await sign("change", changeOf("TEN000001", "TEN000002"));
    const refund = await sign("refund", refundOf("TEN000001"));
    const replies = await Promise.all([
      tis.change(stranger, change),
      tis.refund(stranger, refund),
      tis.quoteChange(stranger, {} as never),
      tis.quoteRefund(stranger, {} as never),
    ]);
    expect(replies.map((reply) => !reply.ok && reply.status)).toEqual([403, 403, 403, 403]);
  });

  // admits: boundary-io: /healthz reads env.TIS_ATTESTATION_KEY directly, so blank or short keys must match attestationKey().
  test("reports attestationConfigured false on /healthz when TIS_ATTESTATION_KEY is blank or under 16 trimmed chars", async () => {
    for (const [key, expected] of [
      [undefined, false],
      ["", false],
      [" ".repeat(32), false],
      ["k", false],
      [`${" ".repeat(16)}short`, false],
      ["test-attestation-key", true],
      [`  ${"a".repeat(16)}  `, true],
    ] as const) {
      const response = await (Reflect.apply(tisWorker.fetch, tisWorker, [
        new Request("https://open-gbr-tis/healthz"),
        { TIS_ATTESTATION_KEY: key },
        { waitUntil() {}, passThroughOnException() {} },
      ]) as Promise<Response>);
      const body = (await response.json()) as { attestationConfigured: boolean };
      expect(body.attestationConfigured).toBe(expected);
    }
  });
});

describe("RPC error mapping and guard mutations", () => {
  // admits: boundary-io: InvalidPenceError is defined via HeraError.define so HeraError.is() is false; toTisRpcFailure must still return 400 invalid_request.
  test("returns 400 invalid_request for negative, float, and NaN pence inputs across RPC money doors", async () => {
    const { ledger, ports } = open();
    await ledger.issueTicket(sale("PNC000001", { isReturnTicket: true, couponType: "return" }), ports);
    for (const bad of [-1, 12.5, Number.NaN]) {
      const refund = await ledger.quoteRefundRpc({
        utn: "ZZPNC000001",
        circumstance: "passenger_choice",
        usedOutwardFarePence: bad,
      });
      const change = await ledger.quoteChangeRpc({
        utn: "ZZPNC000001",
        newFarePence: bad,
        circumstance: "passenger_choice",
        departed: false,
      });
      const badLeg = { ...quote("PNC000002").legs[0]!, farePence: bad };
      const issue = await ledger.issueTicketRpc(
        sale("PNC000002", { legs: [badLeg] }),
      );
      for (const reply of [refund, change, issue]) {
        expect(reply).toMatchObject({ ok: false, status: 400, code: "invalid_request" });
      }
    }
  });

  // admits: integration: a reconcile key covers both its kind and its payload; reusing it for another ticket must fail closed with 409.
  test("refuses reusing a ticket_refund or ticket_change reconcile key for a different ticket", async () => {
    const { ledger, ports } = open();
    for (const id of ["PLR000001", "PLR000002", "PLC000001", "PLC000002"]) {
      await ledger.issueTicket(sale(id), ports);
    }
    await ledger.refundTicket(refundOf("PLR000001"));
    await ledger.changeTicket(changeOf("PLC000001", "PLC000003"), ports);

    const reusedRefund = await ledger.refundTicketRpc(
      refundOf("PLR000002", { refundReconcileKey: "refund-PLR000001" }),
    );
    const reusedChangeOldUtn = await ledger.changeTicketRpc(
      changeOf("PLC000002", "PLC000003", { quote: quote("PLC000003", { reconcileKey: "change-PLC000003" }) }),
    );
    const reusedChangeNewTicket = await ledger.changeTicketRpc(
      changeOf("PLC000001", "PLC000004", { quote: quote("PLC000004", { reconcileKey: "change-PLC000003" }) }),
    );
    expect([reusedRefund, reusedChangeOldUtn, reusedChangeNewTicket].map(reason)).toEqual([
      "reconcile_key_reused",
      "reconcile_key_reused",
      "reconcile_key_reused",
    ]);
    expect([reusedRefund, reusedChangeOldUtn, reusedChangeNewTicket].map((r) => !r.ok && r.status)).toEqual([409, 409, 409]);
  });

  // admits: integration: mandate route check runs in commitChange before any seat reservation or rail call.
  test("refuses changeTicketRpc when mandate allowed CRS route mismatches the ticket route", async () => {
    const { twins, ledger, ports } = open();
    await ledger.issueTicket(sale("MRC000001"), ports);
    const baseMandate = changeOf("MRC000001", "MRC000002").mandate;
    const wrongOrigin = await ledger.changeTicketRpc(
      changeOf("MRC000001", "MRC000002", { mandate: { ...baseMandate, allowedOriginCrs: "KGX" } }),
    );
    const wrongDest = await ledger.changeTicketRpc(
      changeOf("MRC000001", "MRC000003", { mandate: { ...baseMandate, allowedDestinationCrs: "SWA" } }),
    );
    expect([wrongOrigin, wrongDest].map((r) => !r.ok && r.status)).toEqual([403, 403]);
    expect([wrongOrigin, wrongDest].map(reason)).toEqual([
      "CRS route does not match verified mandate predicate",
      "CRS route does not match verified mandate predicate",
    ]);
    expect(liveHolds(twins)).toEqual(["hold-MRC000001"]);
  });

  // admits: integration: after a crash leaves a pending ticket_issue key, retrying with a different UTN, hold, or fare must fail closed with 409.
  test("refuses retrying a pending ticket_issue reconcile key with a mismatched UTN, hold, or fare", async () => {
    const { twins, harness, ledger, ports } = open();
    // Initialize SQLite schema by issuing an unrelated ticket first.
    await ledger.issueTicket(sale("PND000000"), ports);
    const original = sale("PND000001");
    const payload = JSON.stringify({
      utn: "ZZPND000001",
      originCrs: "PAD",
      destinationCrs: "CDF",
      holdId: "hold-PND000001",
      farePence: 6020,
    });
    harness.sqliteDb
      .prepare("INSERT INTO tis_reconcile_keys VALUES ('sale-PND000001', 'ticket_issue', 6020, 'pending', ?, 0)")
      .all(payload);

    const wrongUtn = await ledger.issueTicketRpc(
      sale("PND000002", { reconcileKey: "sale-PND000001", seatReservation: original.quote.seatReservation! }),
    );
    const wrongHold = await ledger.issueTicketRpc(
      sale("PND000001", { seatReservation: { holdId: "hold-DIFFERENT", trainKey: TRAIN, seats: 1 } }),
    );
    const wrongFare = await ledger.issueTicketRpc(
      sale("PND000001", { legs: [{ ...original.quote.legs[0]!, farePence: 7020 }] }),
    );
    for (const reply of [wrongUtn, wrongHold, wrongFare]) {
      expect(reply).toMatchObject({ ok: false, status: 409, code: "conflict", fields: { reason: "reconcile_key_reused" } });
    }
    expect(liveHolds(twins)).toEqual(["hold-PND000000"]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 1 });
  });
});
