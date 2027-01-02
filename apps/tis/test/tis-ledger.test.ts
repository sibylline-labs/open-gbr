import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { pence } from "../../../packages/rail-core/src/index.ts";
import { createRailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import { allocateSplitTicketRevenue, buildTicketSaleJournal } from "../src/lennon.ts";
import { makeTwinBackedTisPortsLayer } from "../src/ports.ts";
import type {
  Attested,
  ChangeTicketRequest,
  DarwinDelayEventClaimRequest,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssueTicketRequest,
  RefundTicketRequest,
} from "../src/contract.ts";
import type { TisEnv, VerifiedSpendMandate } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const {
  OPEN_GBR_DEFAULT_ORG_ID,
  TisDelayRepayEntrypoint,
  TisEntrypoint,
  TisLedger,
  attestTicketRequest,
  getTisLedgerStub,
  makeTestSignerTisPortsLayer,
  usNamespace,
} = await import("../src/index.ts");

function makeMandate(overrides?: Partial<VerifiedSpendMandate>): VerifiedSpendMandate {
  return {
    mandateId: "mnd_test_01",
    maxPence: 25_000,
    allowedOriginCrs: "PAD",
    allowedDestinationCrs: "CDF",
    ...overrides,
  };
}

const rawSale: IssueTicketRequest = {
  quote: {
    reconcileKey: "sale-shape-01",
    sequence9: "000000001",
    couponType: "single",
    validDate: "2027-01-08",
    fulfilmentMethod: "eticket",
    retailerId: "open-gbr-gateway",
    isReturnTicket: false,
    delayRepayScheme: "dr15",
    legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence: 100, ticketType: "ADV", tocShares: [{ tocCode: "GW", weight: 1 }] }],
  },
  mandate: makeMandate(),
};
const sale: Attested<IssueTicketRequest> = { ...rawSale, attestation: "unsigned" };
const rawClaim: DelayRepayClaimRequest = {
  claimReconcileKey: "claim-shape-01",
  utn: "ZZ000000001",
  legIndex: 0,
  delayMinutes: 30,
  delayedToc: "GW",
  mandate: makeMandate(),
};
const claim: Attested<DelayRepayClaimRequest> = { ...rawClaim, attestation: "unsigned" };
const rawBatch: ExportNightlyLennonRequest = {
  batchId: "batch-shape-01",
  reconcileKey: "export-shape-01",
  businessDate: "2027-01-08",
  mandate: makeMandate(),
};
const batch: Attested<ExportNightlyLennonRequest> = { ...rawBatch, attestation: "unsigned" };

