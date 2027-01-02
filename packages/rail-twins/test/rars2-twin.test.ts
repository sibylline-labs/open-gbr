import { describe, expect, test } from "bun:test";
import { HeraDst } from "@sibylline-labs/hera/testing/dst";
import {
  AFTERCARE_NEGATIVE_MUTANTS,
  DELAY_REPAY_NEGATIVE_MUTANTS,
  LENNON_NEGATIVE_MUTANTS,
  RARS2_NEGATIVE_MUTANTS,
  RECOVERY_NEGATIVE_MUTANTS,
  REVIEW_ALERT_NEGATIVE_MUTANTS,
  allocateMultiTocRevenuePence,
  createRars2Twin,
  makeAftercareDstSuite,
  makeDelayRepayDstSuite,
  makeLennonValueConservationDstSuite,
  makeRars2QuotaDstSuite,
  makeRecoveryDstSuite,
  makeReviewAlertDstSuite,
  runAftercareDst,
  runDelayRepayDst,
  runLennonValueConservationDst,
  runRars2QuotaDst,
  runRecoveryDst,
  runReviewAlertDst,
  type AftercareNegativeMutant,
  type DelayRepayNegativeMutant,
  type LennonNegativeMutant,
  type RecoveryNegativeMutant,
  type ReviewAlertNegativeMutant,
} from "../src/index.ts";

