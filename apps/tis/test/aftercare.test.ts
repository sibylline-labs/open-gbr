import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { Effect, Layer } from "effect";
import { createRailTwinSuite, type RailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import type { ChangeTicketRequest, QuotedTicketInput, RefundTicketRequest } from "../src/contract.ts";
import { makeTestSignerTisPortsLayer } from "../src/eticket.ts";
import { Rars2Port, type TisPorts } from "../src/ports.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { TenantDurableObject } = await import("@sibylline-labs/hera");
const { attestTicketRequest, OPEN_GBR_DEFAULT_ORG_ID, TIS_LEDGER_MIGRATIONS, TisEntrypoint, TisLedger } = await import("../src/index.ts");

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
  test("keeps the old ticket when the train is full or the signer is down, and a retry goes through", async () => {
    const { twins, ledger, ports } = open({ seats: 1 });
    await ledger.issueTicket(sale("CHG000003"), ports);
    await expect(ledger.changeTicket(changeOf("CHG000003", "CHG000004"), ports)).rejects.toThrow();
    expect(liveHolds(twins)).toEqual(["hold-CHG000003"]);

    const otherTrain = quote("CHG000005", { reconcileKey: "change-5", fulfilmentMethod: "tod", seatReservation: { holdId: "hold-CHG000005", trainKey: "other", seats: 1 } });
    const ask = changeOf("CHG000003", "CHG000005", { quote: otherTrain });
    twins.tod.failNextCall("transient_unavailable");
    await expect(ledger.changeTicket(ask, ports)).rejects.toThrow();
    expect(liveHolds(twins)).toEqual(["hold-CHG000003"]);
    expect(await ledger.isTicketVoidRpc("ZZCHG000003")).toEqual({ ok: true, value: false });

    twins.rars2.failNextCall("timeout_after_mutation");
    twins.tod.failNextCall("timeout_after_mutation");
    expect(await ledger.changeTicket(ask, ports)).toMatchObject({ duplicate: false, ticket: { utn: "ZZCHG000005" } });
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
    const sold = await tis.issue(OPEN_GBR_DEFAULT_ORG_ID, sale("ENT000001"));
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
    const foreign = await Effect.runPromise(attestTicketRequest("another-key", "refund", org, refund));
    const refused = await Promise.all([
      tis.refund(org, refund as never),
      tis.refund(org, { ...signed, attestation: "" }),
      tis.refund(org, foreign),
      tis.refund(org, { ...signed, mandate: { ...signed.mandate, maxPence: 99_999 } }),
      tis.refund(org, { ...signed, circumstance: "disruption" }),
      tis.refund(org, signedChange as never),
      tis.change(org, change as never),
      tis.change(org, { ...signedChange, departed: true }),
    ]);
    expect(refused.map((reply) => !reply.ok && reply.status)).toEqual(Array(8).fill(403));
    expect(await entry({}).refund(org, signed)).toMatchObject({ ok: false, status: 503, code: "secret_unconfigured" });

    // Past the check, this environment has no ledger. Field order does not matter.
    const reordered = { attestation: signed.attestation, ...Object.fromEntries(Object.entries(refund).toReversed()) };
    expect(await tis.refund(org, reordered as never)).toMatchObject({ ok: false, status: 503 });
    expect(await tis.change(org, signedChange)).toMatchObject({ ok: false, status: 503 });
  });

  // admits: boundary-io: the org id arrives over RPC from another Worker, so no type can say it is the one served here.
  test("refuses refunds and changes for a tenant it does not serve", async () => {
    const tis = entry(ENV);
    const stranger = HeraTest.SAMPLE_IDS.orgId;
    const replies = await Promise.all([
      tis.change(stranger, {} as never),
      tis.refund(stranger, {} as never),
      tis.quoteChange(stranger, {} as never),
      tis.quoteRefund(stranger, {} as never),
    ]);
    expect(replies.map((reply) => !reply.ok && reply.status)).toEqual([403, 403, 403, 403]);
  });
});
