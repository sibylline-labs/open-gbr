import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { Effect, Layer } from "effect";
import { orderPickupHash } from "../../../packages/rail-core/src/index.ts";
import { createRailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import type { ChangeTicketRequest, IssueTicketRequest } from "../src/contract.ts";
import { makeTestSignerTisPortsLayer } from "../src/eticket.ts";
import { Rars2Port, type TisPorts } from "../src/ports.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { attestTicketRequest, OPEN_GBR_DEFAULT_ORG_ID, TisEntrypoint, TisLedger } = await import("../src/index.ts");

const ENV = { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv;

beforeAll(() => void setSystemTime(new Date("2027-01-12T09:00:00Z")));
afterAll(() => void setSystemTime());

function open(seats = 8) {
  const twins = createRailTwinSuite({ defaultRars2Capacity: seats });
  const harness = HeraTest.makeTestTenantDoHarness(TisLedger, { orgId: OPEN_GBR_DEFAULT_ORG_ID, env: ENV });
  const ledger = harness.instance;
  const rows = (sql: string) => harness.sqliteDb.prepare(sql).all().map((row) => ({ ...(row as object) }));
  const at = async (key: string): Promise<string> => {
    const reply = await ledger.orderStatusRpc(key);
    return reply.ok ? reply.value.status : reply.code;
  };
  return {
    twins,
    harness,
    ledger,
    rows,
    at,
    ports: makeTestSignerTisPortsLayer(twins),
    history: (key: string) =>
      rows(`SELECT actor || ':' || from_status || '>' || to_status || ':' || action AS step FROM tis_recovery_audit
            WHERE reconcile_key = '${key}' ORDER BY seq`).map((row) => Reflect.get(row, "step")),
    /** Each company's and the passenger's balance, which a refunded order leaves at nothing. */
    balances: () =>
      rows(`SELECT account, SUM(CASE side WHEN 'debit' THEN amount_pence ELSE -amount_pence END) AS pence
            FROM tis_lennon_journal GROUP BY account ORDER BY account`),
  };
}

const route = { allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" };
const sale = (id: string, train = "GW:1"): IssueTicketRequest => ({
  quote: {
    reconcileKey: `sale-${id}`,
    sequence9: id,
    couponType: "single",
    validDate: "2027-01-20",
    fulfilmentMethod: "tod",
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
    seatReservation: { holdId: `hold-${id}`, trainKey: train, seats: 1 },
  },
  mandate: { mandateId: "m-sale", maxPence: 20_000, ...route },
});
const SECRET = "a-secret-that-only-the-buyer-can-work-out";
const forBuyer = async (order: IssueTicketRequest): Promise<IssueTicketRequest> => ({
  ...order,
  quote: { ...order.quote, pickupHash: await orderPickupHash(SECRET) },
});
const changeOf = (from: string, to: string): ChangeTicketRequest => ({
  utn: `ZZ${from}`,
  quote: { ...sale(to).quote, reconcileKey: `change-${to}` },
  circumstance: "passenger_choice",
  departed: false,
  mandate: { mandateId: "m-change", maxPence: 20_000, ticketUtn: `ZZ${from}`, ...route },
});

/** The rail takes the seat, and its answer never comes back before the object is gone. */
const cutOff = (ports: Layer.Layer<TisPorts>): Layer.Layer<TisPorts> =>
  Layer.merge(
    ports,
    Layer.effect(
      Rars2Port,
      Effect.map(Rars2Port, (rail) =>
        Rars2Port.of({ ...rail, reserveSeat: (input) => Effect.andThen(rail.reserveSeat(input), Effect.never) }),
      ),
    ).pipe(Layer.provide(ports)),
  );
/** What a restart leaves: the same storage, and nothing in memory. */
const restart = (ledger: InstanceType<typeof TisLedger>, ports: Layer.Layer<TisPorts>) => {
  (Reflect.get(ledger, "inFlight") as Set<string>).clear();
  Reflect.set(ledger, "defaultPortsLayer", ports);
};

const resolve = (key: string, action: "safe_retry" | "agreed_refund", note = "Checked with the railway") => ({
  reconcileKey: key,
  action,
  note,
});

/** Takes one order through all three attempts and into review. */
async function inReview(shop: ReturnType<typeof open>, id: string) {
  shop.twins.tod.setFault({ transientUnavailable: true });
  await expect(shop.ledger.issueTicket(sale(id), shop.ports)).rejects.toMatchObject({ code: "order_reconciling" });
  for (const wait of ["5 seconds", "30 seconds", "120 seconds"] as const) await shop.harness.triggerAlarm(wait);
  expect(await shop.at(`sale-${id}`)).toBe("needs_review");
  return `sale-${id}`;
}

describe("the alarm", () => {
  // admits: integration: the rail, the alarm and the commit have to agree that one order made one ticket.
  test("finishes an order the rail timed out on, and a repeat in between buys nothing", async () => {
    const { twins, harness, ledger, ports, at, history } = open();
    const ask = sale("ALM000001");
    const key = ask.quote.reconcileKey;
    await ledger.issueTicket(ask, ports);

    const unclear = sale("ALM000002");
    twins.tod.failNextCall("transient_unavailable");
    const told = { ok: false, status: 409, code: "order_reconciling", fields: { status: "reconciling" } };
    expect(await ledger.issueTicketRpc(unclear)).toMatchObject(told);
    expect(await ledger.issueTicketRpc(unclear)).toMatchObject(told);
    await harness.triggerAlarm("4 seconds");
    expect(await at("sale-ALM000002")).toBe("reconciling");
    await harness.triggerAlarm("1 second");

    const status = await ledger.orderStatusRpc("sale-ALM000002");
    expect(status).toMatchObject({ ok: true, value: { status: "issued" } });
    expect(twins.rars2.allocatedSeats("GW:1")).toBe(2);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 2, totalDebitPence: 12_040, balanced: true });
    expect(history("sale-ALM000002")).toEqual(["ledger:pending>reconciling:rail_unclear", "ledger:reconciling>issued:retry"]);
    expect(history(key)).toEqual(["ledger:pending>issued:issue"]);
  });

  // admits: integration: only a lost object leaves a key with nobody working on it, and the seat is already taken at the rail.
  test("finds a sale and a change that were cut off, and finishes both once", async () => {
    const { twins, harness, ledger, ports, at, history } = open();
    await ledger.issueTicket(sale("CUT000001"), ports);
    // These outlive the test, as a request to a dead object does not.
    ledger.issueTicket(sale("CUT000002"), cutOff(ports)).catch(() => undefined);
    ledger.changeTicket(changeOf("CUT000001", "CUT000003"), cutOff(ports)).catch(() => undefined);
    await Bun.sleep(5);
    // While the first attempt still runs, the alarm leaves it alone.
    await harness.triggerAlarm("5 seconds");
    expect([await at("sale-CUT000002"), await at("change-CUT000003")]).toEqual(["pending", "pending"]);

    restart(ledger, ports);
    await harness.triggerAlarm("5 seconds");
    expect([await at("sale-CUT000002"), await at("change-CUT000003")]).toEqual(["issued", "issued"]);
    expect(history("sale-CUT000002")).toEqual(["ledger:pending>reconciling:cut_off", "ledger:reconciling>issued:retry"]);
    expect(await ledger.changeTicket(changeOf("CUT000001", "CUT000003"), ports)).toMatchObject({ duplicate: true });
    await harness.triggerAlarm();
    expect(twins.rars2.activeHolds().map(({ holdId }) => holdId)).toEqual(["hold-CUT000002", "hold-CUT000003"]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 3, balanced: true });
  });

  // admits: integration: an attempt is counted before it runs, which shows only from inside one.
  test("gives up after three attempts, and an attempt that kills the object is one of them", async () => {
    const { twins, harness, ledger, ports, at, rows, history } = open();
    const counted: unknown[] = [];
    const { lookupCtr } = twins.tod;
    Object.assign(twins.tod, {
      lookupCtr: (key: string) => {
        counted.push(...rows("SELECT attempt_count AS n FROM tis_recovery_cases").map((row) => Reflect.get(row, "n")));
        return lookupCtr(key);
      },
    });
    twins.tod.setFault({ transientUnavailable: true });
    await expect(ledger.issueTicket(sale("TRY000001"), ports)).rejects.toMatchObject({ code: "order_reconciling" });
    const seen: string[] = [];
    for (const wait of ["5 seconds", "29 seconds", "1 second", "119 seconds", "1 second"] as const) {
      await harness.triggerAlarm(wait);
      seen.push(`${counted.length}:${await at("sale-TRY000001")}`);
    }
    expect(seen).toEqual(["1:reconciling", "1:reconciling", "2:reconciling", "2:reconciling", "3:needs_review"]);
    expect(counted).toEqual([1, 2, 3]);
    expect(history("sale-TRY000001").at(-1)).toBe("ledger:reconciling>needs_review:retries_exhausted");
    expect(harness.inspectOutbox().map(({ type }) => type)).toContain("tis.order.needs_review@1");
    expect(await ledger.issueTicketRpc(sale("TRY000001"))).toMatchObject({ ok: false, status: 409, fields: { status: "needs_review" } });

    // As a restart during the third attempt leaves it.
    await expect(ledger.issueTicket(sale("TRY000002"), ports)).rejects.toMatchObject({ code: "order_reconciling" });
    harness.sqliteDb.exec("UPDATE tis_recovery_cases SET attempt_count = 3 WHERE reconcile_key = 'sale-TRY000002'");
    twins.tod.resetFaults();
    await harness.triggerAlarm("5 seconds");
    expect([await at("sale-TRY000002"), counted.length]).toEqual(["needs_review", 3]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 0, totalDebitPence: 0 });
  });

  // admits: integration: the rail says no to the sale and then will not take the seat back, and a retry must not lose its own seat to the clean-up.
  test("gives back what a refused order took, as soon as the rail will have it", async () => {
    const { twins, harness, ledger, ports, at, rows } = open();
    const ask = sale("REF000001");
    const { issueCtr } = twins.tod;
    Object.assign(twins.tod, { issueCtr: () => ({ ok: false, code: "channel_revoked", retryable: false, message: "" }) });
    const { release } = twins.rars2;
    Object.assign(twins.rars2, { release: () => ({ ok: false, code: "rars2_unavailable", retryable: true, message: "" }) });
    await expect(ledger.issueTicket(ask, ports)).rejects.toMatchObject({ reasonCode: "channel_revoked" });
    expect([await at("sale-REF000001"), twins.rars2.activeHolds().length]).toEqual(["refused", 1]);
    await expect(ledger.issueTicket(ask, ports)).rejects.toMatchObject({ reason: "previous_attempt_closing" });

    Object.assign(twins.rars2, { release });
    Object.assign(twins.tod, { issueCtr });
    await harness.triggerAlarm("60 seconds");
    expect(twins.rars2.activeHolds()).toEqual([]);
    expect(rows("SELECT payload_json, next_retry_at_ms FROM tis_recovery_cases")).toEqual([{ payload_json: null, next_retry_at_ms: null }]);
    await ledger.issueTicket(ask, ports);
    await harness.triggerAlarm("60 seconds");
    expect([await at("sale-REF000001"), twins.rars2.activeHolds().length]).toEqual(["issued", 1]);
  });
});