const seatReservation = { holdId: "rars2:000000001", trainKey: "GW:2027-01-08:09:18:PAD-CDF", seats: 1 };
const rawDarwinClaim: DarwinDelayEventClaimRequest = {
  kind: "darwin_event",
  eventId: "fixture/shape-01",
  boardingCrs: "PAD",
  alightingCrs: "CDF",
  delayMinutes: 30,
  delayedToc: "GW",
  serviceId: "svc-1",
  scheduledDeparture: "09:18",
  observedAt: "2027-01-08T11:46:00Z",
  source: "fixture",
};
const darwinClaim: Attested<DarwinDelayEventClaimRequest> = { ...rawDarwinClaim, attestation: "unsigned" };
const ticketMandate = { mandateId: "mnd_test_01", maxPence: 25_000, ticketUtn: "ZZ000000001" };
const rawChange: ChangeTicketRequest = {
  utn: "ZZ000000001",
  circumstance: "passenger_choice",
  departed: false,
  quote: rawSale.quote,
  mandate: { ...ticketMandate, allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" },
};
const change: Attested<ChangeTicketRequest> = { ...rawChange, attestation: "unsigned" };
const rawRefund: RefundTicketRequest = {
  utn: "ZZ000000001",
  circumstance: "passenger_choice",
  refundReconcileKey: "refund-shape-01",
  mandate: ticketMandate,
};
const refund: Attested<RefundTicketRequest> = { ...rawRefund, attestation: "unsigned" };

describe("apps/tis FinancialWorker TisLedger & LENNON exporter", () => {
  // admits: algorithmic: verifies exact integer-pence conservation on multi-TOC split tickets with non-divisible prime/odd fares.
  test("multi-TOC split-ticket LENNON allocation conserves exact integer pence with zero drift", async () => {
    const result = await Effect.runPromise(
      allocateSplitTicketRevenue([
        {
          originCrs: "PAD",
          destinationCrs: "SWI",
          farePence: 100,
          ticketType: "ADV",
          tocShares: [
            { tocCode: "GW", weight: 1 },
            { tocCode: "VT", weight: 1 },
            { tocCode: "XC", weight: 1 },
          ],
        },
        {
          originCrs: "SWI",
          destinationCrs: "CDF",
          farePence: 333,
          ticketType: "ADV",
          tocShares: [
            { tocCode: "GW", weight: 2 },
            { tocCode: "XC", weight: 3 },
            { tocCode: "AW", weight: 4 },
          ],
        },
      ]),
    );

    expect(result.totalFarePence).toBe(pence(433));
    expect(result.perToc.reduce((acc, s) => acc + s.pence, 0)).toBe(433);

    const journal = await Effect.runPromise(
      buildTicketSaleJournal({
        utn: "ZZ000000001",
        reconcileKey: "sale-split-01",
        legs: [
          {
            originCrs: "PAD",
            destinationCrs: "SWI",
            farePence: 100,
            ticketType: "ADV",
            tocShares: [
              { tocCode: "GW", weight: 1 },
              { tocCode: "VT", weight: 1 },
              { tocCode: "XC", weight: 1 },
            ],
          },
          {
            originCrs: "SWI",
            destinationCrs: "CDF",
            farePence: 333,
            ticketType: "ADV",
            tocShares: [
              { tocCode: "GW", weight: 2 },
              { tocCode: "XC", weight: 3 },
              { tocCode: "AW", weight: 4 },
            ],
          },
        ],
      }),
    );

    expect(journal.totalDebitPence).toBe(pence(433));
    expect(journal.totalCreditPence).toBe(pence(433));
  });

  // admits: integration: exercises real SQLite TenantDurableObject across all 5 twin-backed Pragma ports, atomic outbox staging, and idempotent replay.
  test("TisLedger issues watermarked ticket atomically across RCS, RARS2, RSP signer & ToD and replays idempotently", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 10 });
    const portsLayer = makeTwinBackedTisPortsLayer(twins);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    // NFR-FAILCLOSED-6: read on uninitialized DO writes nothing and stays uninitialized.
    const emptySummary = await harness.instance.getLedgerSummary();
    expect(emptySummary.initialized).toBe(false);
    expect(emptySummary.ticketCount).toBe(0);
    expect(harness.instance.isInitialized()).toBe(false);

    const request = {
      quote: {
        reconcileKey: "rk-issue-001",
        sequence9: "AB12CD349",
        couponType: "single" as const,
        validDate: "2026-12-29",
        fulfilmentMethod: "tod" as const,
        retailerId: "open-gbr-ref",
        isReturnTicket: false,
        delayRepayScheme: "dr15" as const,
        legs: [
          {
            originCrs: "PAD",
            destinationCrs: "SWI",
            farePence: 2100,
            ticketType: "ADV",
            tocShares: [{ tocCode: "GW", weight: 1 }],
          },
          {
            originCrs: "SWI",
            destinationCrs: "CDF",
            farePence: 2001,
            ticketType: "ADV",
            tocShares: [
              { tocCode: "GW", weight: 2 },
              { tocCode: "AW", weight: 1 },
            ],
          },
        ],
        seatReservation: {
          holdId: "hold-001",
          trainKey: "GWR-1B24:PAD:CDF:STD",
          seats: 2,
        },
      },
      mandate: makeMandate({ maxPence: 5000 }),
    };

    const issued = await harness.instance.issueTicket(request, portsLayer);
    expect(issued.utn).toBe("ZZAB12CD349");
    expect(issued.totalPence).toBe(pence(4101));
    expect(issued.barcode.issuingSystemId).toBe("ZZ");
    expect(issued.barcode.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(issued.todCtr).toMatch(/^[A-Z2-9]{8}$/);
    expect(issued.rars2HoldId).toBe("hold-001");
    expect(twins.rars2.allocatedSeats("GWR-1B24:PAD:CDF:STD")).toBe(2);
    expect(harness.inspectOutbox().map((r) => r.type)).toEqual(["tis.ticket.issued@1"]);

    // Idempotent replay under identical reconcileKey must return the same ticket with zero duplicate side effects.
    const replay = await harness.instance.issueTicket(request, portsLayer);
    expect(replay.utn).toBe(issued.utn);
    expect(replay.todCtr).toBe(issued.todCtr);
    expect(twins.rars2.allocatedSeats("GWR-1B24:PAD:CDF:STD")).toBe(2);
    expect(harness.inspectOutbox()).toHaveLength(1);
  });

  // admits: boundary-io: proves TisLedger.drainOutbox flushes staged tis.ticket.issued@1 records to env.EVENTS and clears _hera_outbox with zero dead letters.
  test("TisLedger drains staged outbox records cleanly when EVENTS queue binding is configured", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 4 });
    const portsLayer = makeTwinBackedTisPortsLayer(twins);
    const sentBatches: Array<readonly { readonly body: unknown }[]> = [];
    const queue = {
      async sendBatch(messages: Iterable<{ readonly body: unknown }>) {
        sentBatches.push([...messages]);
      },
    } as unknown as Queue;

    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key", EVENTS: queue } as unknown as TisEnv,
    });

    await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-outbox-drain-001",
          sequence9: "OB0000001",
          couponType: "single",
          validDate: "2027-01-12",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "CDF",
              farePence: 6020,
              ticketType: "SSS",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 7000 }),
      },
      portsLayer,
    );

    expect(harness.inspectOutbox().map((r) => r.type)).toEqual(["tis.ticket.issued@1"]);
    const drained = await Effect.runPromise(harness.instance.drainOutbox());
    expect(drained.drained).toBe(1);
    expect(drained.failed).toBe(0);
    expect(drained.remaining).toBe(0);
    expect(harness.inspectOutbox()).toEqual([]);
    expect(harness.instance.getDeadLetteredOutboxRecords()).toEqual([]);
    expect(sentBatches).toHaveLength(1);
    expect(sentBatches[0]![0]?.body).toMatchObject({
      type: "tis.ticket.issued@1",
      payload: { utn: "ZZOB0000001", originCrs: "PAD", destinationCrs: "CDF", totalPence: 6020 },
    });
  });

  // admits: integration: proves fail-closed mandate enforcement, RCS revocation refusal, and that a signing outage leaves the order open with its seat.
  test("TisLedger refuses mandate/RCS violations and keeps an order open when RSP signing gives no answer", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 6 });
    const portsLayer = makeTwinBackedTisPortsLayer(twins);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    const baseQuote = {
      reconcileKey: "rk-fail-cap",
      sequence9: "111111111",
      couponType: "single" as const,
      validDate: "2026-12-29",
      fulfilmentMethod: "eticket" as const,
      retailerId: "open-gbr-ref",
      isReturnTicket: false,
      delayRepayScheme: "dr15" as const,
      legs: [
        {
          originCrs: "PAD",
          destinationCrs: "CDF",
          farePence: 9250,
          ticketType: "SVR",
          tocShares: [{ tocCode: "GW", weight: 1 }],
        },
      ],
      seatReservation: {
        holdId: "hold-rollback-1",
        trainKey: "GWR-1B25:PAD:CDF:STD",
        seats: 1,
      },
    };

    // 1. Mandate maxPence refusal leaves RARS2 untouched.
    await expect(
      harness.instance.issueTicket({ quote: baseQuote, mandate: makeMandate({ maxPence: 5000 }) }, portsLayer),
    ).rejects.toThrow();
    expect(twins.rars2.allocatedSeats("GWR-1B25:PAD:CDF:STD")).toBe(0);

    // 2. RCS channel revocation refuses before reserving seats.
    twins.rcs.failNextCall("channel_revoked");
    await expect(
      harness.instance.issueTicket(
        { quote: { ...baseQuote, reconcileKey: "rk-rcs-denied" }, mandate: makeMandate({ maxPence: 10_000 }) },
        portsLayer,
      ),
    ).rejects.toThrow();
    expect(twins.rars2.allocatedSeats("GWR-1B25:PAD:CDF:STD")).toBe(0);

    // 3. A signing outage may pass, so the order stays open with its seat and the alarm finishes it.
    twins.rspSigning.failNextCall("transient_unavailable");
    await expect(
      harness.instance.issueTicket(
        { quote: { ...baseQuote, reconcileKey: "rk-sign-down" }, mandate: makeMandate({ maxPence: 10_000 }) },
        portsLayer,
      ),
    ).rejects.toMatchObject({ code: "order_reconciling", httpStatus: 409 });
    expect(twins.rars2.getHold("hold-rollback-1")?.active).toBe(true);
    await harness.triggerAlarm("5 seconds");
    expect(await harness.instance.orderStatusRpc("rk-sign-down")).toMatchObject({ ok: true, value: { status: "issued" } });
    expect(twins.rars2.allocatedSeats("GWR-1B25:PAD:CDF:STD")).toBe(1);

    // 4. RARS2 & ToD timeout_after_mutation faults reconcile via lookup without double-allocating.
    twins.rars2.failNextCall("timeout_after_mutation");
    twins.tod.failNextCall("timeout_after_mutation");
    const recovered = await harness.instance.issueTicket(
      {
        quote: {
          ...baseQuote,
          reconcileKey: "rk-timeout-recover",
          sequence9: "222222222",
          fulfilmentMethod: "tod",
          seatReservation: {
            holdId: "hold-timeout-recover",
            trainKey: "GWR-1B25:PAD:CDF:STD",
            seats: 2,
          },
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );
    expect(recovered.rars2HoldId).toBe("hold-timeout-recover");
    expect(recovered.todCtr).toMatch(/^[A-Z2-9]{8}$/);
    expect(twins.rars2.allocatedSeats("GWR-1B25:PAD:CDF:STD")).toBe(3);
  });

  // admits: integration: proves UK Delay Repay 15/30 exact integer-pence escalation deltas, idempotent replays, and nightly LENNON timeout-after-mutation reconciliation.
  test("TisLedger Delay Repay pays incremental deltas without double payout and reconciles LENNON timeout-after-mutation", async () => {
    const twins = createRailTwinSuite();
    const portsLayer = makeTwinBackedTisPortsLayer(twins);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-dr-ticket",
          sequence9: "DR0000001",
          couponType: "single",
          validDate: "2026-12-29",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "CDF",
              farePence: 4101,
              ticketType: "SVR",
              tocShares: [
                { tocCode: "GW", weight: 3 },
                { tocCode: "AW", weight: 2 },
                { tocCode: "XC", weight: 1 },
              ],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );

    const drMandate = makeMandate({ maxPence: 5000 });

    // Below 15 min -> ineligible (0p).
    const c14 = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-14",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 14,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c14.eligible).toBe(false);
    expect(c14.deltaPence).toBe(pence(0));

    // 15 min -> 25% of 4101p rounded up to passenger's favour = 1026p.
    const c15 = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-15",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 15,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c15.eligible).toBe(true);
    expect(c15.deltaPence).toBe(pence(1026));
    expect(c15.cumulativePaidPence).toBe(pence(1026));
    expect(c15.duplicate).toBe(false);

    // Idempotent duplicate of 15 min claim.
    const c15Dup = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-15",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 15,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c15Dup.duplicate).toBe(true);
    expect(c15Dup.deltaPence).toBe(pence(1026));

    // Escalation to 30 min -> entitled 2051p, delta = 2051 - 1026 = 1025p.
    const c30 = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-30",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 30,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c30.deltaPence).toBe(pence(1025));
    expect(c30.cumulativePaidPence).toBe(pence(2051));

    // Escalation to 60 min -> entitled 4101p, delta = 2050p; reaches 100% fare cap.
    const c60 = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-60",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 60,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c60.deltaPence).toBe(pence(2050));
    expect(c60.cumulativePaidPence).toBe(pence(4101));

    // Further escalation to 120 min on single ticket -> 0p delta (hard cap at 100%).
    const c120 = await harness.instance.claimDelayRepay({
      claimReconcileKey: "dr-claim-120",
      utn: "ZZDR0000001",
      legIndex: 0,
      delayMinutes: 120,
      delayedToc: "GW",
      mandate: drMandate,
    });
    expect(c120.eligible).toBe(false);
    expect(c120.deltaPence).toBe(pence(0));
    expect(c120.cumulativePaidPence).toBe(pence(4101));

    // Inject timeout_after_mutation on LennonTwin: executePaymentRail must reconcile via findBatchByReconcileKey
    // without double-settling.
    twins.lennon.failNextCall("timeout_after_mutation");
    const exportReq = {
      batchId: "lennon-2026-12-29-01",
      reconcileKey: "rk-lennon-2026-12-29-01",
      businessDate: "2026-12-29",
      mandate: makeMandate({ maxPence: 20_000 }),
    };

    const exported = await harness.instance.exportNightlyLennon(exportReq, portsLayer);
    expect(exported.totalDebitPence).toBe(pence(8202)); // 4101p sale + 4101p Delay Repay
    expect(exported.totalCreditPence).toBe(pence(8202));
    expect(exported.totalDebitGbp).toBe("£82.02");
    expect(exported.records.at(-1)).toBe("TRL|LINES=10|DEBIT_P=8202|CREDIT_P=8202|BALANCED=TRUE");
    expect(twins.lennon.settledBatches()).toHaveLength(1);
    expect(twins.lennon.totalDebitPence()).toBe(8202);
    expect(twins.lennon.totalCreditPence()).toBe(8202);

    // Replaying the same nightly export reconcileKey returns the already-settled batch idempotently.
    const replayExport = await harness.instance.exportNightlyLennon(exportReq, portsLayer);
    expect(replayExport.externalRef).toBe(exported.externalRef);
    expect(twins.lennon.settledBatches()).toHaveLength(1);

    const summary = await harness.instance.getLedgerSummary();
    expect(summary.initialized).toBe(true);
    expect(summary.ticketCount).toBe(1);
    expect(summary.claimCount).toBe(3);
    expect(summary.settledBatchCount).toBe(1);
    expect(summary.balanced).toBe(true);
    expect(summary.totalDebitPence).toBe(8202);
    expect(summary.totalCreditPence).toBe(8202);
  });

  // admits: boundary-io: proves getTisLedgerStub pins US jurisdiction via usNamespace(...) and derives org:<OrgId> DO name.
  test("getTisLedgerStub pins US jurisdiction via usNamespace and org prefix", () => {
    const calls: string[] = [];
    const fakeStub = { id: "stub" } as unknown as DurableObjectStub<InstanceType<typeof TisLedger>>;
    const fakeNs = {
      jurisdiction(j: string) {
        calls.push(`jurisdiction:${j}`);
        return this;
      },
      idFromName(name: string) {
        calls.push(`idFromName:${name}`);
        return name as unknown as DurableObjectId;
      },
      get() {
        calls.push("get");
        return fakeStub;
      },
    } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;

    const stub = getTisLedgerStub(
      { TIS_ATTESTATION_KEY: "test", TisLedger: fakeNs },
      HeraTest.SAMPLE_IDS.orgId,
    );
    expect(stub).toBe(fakeStub);
    expect(calls).toEqual([
      "jurisdiction:us",
      `idFromName:org:${HeraTest.SAMPLE_IDS.orgId}`,
      "get",
    ]);
  });

  // admits: integration: proves TisEntrypoint.issue + fulfilEticket + verifyEticket and TisDelayRepayEntrypoint.delayRepay run over RPC against TisLedger DO with idempotent eventId dedupe.
  test("TisEntrypoint and TisDelayRepayEntrypoint issue, fulfil, verify, and settle Darwin Delay Repay idempotently", async () => {
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: OPEN_GBR_DEFAULT_ORG_ID,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });
    const fakeNs = {
      jurisdiction() {
        return this;
      },
      idFromName(name: string) {
        return name as unknown as DurableObjectId;
      },
      get() {
        return harness.instance as unknown as DurableObjectStub<InstanceType<typeof TisLedger>>;
      },
    } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;

    const tisEnv: TisEnv = { TIS_ATTESTATION_KEY: "test-attestation-key", TisLedger: fakeNs };
    const tisEntrypoint = Reflect.construct(TisEntrypoint, [{}, tisEnv]) as InstanceType<typeof TisEntrypoint>;
    const drEntrypoint = Reflect.construct(TisDelayRepayEntrypoint, [{}, tisEnv]) as InstanceType<
      typeof TisDelayRepayEntrypoint
    >;

    // Uninitialized DO handles Darwin delay event without initializing or writing.
    const emptyEvent = await Effect.runPromise(
      attestTicketRequest(tisEnv.TIS_ATTESTATION_KEY, "delayRepay", OPEN_GBR_DEFAULT_ORG_ID, {
        kind: "darwin_event",
        eventId: "fixture/2027-01-12/PAD/svc-1/30",
        boardingCrs: "PAD",
        alightingCrs: "CDF",
        delayMinutes: 35,
        delayedToc: "GW",
        serviceId: "svc-1",
        scheduledDeparture: "09:18",
        observedAt: "2027-01-12T11:42:00Z",
        source: "fixture",
      }),
    );
    const emptyBatch = await drEntrypoint.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, emptyEvent);
    expect(emptyBatch.ok).toBe(true);
    if (!emptyBatch.ok) return;
    expect(emptyBatch.value.matchedTickets).toBe(0);
    expect(harness.instance.isInitialized()).toBe(false);

    // Issue real ticket via TisEntrypoint.issue (no Effect Layer passed over RPC).
    const signedIssue = await Effect.runPromise(
      attestTicketRequest(tisEnv.TIS_ATTESTATION_KEY, "issue", OPEN_GBR_DEFAULT_ORG_ID, {
        quote: {
          reconcileKey: "rk-rpc-e2e-01",
          sequence9: "RPC000001",
          couponType: "single",
          validDate: "2027-01-12",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "SWI",
              farePence: 8790,
              ticketType: "SDS",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
            {
              originCrs: "SWI",
              destinationCrs: "CDF",
              farePence: 2410,
              ticketType: "SSS",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 12_000 }),
      }),
    );
    const issued = await tisEntrypoint.issue(OPEN_GBR_DEFAULT_ORG_ID, signedIssue);
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.value.utn).toBe("ZZRPC000001");
    expect(issued.value.barcode.payload).toHaveLength(233);

    const fulfilled = await tisEntrypoint.fulfilEticket({
      barcode233: issued.value.barcode.payload,
      originCrs: "PAD",
      destinationCrs: "CDF",
    });
    expect(fulfilled.ok).toBe(true);
    if (!fulfilled.ok) return;
    expect(fulfilled.value.barcode233).toBe(issued.value.barcode.payload);
    expect(fulfilled.value.pdf.byteLength).toBeGreaterThan(1000);
    expect(fulfilled.value.pkpass.byteLength).toBeGreaterThan(500);

    const verified = await tisEntrypoint.verifyEticket(issued.value.barcode.payload);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.value.utn).toBe("ZZRPC000001");

    // Darwin Delay Repay 30m band settles 50% of 11200p = 5600p once, and replays idempotently.
    const drEvent = await Effect.runPromise(
      attestTicketRequest(tisEnv.TIS_ATTESTATION_KEY, "delayRepay", OPEN_GBR_DEFAULT_ORG_ID, {
        kind: "darwin_event" as const,
        eventId: "fixture/2027-01-12/PAD/svc-1/30",
        boardingCrs: "PAD",
        alightingCrs: "CDF",
        delayMinutes: 39,
        delayedToc: "GW",
        serviceId: "svc-1",
        scheduledDeparture: "09:18",
        observedAt: "2027-01-12T11:46:00Z",
        source: "fixture" as const,
      }),
    );
    const firstBatch = await drEntrypoint.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, drEvent);
    expect(firstBatch.ok).toBe(true);
    if (!firstBatch.ok) return;
    expect(firstBatch.value.matchedTickets).toBe(1);
    expect(firstBatch.value.settledCount).toBe(1);
    expect(firstBatch.value.duplicateCount).toBe(0);
    expect(firstBatch.value.totalDeltaPence).toBe(pence(5600));

    const dupBatch = await drEntrypoint.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, drEvent);
    expect(dupBatch.ok).toBe(true);
    if (!dupBatch.ok) return;
    expect(dupBatch.value.matchedTickets).toBe(1);
    expect(dupBatch.value.settledCount).toBe(0);
    expect(dupBatch.value.duplicateCount).toBe(1);
    expect(dupBatch.value.totalDeltaPence).toBe(pence(0));

    const summary = await harness.instance.getLedgerSummary();
    expect(summary.ticketCount).toBe(1);
    expect(summary.claimCount).toBe(1);
    expect(summary.balanced).toBe(true);
    expect(summary.totalDebitPence).toBe(16800); // 11200p sale + 5600p Delay Repay
  });

  // admits: integration: proves automatic Delay Repay matches travel_date in Europe/London across midnight wraparound, BST, legacy NULL rows, and malformed timestamps.
  test("processDarwinDelayEvent settles only tickets matching the service departure date", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 20 });
    const portsLayer = makeTwinBackedTisPortsLayer(twins);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: OPEN_GBR_DEFAULT_ORG_ID,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });
    const ledger = harness.instance;

    const issueForDate = (sequence9: string, validDate: string) =>
      ledger.issueTicket(
        {
          quote: {
            ...rawSale.quote,
            reconcileKey: `rk-date-${sequence9}`,
            sequence9,
            validDate,
          },
          mandate: makeMandate({ maxPence: 20_000 }),
        },
        portsLayer,
      );

    await issueForDate("DAY000001", "2027-01-12");
    await issueForDate("DAY000002", "2027-01-19");
    await issueForDate("DAY000003", "2026-12-31");
    await issueForDate("DAY000004", "2027-01-01");
    await issueForDate("DAY000005", "2027-07-19");
    await issueForDate("DAY000006", "2027-07-20");

    // Pre-migration v1 row with unknown travel_date must never be matched automatically.
    await ledger.runWithTenantCtx(
      ledger.db.exec(
        `INSERT INTO tis_tickets (
          utn, reconcile_key, mandate_id, origin_crs, destination_crs, total_pence, is_return,
          delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, allocations_json, status, created_at, travel_date
        ) VALUES (
          'ZZNULLDATE1', 'rk-null-date', 'm', 'PAD', 'CDF', 6020, 0,
          'dr15', NULL, NULL, '{}', '[{"tocCode":"GW","pence":6020}]', 'issued', 1, NULL
        )`,
      ),
    );

    const sameDay = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "live/2027-01-12/PAD/svc-day/30",
      source: "live",
      scheduledDeparture: "09:18",
      observedAt: "2027-01-12T11:46:00Z",
    });
    expect(sameDay.matchedTickets).toBe(1);
    expect(sameDay.settledCount).toBe(1);
    expect(sameDay.receipts.map((r) => r.utn)).toEqual(["ZZDAY000001"]);

    // 23:50 service observed at 00:05 the next day belongs to 2026-12-31, not 2027-01-01.
    const lateEvening = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "live/2026-12-31/PAD/svc-late/30",
      source: "live",
      scheduledDeparture: "23:50",
      observedAt: "2027-01-01T00:05:00Z",
    });
    expect(lateEvening.receipts.map((r) => r.utn)).toEqual(["ZZDAY000003"]);

    // 00:10 service observed at 23:40 the previous day belongs to 2027-01-01, not 2026-12-31.
    const afterMidnight = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "live/2027-01-01/PAD/svc-early/30",
      source: "live",
      scheduledDeparture: "00:10",
      observedAt: "2026-12-31T23:40:00Z",
    });
    expect(afterMidnight.receipts.map((r) => r.utn)).toEqual(["ZZDAY000004"]);

    // BST: 2027-07-19T23:30:00Z is 2027-07-20 00:30 in Europe/London.
    const bstMidday = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "live/2027-07-20/PAD/svc-bst-midday/30",
      source: "live",
      scheduledDeparture: "12:00",
      observedAt: "2027-07-19T23:30:00Z",
    });
    expect(bstMidday.receipts.map((r) => r.utn)).toEqual(["ZZDAY000006"]);

    const bstLateNight = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "live/2027-07-19/PAD/svc-bst-late/30",
      source: "live",
      scheduledDeparture: "23:50",
      observedAt: "2027-07-19T23:30:00Z",
    });
    expect(bstLateNight.receipts.map((r) => r.utn)).toEqual(["ZZDAY000005"]);

    // Fixture events enforce the same travel-date filter inside the ledger.
    const unmatchedFixture = await ledger.processDarwinDelayEvent({
      ...rawDarwinClaim,
      eventId: "fixture/2027-02-01/PAD/svc-fix/30",
      source: "fixture",
      scheduledDeparture: "09:18",
      observedAt: "2027-02-01T11:46:00Z",
    });
    expect(unmatchedFixture.matchedTickets).toBe(0);
    expect(unmatchedFixture.settledCount).toBe(0);

    // Malformed observation timestamp or scheduled departure time fails closed with 400.
    const badObserved = await ledger.processDarwinDelayEventRpc({
      ...rawDarwinClaim,
      observedAt: "not-a-timestamp",
    });
    expect(badObserved).toMatchObject({ ok: false, status: 400, code: "invalid_request" });

    const badScheduled = await ledger.processDarwinDelayEventRpc({
      ...rawDarwinClaim,
      scheduledDeparture: "25:99",
    });
    expect(badScheduled).toMatchObject({ ok: false, status: 400, code: "invalid_request" });
  });

  // admits: boundary-io: the org id arrives over RPC from another Worker, so no type can say it is the one this deployment serves.
  test("refuses a tenant it does not serve, and opens no ledger for it", async () => {
    let opened = 0;
    const TisLedgerNs = { jurisdiction: () => void opened++ } as unknown as TisEnv["TisLedger"];
    const env: TisEnv = { TIS_ATTESTATION_KEY: "test-attestation-key", TisLedger: TisLedgerNs };
    const stranger = HeraTest.SAMPLE_IDS.orgId;
    const issue = Reflect.construct(TisEntrypoint, [{}, env]) as InstanceType<typeof TisEntrypoint>;
    const repay = Reflect.construct(TisDelayRepayEntrypoint, [{}, env]) as InstanceType<typeof TisDelayRepayEntrypoint>;
    const replies = await Promise.all([
      issue.issue(stranger, sale),
      issue.delayRepay(stranger, claim),
      issue.exportNightlyLennon(stranger, batch),
      issue.ticketRecord(stranger, ""),
      issue.quoteChange(stranger, {} as never),
      issue.quoteRefund(stranger, {} as never),
      repay.delayRepay(stranger, darwinClaim),
    ]);
    expect(replies.map((reply) => !reply.ok && reply.status)).toEqual(Array(7).fill(403));
    expect(opened).toBe(0);
  });

  // admits: boundary-io: RPC erases TypeScript types across Worker boundaries, so runtime refusal of passenger claims on the Darwin-only entrypoint must be pinned before opening TisLedger.
  test("refuses a passenger claim sent to TisDelayRepayEntrypoint, and opens no ledger for it", async () => {
    let opened = 0;
    const TisLedgerNs = { jurisdiction: () => void opened++ } as unknown as TisEnv["TisLedger"];
    const env: TisEnv = { TIS_ATTESTATION_KEY: "test-attestation-key", TisLedger: TisLedgerNs };
    const repay = Reflect.construct(TisDelayRepayEntrypoint, [{}, env]) as InstanceType<typeof TisDelayRepayEntrypoint>;
    const reply = await repay.delayRepay(
      OPEN_GBR_DEFAULT_ORG_ID,
      claim as unknown as Attested<DarwinDelayEventClaimRequest>,
    );
    expect(reply.ok).toBe(false);
    if (!reply.ok) {
      expect(reply.status).toBe(400);
    }
    expect(opened).toBe(0);
  });

  // admits: boundary-io: RPC erases TypeScript types across Worker boundaries and HMAC verification is cryptographic runtime behaviour that no type or lint rule holds.
  test("refuses unsigned, forged, cross-door, tampered, or weak-key calls on issue, delayRepay (both entrypoints), exportNightlyLennon, change, and refund before opening TisLedger", async () => {
    let opened = 0;
    const TisLedgerNs = { jurisdiction: () => void opened++ } as unknown as TisEnv["TisLedger"];
    const key = "test-attestation-key";
    const org = OPEN_GBR_DEFAULT_ORG_ID;
    const stranger = HeraTest.SAMPLE_IDS.orgId;
    const env: TisEnv = { TIS_ATTESTATION_KEY: key, TisLedger: TisLedgerNs };
    const ep = Reflect.construct(TisEntrypoint, [{}, env]) as InstanceType<typeof TisEntrypoint>;
    const dr = Reflect.construct(TisDelayRepayEntrypoint, [{}, env]) as InstanceType<typeof TisDelayRepayEntrypoint>;

    const [signedSale, signedClaim, signedDarwin, signedBatch, signedChange, signedRefund] = await Promise.all([
      Effect.runPromise(attestTicketRequest(key, "issue", org, rawSale)),
      Effect.runPromise(attestTicketRequest(key, "delayRepay", org, rawClaim)),
      Effect.runPromise(attestTicketRequest(key, "delayRepay", org, rawDarwinClaim)),
      Effect.runPromise(attestTicketRequest(key, "exportNightlyLennon", org, rawBatch)),
      Effect.runPromise(attestTicketRequest(key, "change", org, rawChange)),
      Effect.runPromise(attestTicketRequest(key, "refund", org, rawRefund)),
    ]);

    const [
      foreignSale,
      foreignClaim,
      foreignDarwin,
      foreignBatch,
      foreignChange,
      foreignRefund,
      wrongDoorSale,
      wrongDoorClaim,
      wrongDoorDarwin,
      wrongDoorBatch,
      wrongDoorChange,
      wrongDoorRefund,
      wrongTenantSale,
      wrongTenantClaim,
      wrongTenantDarwin,
      wrongTenantBatch,
    ] = await Promise.all([
      Effect.runPromise(attestTicketRequest("another-attestation-key", "issue", org, rawSale)),
      Effect.runPromise(attestTicketRequest("another-attestation-key", "delayRepay", org, rawClaim)),
      Effect.runPromise(attestTicketRequest("another-attestation-key", "delayRepay", org, rawDarwinClaim)),
      Effect.runPromise(attestTicketRequest("another-attestation-key", "exportNightlyLennon", org, rawBatch)),
      Effect.runPromise(attestTicketRequest("another-attestation-key", "change", org, rawChange)),
      Effect.runPromise(attestTicketRequest("another-attestation-key", "refund", org, rawRefund)),
      Effect.runPromise(attestTicketRequest(key, "change", org, rawSale as never)),
      Effect.runPromise(attestTicketRequest(key, "issue", org, rawClaim as never)),
      Effect.runPromise(attestTicketRequest(key, "issue", org, rawDarwinClaim as never)),
      Effect.runPromise(attestTicketRequest(key, "issue", org, rawBatch as never)),
      Effect.runPromise(attestTicketRequest(key, "refund", org, rawChange as never)),
      Effect.runPromise(attestTicketRequest(key, "change", org, rawRefund as never)),
      Effect.runPromise(attestTicketRequest(key, "issue", stranger, rawSale)),
      Effect.runPromise(attestTicketRequest(key, "delayRepay", stranger, rawClaim)),
      Effect.runPromise(attestTicketRequest(key, "delayRepay", stranger, rawDarwinClaim)),
      Effect.runPromise(attestTicketRequest(key, "exportNightlyLennon", stranger, rawBatch)),
    ]);

    // 1. Missing attestation field or non-object input -> 400 decode failure before ledger open.
    const missing = await Promise.all([
      ep.issue(org, rawSale as never),
      ep.delayRepay(org, rawClaim as never),
      ep.delayRepay(org, rawDarwinClaim as never),
      dr.delayRepay(org, rawDarwinClaim as never),
      ep.exportNightlyLennon(org, rawBatch as never),
      ep.change(org, rawChange as never),
      ep.refund(org, rawRefund as never),
      ep.issue(org, null as never),
      ep.delayRepay(org, undefined as never),
      dr.delayRepay(org, "delay" as never),
      ep.exportNightlyLennon(org, null as never),
    ]);
    expect(missing.map((r) => !r.ok && r.status)).toEqual(Array(11).fill(400));

    // 2. Empty signature, wrong key, cross-door replay, wrong tenant, or tampered payload -> 403 before ledger open.
    const forbidden = await Promise.all([
      ep.issue(org, { ...signedSale, attestation: "" }),
      ep.issue(org, foreignSale),
      ep.issue(org, wrongDoorSale as never),
      ep.issue(org, wrongTenantSale),
      ep.issue(org, { ...signedSale, mandate: { ...signedSale.mandate, maxPence: 99_999 } }),
      ep.delayRepay(org, { ...signedClaim, attestation: "" }),
      ep.delayRepay(org, foreignClaim),
      ep.delayRepay(org, wrongDoorClaim as never),
      ep.delayRepay(org, wrongTenantClaim),
      ep.delayRepay(org, { ...signedClaim, delayMinutes: 120 }),
      ep.delayRepay(org, { ...signedDarwin, delayMinutes: 120 }),
      dr.delayRepay(org, { ...signedDarwin, attestation: "" }),
      dr.delayRepay(org, foreignDarwin),
      dr.delayRepay(org, wrongDoorDarwin as never),
      dr.delayRepay(org, wrongTenantDarwin),
      dr.delayRepay(org, { ...signedDarwin, delayMinutes: 120 }),
      ep.exportNightlyLennon(org, { ...signedBatch, attestation: "" }),
      ep.exportNightlyLennon(org, foreignBatch),
      ep.exportNightlyLennon(org, wrongDoorBatch as never),
      ep.exportNightlyLennon(org, wrongTenantBatch),
      ep.exportNightlyLennon(org, { ...signedBatch, businessDate: "2027-01-09" }),
      ep.change(org, foreignChange),
      ep.change(org, wrongDoorChange as never),
      ep.change(org, { ...signedChange, departed: true }),
      ep.refund(org, foreignRefund),
      ep.refund(org, wrongDoorRefund as never),
      ep.refund(org, { ...signedRefund, circumstance: "disruption" }),
    ]);
    expect(forbidden.map((r) => !r.ok && r.status)).toEqual(Array(27).fill(403));

    // 3. Blank or short (< 16 trimmed chars) TIS_ATTESTATION_KEY -> 503 secret_unconfigured before ledger open.
    for (const weak of [undefined, "", " ".repeat(32), "k", `${" ".repeat(16)}short`]) {
      const weakEp = Reflect.construct(TisEntrypoint, [{}, { TIS_ATTESTATION_KEY: weak, TisLedger: TisLedgerNs }]) as InstanceType<typeof TisEntrypoint>;
      const weakDr = Reflect.construct(TisDelayRepayEntrypoint, [{}, { TIS_ATTESTATION_KEY: weak, TisLedger: TisLedgerNs }]) as InstanceType<typeof TisDelayRepayEntrypoint>;
      const weakReplies = await Promise.all([
        weakEp.issue(org, signedSale),
        weakEp.delayRepay(org, signedClaim),
        weakDr.delayRepay(org, signedDarwin),
        weakEp.exportNightlyLennon(org, signedBatch),
        weakEp.change(org, signedChange),
        weakEp.refund(org, signedRefund),
      ]);
      expect(weakReplies.map((r) => !r.ok && [r.status, r.code])).toEqual(
        Array.from({ length: 6 }, () => [503, "secret_unconfigured"]),
      );
    }
    expect(opened).toBe(0);

    // 4. Positive control with reordered keys passes attestation and reaches ledgerOf (503 tis ledger unbound).
    const noLedgerEp = Reflect.construct(TisEntrypoint, [{}, { TIS_ATTESTATION_KEY: key }]) as InstanceType<typeof TisEntrypoint>;
    const noLedgerDr = Reflect.construct(TisDelayRepayEntrypoint, [{}, { TIS_ATTESTATION_KEY: key }]) as InstanceType<typeof TisDelayRepayEntrypoint>;
    const reorderedSale = { attestation: signedSale.attestation, mandate: signedSale.mandate, quote: signedSale.quote };
    const reorderedClaim = { attestation: signedClaim.attestation, ...Object.fromEntries(Object.entries(rawClaim).toReversed()) };
    const reorderedDarwin = { attestation: signedDarwin.attestation, ...Object.fromEntries(Object.entries(rawDarwinClaim).toReversed()) };
    const reorderedBatch = { attestation: signedBatch.attestation, ...Object.fromEntries(Object.entries(rawBatch).toReversed()) };
    const passed = await Promise.all([
      noLedgerEp.issue(org, reorderedSale as never),
      noLedgerEp.delayRepay(org, reorderedClaim as never),
      noLedgerDr.delayRepay(org, reorderedDarwin as never),
      noLedgerEp.exportNightlyLennon(org, reorderedBatch as never),
    ]);
    expect(passed.map((r) => !r.ok && [r.status, r.code])).toEqual(
      Array.from({ length: 4 }, () => [503, "service_unavailable"]),
    );
  });

  // admits: integration: spans TisEntrypoint, callAttestedLedger, TisLedger DO RPCs, and real SQLite tis_recovery_cases.payload_json under transient rail faults.
  test("strips attestation before TisLedger RPC calls and never persists it in tis_recovery_cases.payload_json", async () => {
    const key = "test-attestation-key";
    const org = OPEN_GBR_DEFAULT_ORG_ID;
    const twins = createRailTwinSuite({ defaultRars2Capacity: 8 });
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: org,
      env: { TIS_ATTESTATION_KEY: key } as unknown as TisEnv,
    });
    Reflect.set(harness.instance, "defaultPortsLayer", makeTestSignerTisPortsLayer(twins));

    const forwarded = new Map<string, object>();
    const spyLedger = new Proxy(harness.instance, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (
          typeof value === "function" &&
          (prop === "issueTicketRpc" ||
            prop === "changeTicketRpc" ||
            prop === "refundTicketRpc" ||
            prop === "resolveOrderRpc" ||
            prop === "exportNightlyLennonRpc")
        ) {
          return (arg: object) => {
            forwarded.set(prop, arg);
            return value.call(target, arg);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const fakeNs = {
      jurisdiction: () => fakeNs,
      idFromName: (name: string) => name,
      get: () => spyLedger,
    } as unknown as TisEnv["TisLedger"];
    const ep = Reflect.construct(TisEntrypoint, [{}, { TIS_ATTESTATION_KEY: key, TisLedger: fakeNs }]) as InstanceType<typeof TisEntrypoint>;

    const baseSale: IssueTicketRequest = {
      quote: {
        reconcileKey: "sale-strip-base",
        sequence9: "STR000001",
        couponType: "single",
        validDate: "2030-06-15",
        fulfilmentMethod: "tod",
        retailerId: "open-gbr-gateway",
        isReturnTicket: false,
        delayRepayScheme: "dr15",
        ticketBand: "anytime",
        departureTime: "09:18",
        party: { adults: 1, children: 0, railcard: null },
        legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence: 6020, ticketType: "SDS", tocShares: [{ tocCode: "GW", weight: 1 }] }],
      },
      mandate: makeMandate(),
    };
    const issued = await ep.issue(org, await Effect.runPromise(attestTicketRequest(key, "issue", org, baseSale)));
    expect(issued.ok).toBe(true);
    if (!issued.ok) throw new Error(issued.message);

    // Force indeterminate TOD failures so both issue and change remain reconciling with non-null payload_json.
    twins.tod.failNextCall("transient_unavailable");
    const pendingSale: IssueTicketRequest = {
      ...baseSale,
      quote: { ...baseSale.quote, reconcileKey: "sale-strip-pending", sequence9: "STR000002" },
    };
    expect(
      await ep.issue(org, await Effect.runPromise(attestTicketRequest(key, "issue", org, pendingSale))),
    ).toMatchObject({ ok: false, code: "order_reconciling" });

    twins.tod.failNextCall("transient_unavailable");
    const pendingChange: ChangeTicketRequest = {
      utn: issued.value.utn,
      circumstance: "passenger_choice",
      departed: false,
      quote: { ...baseSale.quote, reconcileKey: "change-strip-pending", sequence9: "STR000003" },
      mandate: { mandateId: "mnd_change_strip", maxPence: 25_000, ticketUtn: issued.value.utn, allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" },
    };
    expect(
      await ep.change(org, await Effect.runPromise(attestTicketRequest(key, "change", org, pendingChange))),
    ).toMatchObject({ ok: false, code: "order_reconciling" });

    const caseRows = harness.sqliteDb
      .prepare(
        `SELECT reconcile_key, kind, status, payload_json
         FROM tis_recovery_cases
         WHERE reconcile_key IN ('sale-strip-pending', 'change-strip-pending')
         ORDER BY reconcile_key`,
      )
      .all() as Array<{ reconcile_key: string; kind: string; status: string; payload_json: string | null }>;
    expect(caseRows).toHaveLength(2);
    for (const row of caseRows) {
      expect(row.status).toBe("reconciling");
      expect(row.payload_json).not.toBeNull();
      expect(row.payload_json!).not.toContain("attestation");
      const parsed = JSON.parse(row.payload_json!) as { readonly request: object };
      expect("attestation" in parsed.request).toBe(false);
    }

    const exported = await ep.exportNightlyLennon(
      org,
      await Effect.runPromise(
        attestTicketRequest(key, "exportNightlyLennon", org, {
          batchId: "batch-strip-01",
          reconcileKey: "export-strip-01",
          businessDate: "2030-06-15",
          mandate: makeMandate(),
        }),
      ),
    );
    expect(exported.ok).toBe(true);

    await ep.refund(
      org,
      await Effect.runPromise(
        attestTicketRequest(key, "refund", org, {
          utn: issued.value.utn,
          circumstance: "disruption",
          refundReconcileKey: "refund-strip-01",
          mandate: { mandateId: "mnd_refund_strip", maxPence: 25_000, ticketUtn: issued.value.utn },
        }),
      ),
    );

    await ep.resolveOrder(
      org,
      await Effect.runPromise(
        attestTicketRequest(key, "recovery", org, {
          reconcileKey: "sale-strip-missing",
          action: "agreed_refund",
          note: "Operator verified",
        }),
      ),
    );

    for (const method of [
      "issueTicketRpc",
      "changeTicketRpc",
      "refundTicketRpc",
      "resolveOrderRpc",
      "exportNightlyLennonRpc",
    ]) {
      const arg = forwarded.get(method);
      expect(arg).toBeDefined();
      expect("attestation" in arg!).toBe(false);
    }
  });

  // admits: boundary-io: a caller's extra key must be refused at every level of a money request, never dropped before the ledger.
  test("refuses an undeclared key in a money request, and opens no ledger for it", async () => {
    let opened = 0;
    const TisLedgerNs = { jurisdiction: () => void opened++ } as unknown as TisEnv["TisLedger"];
    const env: TisEnv = { TIS_ATTESTATION_KEY: "test-attestation-key", TisLedger: TisLedgerNs };
    const issue = Reflect.construct(TisEntrypoint, [{}, env]) as InstanceType<typeof TisEntrypoint>;
    const repay = Reflect.construct(TisDelayRepayEntrypoint, [{}, env]) as InstanceType<typeof TisDelayRepayEntrypoint>;
    const extra = { discountPence: 1 };
    const org = OPEN_GBR_DEFAULT_ORG_ID;
    const leg = sale.quote.legs[0]!;
    const quoted = (quote: object) => issue.issue(org, { ...sale, quote: { ...sale.quote, ...quote } });
    // One call per closed struct, so reopening any one of them turns its own row into something other than 400.
    const calls = {
      sale: () => issue.issue(org, { ...sale, ...extra }),
      quote: () => quoted(extra),
      leg: () => quoted({ legs: [{ ...leg, ...extra }] }),
      tocShare: () => quoted({ legs: [{ ...leg, tocShares: [{ ...leg.tocShares[0]!, ...extra }] }] }),
      seatReservation: () => quoted({ seatReservation: { ...seatReservation, ...extra } }),
      party: () => quoted({ party: { adults: 1, children: 0, railcard: null, ...extra } }),
      saleMandate: () => issue.issue(org, { ...sale, mandate: { ...sale.mandate, ...extra } }),
      passengerClaim: () => issue.delayRepay(org, { ...claim, ...extra }),
      darwinClaim: () => repay.delayRepay(org, { ...darwinClaim, ...extra }),
      export: () => issue.exportNightlyLennon(org, { ...batch, ...extra }),
      change: () => issue.change(org, { ...change, ...extra }),
      changeMandate: () => issue.change(org, { ...change, mandate: { ...change.mandate, ...extra } }),
      refund: () => issue.refund(org, { ...refund, ...extra }),
      refundMandate: () => issue.refund(org, { ...refund, mandate: { ...refund.mandate, ...extra } }),
      resolve: () => issue.resolveOrder(org, { reconcileKey: "sale:k", action: "agreed_refund", note: "n", attestation: "a", ...extra }),
    };
    const statuses = await Promise.all(
      Object.entries(calls).map(async ([name, call]) => {
        const reply = await call();
        return [name, reply.ok ? 200 : reply.status];
      }),
    );
    expect(Object.fromEntries(statuses)).toEqual(Object.fromEntries(Object.keys(calls).map((name) => [name, 400])));
    expect(opened).toBe(0);
  });

  // admits: boundary-io: pins fail-closed US jurisdiction enforcement vs explicit local workerd HERA_LOCAL_WORKERD="1" fallback.
  test("usNamespace falls back only on local workerd jurisdiction error when HERA_LOCAL_WORKERD is '1'", () => {
    const throwingNs = {
      jurisdiction() {
        throw new Error("Jurisdiction restrictions are not implemented in workerd.");
      },
    } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;

    expect(() => usNamespace(throwingNs)).toThrow("Jurisdiction restrictions are not implemented");
    expect(() => usNamespace(throwingNs, { HERA_LOCAL_WORKERD: "0" })).toThrow(
      "Jurisdiction restrictions are not implemented",
    );
    expect(() => usNamespace(throwingNs, { HERA_LOCAL_WORKERD: "true" })).toThrow(
      "Jurisdiction restrictions are not implemented",
    );
    expect(usNamespace(throwingNs, { HERA_LOCAL_WORKERD: "1" })).toBe(throwingNs);

    const otherErrorNs = {
      jurisdiction() {
        throw new Error("Unexpected jurisdiction quota failure");
      },
    } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;
    expect(() => usNamespace(otherErrorNs, { HERA_LOCAL_WORKERD: "1" })).toThrow(
      "Unexpected jurisdiction quota failure",
    );
  });
});