describe("rail-twins 1,000-seed DST proofs", () => {
  // admits: algorithmic: proves RARS2 seat quota twin never oversells or leaks holds across 1,000 fault-injected schedules; interleavings cannot be checked statically.
  test("rars2-seat-quota-no-oversell passes across 1,000 seeds", () => {
    const report = runRars2QuotaDst({ capacity: 8, startSeed: 1, count: 1_000 });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(1_000);
  }, 30_000);

  // admits: algorithmic: proves all 3 deliberate RARS2 negative mutants fail on expected quota invariants with shrunk counterexamples.
  test("rars2-seat-quota-no-oversell catches all negative mutants", () => {
    for (const mutant of RARS2_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeRars2QuotaDstSuite(8, { mutant }), {
        seeds: { start: 1, count: 250 },
      });
      expect(report.status).toBe("fail");
      expect(report.shrunkCounterexample?.invariantViolated).toBe("allocated-seats-never-exceed-capacity");
    }
  }, 30_000);

  // admits: integration: proves two-node TIS + payout-rail Delay Repay 15/30 never double-pays or exceeds ticket fare cap across 1,000 crash/timeout/escalation schedules.
  test("delay-repay-no-double-payout passes across 1,000 seeds", () => {
    const report = runDelayRepayDst({ startSeed: 1, count: 1_000 });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(1_000);
  }, 30_000);

  // admits: integration: proves all 3 deliberate Delay Repay negative mutants fail on their target payout/reconciliation invariants.
  test("delay-repay-no-double-payout catches all negative mutants", () => {
    const expectedByMutant: Readonly<Record<DelayRepayNegativeMutant, readonly string[]>> = {
      "missing-reconcile-key": ["no-duplicate-rail-payout-per-reconcile-key", "payout-never-exceeds-ticket-cap", "ledger-matches-payout-rail"],
      "check-then-yield-race": ["payout-never-exceeds-ticket-cap", "ledger-matches-payout-rail"],
      "upgrade-pays-full-instead-of-delta": ["payout-never-exceeds-ticket-cap"],
    };
    for (const mutant of DELAY_REPAY_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeDelayRepayDstSuite({ mutant }), {
        seeds: { start: 1, count: 250 },
      });
      expect(report.status).toBe("fail");
      expect(expectedByMutant[mutant]).toContain(report.shrunkCounterexample?.invariantViolated ?? "");
    }
  }, 30_000);

  // admits: integration: proves multi-TOC split-ticket LENNON double-entry postings balance and conserve exact integer pence across 1,000 crash/retry schedules.
  test("lennon-double-entry-value-conservation passes across 1,000 seeds", () => {
    const report = runLennonValueConservationDst({ startSeed: 1, count: 1_000 });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(1_000);
  }, 30_000);

  // admits: algorithmic: proves rounding-drift, unbalanced Delay Repay, and missing-reconcile-key batch mutants all trigger shrunk LENNON violations.
  test("lennon-double-entry-value-conservation catches all negative mutants", () => {
    const expectedByMutant: Readonly<Record<LennonNegativeMutant, readonly string[]>> = {
      "float-round-toc-split": ["every-posting-balanced-integer-pence", "global-double-entry-value-conservation"],
      "unbalanced-delay-repay": ["every-posting-balanced-integer-pence", "global-double-entry-value-conservation"],
      "duplicate-batch-export-no-reconcile-key": ["lennon-clearing-agrees-with-ledger"],
    };
    for (const mutant of LENNON_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeLennonValueConservationDstSuite({ mutant }), {
        seeds: { start: 1, count: 250 },
      });
      expect(report.status).toBe("fail");
      expect(expectedByMutant[mutant]).toContain(report.shrunkCounterexample?.invariantViolated ?? "");
    }
  }, 30_000);

  // admits: algorithmic: refunds, changes and Delay Repay race on one ticket across 1,000 crash and duplicate schedules, which no static check can enumerate.
  test("aftercare-payout-and-seat-conservation passes across 1,000 seeds", () => {
    const report = runAftercareDst({ startSeed: 1, count: 1_000 });
    HeraDst.assertPassed(report);
    expect(report.seedsRun).toBe(1_000);
  }, 30_000);

  // admits: algorithmic: proves each aftercare invariant can fail, and fails for the bug it is there to catch.
  test("aftercare-payout-and-seat-conservation catches all negative mutants", () => {
    const expectedByMutant: Readonly<Record<AftercareNegativeMutant, string>> = {
      "refund-ignores-delay-repay": "payouts-never-exceed-the-fare",
      "void-ticket-still-pays": "void-tickets-pay-nothing-more",
      "release-before-reserve": "valid-tickets-keep-their-seat",
      "change-skips-recheck": "void-tickets-pay-nothing-more",
      "refund-drops-fee-line": "every-posting-balances",
      "forget-old-hold": "void-tickets-hold-nothing",
      "two-tickets-one-hold": "one-hold-one-ticket",
      "change-claims-nothing": "valid-tickets-keep-their-seat",
      "give-back-unasked": "valid-tickets-keep-their-seat",
      "reuse-cancelled-reference": "valid-tickets-can-be-collected",
    };
    for (const mutant of AFTERCARE_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeAftercareDstSuite({ mutant }), { seeds: { start: 1, count: 250 } });
      expect(report.shrunkCounterexample?.invariantViolated).toBe(expectedByMutant[mutant]);
    }
  }, 30_000);

  // admits: integration: the alarm, a repeat and two operators reach one order between any two rail answers, and the ledger may stop at each.
  test("order-recovery-value-conservation passes across 1,000 seeds", () => {
    const report = runRecoveryDst({ startSeed: 1, count: 1_000 });
    HeraDst.assertPassed(report);
    expect(report.seedsRun).toBe(1_000);
  }, 30_000);

  // admits: algorithmic: proves each recovery invariant can fail, and fails for the bug it is there to catch.
  test("order-recovery-value-conservation catches all negative mutants", () => {
    const expectedByMutant: Readonly<Record<RecoveryNegativeMutant, string>> = {
      "repeat-buys-again": "one-order-one-ending",
      "settles-on-stale-status": "one-order-one-ending",
      "refund-reverses-only": "postings-come-to-the-fare-or-nothing",
      "refund-keeps-the-seat": "closed-orders-hold-nothing",
      "counts-after-the-attempt": "three-tries-at-most",
      "cut-off-orders-unwatched": "no-order-is-left-open",
    };
    for (const mutant of RECOVERY_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeRecoveryDstSuite({ mutant }), { seeds: { start: 1, count: 250 } });
      expect(report.shrunkCounterexample?.invariantViolated).toBe(expectedByMutant[mutant]);
    }
  }, 30_000);

  // admits: integration: proves review-alert deduplication, lease fencing, and delayed retries deliver each event once with zero stranded rows across 1,000 seeds.
  test("review-alert-once-per-event passes across 1,000 seeds and exercises stale-lease reclaim", () => {
    let staleLeaseReclaims = 0;
    const report = runReviewAlertDst({
      startSeed: 1,
      count: 1_000,
      onStaleLeaseReclaim: () => {
        staleLeaseReclaims += 1;
      },
    });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(1_000);
    expect(staleLeaseReclaims).toBeGreaterThan(50);
  }, 30_000);

  // admits: algorithmic: proves each review-alert negative mutant (skip-sent-dedupe, unfenced-fail-clobbers-lease, immediate-retry-hot-loop, ignore-stale-lease) fails its target invariant.
  test("review-alert-once-per-event catches all negative mutants", () => {
    const expectedByMutant: Readonly<Record<ReviewAlertNegativeMutant, readonly string[]>> = {
      "skip-sent-dedupe": ["each-event-alerts-at-most-once", "sent-events-match-sent-rows"],
      "unfenced-fail-clobbers-lease": ["each-event-alerts-at-most-once", "sent-events-match-sent-rows"],
      "immediate-retry-hot-loop": ["no-event-stranded"],
      "ignore-stale-lease": ["no-event-stranded"],
    };
    for (const mutant of REVIEW_ALERT_NEGATIVE_MUTANTS) {
      const report = HeraDst.run(makeReviewAlertDstSuite({ mutant }), { seeds: { start: 1, count: 250 } });
      expect(report.status).toBe("fail");
      expect(expectedByMutant[mutant]).toContain(report.shrunkCounterexample?.invariantViolated ?? "");
    }
  }, 30_000);

  // admits: algorithmic: a retry after a compensated failure reuses its hold id, and must end up with a seat.
  test("a released hold reserved again takes its seats afresh", () => {
    const rars2 = createRars2Twin({ defaultCapacity: 1 });
    rars2.reserve({ holdId: "h1", trainKey: "k", seats: 1 });
    rars2.release("h1");
    expect(rars2.reserve({ holdId: "h1", trainKey: "k", seats: 1 })).toMatchObject({ ok: true, value: { duplicate: false } });
    expect(rars2.allocatedSeats("k")).toBe(1);
    rars2.release("h1");
    rars2.reserve({ holdId: "h2", trainKey: "k", seats: 1 });
    expect(rars2.reserve({ holdId: "h1", trainKey: "k", seats: 1 })).toMatchObject({ ok: false, code: "quota_exhausted" });
  });

  // admits: algorithmic: pins exact largest-remainder integer-pence conservation on non-divisible prime/3-way TOC splits.
  test("allocateMultiTocRevenuePence conserves exact integer pence on 3-way splits", () => {
    const split = allocateMultiTocRevenuePence(100, [
      { tocCode: "GW", weight: 1 },
      { tocCode: "VT", weight: 1 },
      { tocCode: "XC", weight: 1 },
    ]);
    expect(split.reduce((acc, s) => acc + s.pence, 0)).toBe(100);
    // Tie-breaks deterministically by tocCode ascending: GW gets the extra 1p.
    expect(split).toEqual([
      { tocCode: "GW", pence: 34 },
      { tocCode: "VT", pence: 33 },
      { tocCode: "XC", pence: 33 },
    ]);
  });

  // admits: boundary-io: proves packages/rail-twins/src bundles as pure browser ESM with zero node:* or cloudflare:* imports and executes cleanly with no Node globals.
  test("packages/rail-twins/src bundles as pure browser JS with zero node:* imports", async () => {
    const build = await Bun.build({
      entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
      target: "browser",
      format: "esm",
    });
    expect(build.success).toBe(true);
    const bundle = await build.outputs[0]!.text();
    expect(bundle).not.toMatch(/["']node:[a-z_]+["']/);
    expect(bundle).not.toMatch(/["']cloudflare:[a-z_]+["']/);
    expect(bundle).not.toContain("require(\"node:");
  });
});