describe("an operator", () => {
  // admits: integration: the retry runs the whole sale again under the stored Mandate, and a second one must find it done.
  test("retries an order in review until the rail answers, and once only", async () => {
    const shop = open();
    const { twins, ledger, at, history } = shop;
    const key = await inReview(shop, "OPR000001");
    expect(await ledger.recoveryQueueRpc()).toMatchObject({
      ok: true,
      value: {
        waiting: 1,
        orders: [{ reconcileKey: key, kind: "ticket_issue", attempts: 3, lastErrorCode: "tod_unavailable", amountPence: 6020, originCrs: "PAD", destinationCrs: "CDF", travelDate: "2027-01-20" }],
      },
    });
    expect(await ledger.resolveOrderRpc(resolve(key, "safe_retry"))).toMatchObject({ ok: false, status: 503, code: "order_retry_failed" });
    expect(await at(key)).toBe("needs_review");

    twins.tod.resetFaults();
    const both = await Promise.all([1, 2].map(() => ledger.resolveOrderRpc(resolve(key, "safe_retry"))));
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await ledger.resolveOrderRpc(resolve(key, "safe_retry"))).toEqual({
      ok: true,
      value: { reconcileKey: key, status: "resolved_retry", utn: "ZZOPR000001", duplicate: true },
    });
    expect(await ledger.resolveOrderRpc(resolve(key, "agreed_refund"))).toMatchObject({ ok: false, code: "order_not_in_review" });
    expect(history(key).slice(-2)).toEqual(["operator:needs_review>needs_review:safe_retry", "operator:needs_review>resolved_retry:safe_retry"]);
    expect(await ledger.getLedgerSummary()).toMatchObject({ ticketCount: 1, totalDebitPence: 6020 });
    expect(await ledger.recoveryQueueRpc()).toEqual({ ok: true, value: { waiting: 0, orders: [] } });
  });

  // admits: integration: the refund has to balance across the journal, free the seat at the rail and close the key to the same request.
  test("refunds an order in review to nothing owed, and the key never buys again", async () => {
    const shop = open();
    const { twins, harness, ledger, ports, at, balances, rows } = shop;
    const key = await inReview(shop, "RFD000001");
    expect(await ledger.resolveOrderRpc(resolve(key, "agreed_refund"))).toEqual({
      ok: true,
      value: { reconcileKey: key, status: "resolved_refund", utn: null, duplicate: false },
    });
    expect(balances()).toEqual(["passenger:cash", "toc:GW:revenue", "toc:XC:revenue"].map((account) => ({ account, pence: 0 })));
    const { tocSummaries, ...summary } = await ledger.getLedgerSummary();
    expect(summary).toMatchObject({ ticketCount: 0, totalDebitPence: 12_040, balanced: true });
    expect(tocSummaries.map(({ netSettlementPence }) => netSettlementPence)).toEqual([0, 0]);
    expect(await ledger.resolveOrderRpc(resolve(key, "agreed_refund"))).toMatchObject({ ok: true, value: { duplicate: true } });
    expect(rows("SELECT COUNT(*) AS lines FROM tis_lennon_journal")).toEqual([{ lines: 6 }]);

    twins.tod.resetFaults();
    await harness.triggerAlarm("1 second");
    expect(twins.rars2.activeHolds()).toEqual([]);
    expect(rows("SELECT payload_json FROM tis_recovery_cases")).toEqual([{ payload_json: null }]);
    expect(await ledger.issueTicketRpc(sale("RFD000001"))).toMatchObject({ ok: false, status: 409, code: "order_refunded" });
    await expect(ledger.issueTicket(sale("RFD000001"), ports)).rejects.toThrow();
    expect([await at(key), await ledger.getLedgerSummary()]).toMatchObject(["resolved_refund", { ticketCount: 0 }]);
  });

  // admits: integration: both decisions read the order before either one writes.
  test("cannot both retry and refund one order", async () => {
    const shop = open();
    const key = await inReview(shop, "RAC000001");
    shop.twins.tod.resetFaults();
    const ends = await Promise.all([
      shop.ledger.resolveOrderRpc(resolve(key, "safe_retry")),
      shop.ledger.resolveOrderRpc(resolve(key, "agreed_refund")),
    ]);
    expect(ends.filter(({ ok }) => ok)).toHaveLength(1);
    const { ticketCount } = await shop.ledger.getLedgerSummary();
    expect([ticketCount, await shop.at(key)]).toEqual(ends[0]!.ok ? [1, "resolved_retry"] : [0, "resolved_refund"]);
  });

  // admits: integration: refunding a change must leave the ticket that it was meant to replace.
  test("refunds a change and leaves the passenger the ticket they had", async () => {
    const shop = open();
    const { twins, harness, ledger, ports, at, balances } = shop;
    await ledger.issueTicket(sale("CHG000001"), ports);
    const before = balances();
    twins.tod.setFault({ transientUnavailable: true });
    await expect(ledger.changeTicket(changeOf("CHG000001", "CHG000002"), ports)).rejects.toMatchObject({ code: "order_reconciling" });
    for (const wait of ["5 seconds", "30 seconds", "120 seconds"] as const) await harness.triggerAlarm(wait);
    expect(await ledger.resolveOrderRpc(resolve("change-CHG000002", "agreed_refund"))).toMatchObject({ ok: true });
    twins.tod.resetFaults();
    await harness.triggerAlarm("1 second");
    expect(balances().filter(({ pence }: { pence?: number }) => pence !== 0)).toEqual(before);
    expect(await ledger.isTicketVoidRpc("ZZCHG000001")).toEqual({ ok: true, value: false });
    expect(twins.rars2.activeHolds().map(({ holdId }) => holdId)).toEqual(["hold-CHG000001"]);
    expect(await at("change-CHG000002")).toBe("resolved_refund");
  });

  // admits: integration: the stored request says the old train had not left, and only the day can say that it since has.
  test("will not retry an order once its day has come, and can still refund it", async () => {
    const shop = open();
    const { twins, harness, ledger, ports, at } = shop;
    const sold = await inReview(shop, "DAY000001");
    twins.tod.resetFaults();
    await ledger.issueTicket(sale("DAY000002"), ports);
    twins.tod.setFault({ transientUnavailable: true });
    await expect(ledger.changeTicket(changeOf("DAY000002", "DAY000003"), ports)).rejects.toMatchObject({ code: "order_reconciling" });
    for (const wait of ["5 seconds", "30 seconds", "120 seconds"] as const) await harness.triggerAlarm(wait);
    twins.tod.resetFaults();
    const late = { ok: false, status: 409, code: "order_too_late" };
    try {
      // On the day itself the passenger may have used the old ticket, and a new sale is still good.
      setSystemTime(new Date("2027-01-20T12:00:00Z"));
      expect(await ledger.resolveOrderRpc(resolve("change-DAY000003", "safe_retry"))).toMatchObject(late);
      setSystemTime(new Date("2027-01-21T12:00:00Z"));
      expect(await ledger.resolveOrderRpc(resolve(sold, "safe_retry"))).toMatchObject(late);
      expect(await at(sold)).toBe("needs_review");
      expect(await ledger.resolveOrderRpc(resolve(sold, "agreed_refund"))).toMatchObject({ ok: true });
    } finally {
      setSystemTime(new Date("2027-01-12T09:00:00Z"));
    }
  });

  // admits: integration: an order whose rail never answers holds its own lock, and every other order waits behind it.
  test(
    "gives up waiting for a rail that never answers, and tries the order again",
    async () => {
      const shop = open();
      const { ledger, ports, harness, at } = shop;
      await expect(ledger.issueTicket(sale("HNG000001"), cutOff(ports))).rejects.toMatchObject({ code: "order_reconciling" });
      restart(ledger, ports);
      await harness.triggerAlarm("5 seconds");
      expect(await at("sale-HNG000001")).toBe("issued");
    },
    15_000,
  );

  // admits: boundary-io: the request arrives over RPC, so no type can say the gateway signed it or what it holds.
  test("is believed only when the gateway signed the decision", async () => {
    const shop = open();
    const key = await inReview(shop, "SGN000001");
    const namespace = { jurisdiction: () => namespace, idFromName: (name: string) => name, get: () => shop.ledger };
    const tis = Reflect.construct(TisEntrypoint, [{}, { ...ENV, TisLedger: namespace }]) as InstanceType<typeof TisEntrypoint>;
    const org = OPEN_GBR_DEFAULT_ORG_ID;
    const sign = (request: ReturnType<typeof resolve>) =>
      Effect.runPromise(attestTicketRequest(ENV.TIS_ATTESTATION_KEY, "recovery", org, request));
    const signed = await sign(resolve(key, "agreed_refund"));
    for (const forged of [{ ...signed, action: "safe_retry" }, { ...signed, note: "other" }]) {
      expect(await tis.resolveOrder(org, forged as never)).toMatchObject({ ok: false, status: 403 });
    }
    // Not the shape of a signed decision at all.
    for (const unsigned of [resolve(key, "agreed_refund"), null]) {
      expect(await tis.resolveOrder(org, unsigned as never)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await tis.resolveOrder(HeraTest.SAMPLE_IDS.orgId, signed)).toMatchObject({ ok: false, status: 403 });
    for (const odd of [resolve(key, "agreed_refund", " "), resolve(key, "agreed_refund", "x".repeat(501)), resolve(key, "erase" as never)]) {
      expect(await tis.resolveOrder(org, await sign(odd))).toMatchObject({ ok: false, status: 400 });
    }
    expect(await tis.resolveOrder(org, await sign(resolve("sale-none", "safe_retry")))).toMatchObject({ ok: false, status: 404, code: "order_not_found" });
    expect(await shop.at(key)).toBe("needs_review");
    expect(await tis.resolveOrder(org, signed)).toMatchObject({ ok: true });
  });
});

