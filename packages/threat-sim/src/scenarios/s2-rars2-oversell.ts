import { HeraDst, type DstContext, type DstSuite } from "@sibylline-labs/hera/testing/dst";
import { makeRars2QuotaDstSuite, type Rars2Command, type Rars2Reply } from "@open-gbr/rail-twins";
import { DEFAULT_DST_SEEDS, type AttackVectorCheck, type ThreatScenarioResult } from "../types.ts";

interface HoldRecord {
  readonly seats: number;
  readonly active: boolean;
}

/**
 * Deliberate negative mutant of RARS2 seat quota:
 * reads `used`, checks capacity, then `yield`s BEFORE writing `used` (classic TOCTOU race)
 * and skips idempotent hold deduplication on duplicate deliveries / retries.
 */
export function makeBuggyRars2ToctouMutantSuite(capacity: number): DstSuite<Rars2Command, undefined, Rars2Reply> {
  const real = makeRars2QuotaDstSuite(capacity);
  return {
    ...real,
    name: "open-gbr.rars2-toctou-oversell-mutant",
    handle: function* (ctx: DstContext<undefined>, msg: Rars2Command) {
      const key = `hold:${msg.holdId}`;
      const existing = ctx.storage.get<HoldRecord>(key);
      const observedUsed = ctx.storage.get<number>("used") ?? 0;

      if (msg.op === "reserve") {
        if (observedUsed + msg.seats > capacity) {
          return { accepted: false, remaining: capacity - observedUsed };
        }
        // BUG (TOCTOU): yield between checking quota and committing reservation!
        yield;
        const latestUsed = ctx.storage.get<number>("used") ?? 0;
        const nextUsed = latestUsed + msg.seats;
        ctx.storage.put("used", nextUsed);
        ctx.storage.put(key, { seats: msg.seats, active: true } satisfies HoldRecord);
        return { accepted: true, remaining: capacity - nextUsed };
      }

      if (!existing || !existing.active) {
        return { accepted: false, remaining: capacity - observedUsed };
      }
      yield;
      const latestUsed = ctx.storage.get<number>("used") ?? 0;
      const nextUsed = latestUsed - existing.seats;
      ctx.storage.put("used", nextUsed);
      ctx.storage.put(key, { seats: existing.seats, active: false } satisfies HoldRecord);
      return { accepted: true, remaining: capacity - nextUsed };
    },
  };
}

/**
 * Scenario 2: Concurrent Seat Oversell / TOCTOU Race (RARS2 Quota) across 1,000 Hera DST seeds.
 */
export function runScenario2Rars2Oversell(dstSeeds = DEFAULT_DST_SEEDS): ThreatScenarioResult {
  const startedAt = performance.now();
  const capacity = 8;

  const hardenedReport = HeraDst.run(makeRars2QuotaDstSuite(capacity), {
    seeds: { start: 1, count: dstSeeds },
  });

  const mutantReport = HeraDst.run(makeBuggyRars2ToctouMutantSuite(capacity), {
    seeds: { start: 1, count: dstSeeds },
  });

  const shrunk = mutantReport.shrunkCounterexample;
  const mutantKilled =
    mutantReport.status === "fail" && shrunk !== undefined && shrunk.minimalSteps.length > 0;

  const vectors: AttackVectorCheck[] = [
    {
      name: "rars2-1000-seed-crash-duplicate-reorder-timeout",
      blocked: hardenedReport.status === "pass" && hardenedReport.seedsRun === dstSeeds,
      defenseLayer: "Hera DST + Atomic DO Storage",
      evidence:
        hardenedReport.status === "pass"
          ? `0 oversells across ${hardenedReport.seedsRun} fault-injected seeds (${Math.round(hardenedReport.durationMs)}ms)`
          : `FAILED at seed ${hardenedReport.shrunkCounterexample?.seed ?? "?"}: ${hardenedReport.shrunkCounterexample?.detail ?? "unknown"}`,
    },
  ];

  return {
    id: "S2-rars2-seat-oversell",
    title: "Concurrent Seat Oversell / TOCTOU Race (RARS2)",
    layer: "Hera DST (1,000 seeds)",
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: hardenedReport.seedsRun,
    vectors,
    mutant: {
      mutantName: "rars2-yield-between-check-and-write-toctou",
      killed: mutantKilled,
      mechanism: "hera-dst-shrink",
      evidence: shrunk
        ? `killed at seed ${shrunk.seed} (${shrunk.invariantViolated}: ${shrunk.detail}; shrunk to ${shrunk.minimalSteps.length} steps)`
        : "mutant unexpectedly survived DST",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