// admits: boundary-io: only SQLite can refuse a write that does not go through this code.
test("the history of an order cannot be changed, replaced or deleted", async () => {
  const { harness, ledger, ports, rows } = open();
  await ledger.issueTicket(sale("AUD000001"), ports);
  const before = rows("SELECT * FROM tis_recovery_audit");
  expect(before).toHaveLength(1);
  for (const write of [
    "UPDATE tis_recovery_audit SET note = 'x'",
    "DELETE FROM tis_recovery_audit",
    "INSERT OR REPLACE INTO tis_recovery_audit SELECT seq, reconcile_key, 'operator', from_status, to_status, action, note, created_at FROM tis_recovery_audit",
  ]) {
    expect(() => harness.sqliteDb.exec(write)).toThrow("append-only");
  }
  expect(rows("SELECT * FROM tis_recovery_audit")).toEqual(before);
});

// admits: integration: claims and refunds share the key table, and some of their keys can be worked out by anyone.
test("tells of sales and changes only", async () => {
  const { ledger, ports, at } = open();
  expect(await at("sale-KND000001")).toBe("order_not_found");
  const bought = await forBuyer(sale("KND000001"));
  await ledger.issueTicket(bought, ports);
  await ledger.claimDelayRepay({ claimReconcileKey: "dr-1", utn: "ZZKND000001", legIndex: 0, delayMinutes: 20, delayedToc: "GW", mandate: { mandateId: "m", maxPence: 9_000, ...route } });
  const refund = { refundReconcileKey: "rf-1", utn: "ZZKND000001", circumstance: "disruption", mandate: { mandateId: "m", maxPence: 9_000, ticketUtn: "ZZKND000001" } } as const;
  await ledger.refundTicket(refund);
  expect([await at("dr-1"), await at("rf-1")]).toEqual(["order_not_found", "order_not_found"]);
  // A ticket that is no longer good is not handed out again.
  expect(await ledger.collectOrderRpc({ reconcileKey: "sale-KND000001", pickupSecret: SECRET })).toMatchObject({ ok: true, value: { status: "issued", ticket: null } });
});

// admits: integration: the key that the nightly accounts print has to be worthless to whoever reads them, and only the real export prints it.
test("gives a ticket to the buyer's secret, and nothing of it to a key read from the accounts", async () => {
  const { ledger, ports, twins, harness } = open();
  const clean = await ledger.issueTicket(await forBuyer(sale("PCK000001")), ports);
  await ledger.issueTicket(sale("PCK000002"), ports);
  const nightly = await ledger.exportNightlyLennon(
    { batchId: "b", reconcileKey: "night", businessDate: "2027-01-12", mandate: { mandateId: "m", maxPence: 50_000, ...route } },
    ports,
  );
  const key = /^TXN\|(sale-PCK000001):/m.exec(nightly.records.join("\n"))?.[1] ?? "";
  const status = await ledger.orderStatusRpc(key);
  expect(status.ok && Object.keys(status.value).toSorted()).toEqual(["reconcileKey", "status", "updatedAt"]);

  const collect = (reconcileKey: string, pickupSecret: string) => ledger.collectOrderRpc({ reconcileKey, pickupSecret });
  const ticket = { utn: clean.utn, barcode233: clean.barcode.payload, totalPence: 6020 };
  expect(await collect(key, SECRET)).toMatchObject({ ok: true, value: { status: "issued", ticket } });
  // The stored hash does not open it, nor does another order's secret, nor is an order without one open to all.
  for (const [asked, secret] of [[key, key], [key, await orderPickupHash(SECRET)], ["sale-PCK000002", SECRET], ["sale-PCK000002", ""], ["sale-none", SECRET]] as const) {
    expect(await collect(asked, secret)).toMatchObject({ ok: false, code: "order_not_found" });
  }

  // An order that the alarm finishes is collected with the secret it was placed with. Meanwhile only its buyer is told to wait.
  twins.tod.failNextCall("transient_unavailable");
  const open3 = await forBuyer(sale("PCK000003"));
  expect(await ledger.issueTicketRpc(open3)).toMatchObject({ ok: false, code: "order_reconciling" });
  expect(await ledger.issueTicketRpc(open3)).toMatchObject({ ok: false, code: "order_reconciling" });
  expect(await ledger.issueTicketRpc(sale("PCK000003"))).toMatchObject({ ok: false, code: "conflict" });
  expect(await collect("sale-PCK000003", SECRET)).toMatchObject({ ok: true, value: { status: "reconciling", ticket: null } });
  await harness.triggerAlarm("5 seconds");
  expect(await collect("sale-PCK000003", SECRET)).toMatchObject({ ok: true, value: { status: "issued", ticket: { utn: "ZZPCK000003" } } });
});
