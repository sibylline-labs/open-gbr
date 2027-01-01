import { HeraDst, type DstContext, type DstSuite } from "@sibylline-labs/hera/testing/dst";
import { type AftercareNegativeMutant, runAftercareDst } from "@open-gbr/rail-twins";
import { calculateDelayRepay, type DelayRepayScheme, type Pence, pence } from "@open-gbr/rail-core";
import { DEFAULT_DST_SEEDS, type AttackVectorCheck, type ThreatScenarioResult } from "../types.ts";

export interface DelayBurstCommand {
  readonly op: "darwin_delay_burst";
  readonly eventId: string;
  readonly ticketId: string;
  readonly delayMinutes: number;
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
}

export interface DelayRepayReply {
  readonly disbursedPence: Pence;
  readonly cumulativePaidPence: Pence;
  readonly deduplicated: boolean;
}

interface TicketDelayState {
  readonly maxDelayMinutes: number;
  readonly paidPence: Pence;
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
}

interface PayoutLedgerEntry {
  readonly ticketId: string;
  readonly eventId: string;
  readonly amountPence: Pence;
}

const TICKET_POOL: ReadonlyArray<{
  readonly ticketId: string;
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
}> = [
  { ticketId: "TKT-PAD-CDF-01", singleLegPence: pence(5550), isReturnTicket: false, scheme: "dr15" },
  { ticketId: "TKT-KGX-EDB-02", singleLegPence: pence(8940), isReturnTicket: true, scheme: "dr30" },
  { ticketId: "TKT-EUS-MAN-03", singleLegPence: pence(4101), isReturnTicket: false, scheme: "dr15" },
  { ticketId: "TKT-BRI-BHM-04", singleLegPence: pence(3333), isReturnTicket: true, scheme: "dr15" },
];

const DELAY_BANDS = [14, 15, 22, 30, 45, 60, 120] as const;

function generateDelayBurstWorkload(random: Parameters<DstSuite<DelayBurstCommand>["generate"]>[0]) {
  const commands = [];
  const seenEventIds: string[] = [];
  for (let i = 0; i < 24; i++) {
    const ticket = random.pick(TICKET_POOL);
    const replayExisting = seenEventIds.length > 0 && random.chance(0.35);
    const eventId = replayExisting ? random.pick(seenEventIds) : `darwin-evt-${i}`;
    if (!replayExisting) seenEventIds.push(eventId);
    const delayMinutes = random.pick(DELAY_BANDS);
    commands.push({
      actor: `darwin-feed-${i % 3}`,
      message: {
        op: "darwin_delay_burst" as const,
        eventId,
        ticketId: ticket.ticketId,
        delayMinutes,
        singleLegPence: ticket.singleLegPence,
        isReturnTicket: ticket.isReturnTicket,
        scheme: ticket.scheme,
      },
    });
  }
  return commands;
}

const delayRepayInvariants: DstSuite<DelayBurstCommand, undefined, DelayRepayReply>["invariants"] = {
  "zero-double-delay-repay-payout": (world) => {
    const storage = world.node().storage;
    const states = storage.list<TicketDelayState>("ticket:");
    const payouts = storage.list<PayoutLedgerEntry>("payout:").map(([, entry]) => entry);

    const sumByTicket = new Map<string, number>();
    let ledgerTotal = 0;
    for (const p of payouts) {
      if (!Number.isSafeInteger(p.amountPence) || p.amountPence < 0) {
        return `non-integer or negative payout ${p.amountPence} on ${p.ticketId}`;
      }
      sumByTicket.set(p.ticketId, (sumByTicket.get(p.ticketId) ?? 0) + p.amountPence);
      ledgerTotal += p.amountPence;
    }

    let stateTotal = 0;
    for (const [, st] of states) {
      const authoritative = calculateDelayRepay({
        delayMinutes: st.maxDelayMinutes,
        singleLegPence: st.singleLegPence,
        isReturnTicket: st.isReturnTicket,
        scheme: st.scheme,
      }).refundPence;
      if (st.paidPence > authoritative) {
        return `overpaid ticket: paid=${st.paidPence}p > authoritative=${authoritative}p`;
      }
      stateTotal += st.paidPence;
    }

    for (const [ticketId, ledgerSum] of sumByTicket) {
      const st = storage.get<TicketDelayState>(`ticket:${ticketId}`);
      const maxAllowed = st
        ? calculateDelayRepay({
            delayMinutes: st.maxDelayMinutes,
            singleLegPence: st.singleLegPence,
            isReturnTicket: st.isReturnTicket,
            scheme: st.scheme,
          }).refundPence
        : 0;
      if (ledgerSum > maxAllowed) {
        return `double payout drain on ${ticketId}: ledgerSum=${ledgerSum}p > entitlement=${maxAllowed}p`;
      }
      if (st && ledgerSum !== st.paidPence) {
        return `ledger divergence on ${ticketId}: ledgerSum=${ledgerSum}p !== paidPence=${st.paidPence}p`;
      }
    }

    const totalDisbursed = storage.get<number>("totalDisbursedPence") ?? 0;
    if (totalDisbursed !== ledgerTotal || totalDisbursed !== stateTotal) {
      return `totalDisbursed=${totalDisbursed}p diverged from ledger=${ledgerTotal}p / state=${stateTotal}p`;
    }
    return true;
  },
};

/**
 * Hardened Delay Repay DST suite: atomically computes exact integer-pence delta from
 * `calculateDelayRepay` and persists idempotent claim + ledger entries before yielding.
 */
export function makeDelayRepayDstSuite(): DstSuite<DelayBurstCommand, undefined, DelayRepayReply> {
  return {
    name: "open-gbr.delay-repay-zero-double-payout",
    boot: () => undefined,
    generate: generateDelayBurstWorkload,
    handle: function* (ctx: DstContext<undefined>, msg: DelayBurstCommand) {
      const eventKey = `evt:${msg.ticketId}:${msg.eventId}`;
      const ticketKey = `ticket:${msg.ticketId}`;
      const prev = ctx.storage.get<TicketDelayState>(ticketKey);

      if (ctx.storage.get<boolean>(eventKey)) {
        return {
          disbursedPence: pence(0),
          cumulativePaidPence: pence(prev?.paidPence ?? 0),
          deduplicated: true,
        };
      }

      const maxDelayMinutes = Math.max(prev?.maxDelayMinutes ?? 0, msg.delayMinutes);
      const entitlement = calculateDelayRepay({
        delayMinutes: maxDelayMinutes,
        singleLegPence: msg.singleLegPence,
        isReturnTicket: msg.isReturnTicket,
        scheme: msg.scheme,
      }).refundPence;
      const alreadyPaid = prev?.paidPence ?? pence(0);
      const delta = pence(entitlement > alreadyPaid ? entitlement - alreadyPaid : 0);
      const nextPaid = pence(alreadyPaid + delta);

      // Atomic durable commit before yield so crashes or concurrent retries never double-pay.
      ctx.storage.put(eventKey, true);
      ctx.storage.put(ticketKey, {
        maxDelayMinutes,
        paidPence: nextPaid,
        singleLegPence: msg.singleLegPence,
        isReturnTicket: msg.isReturnTicket,
        scheme: msg.scheme,
      } satisfies TicketDelayState);

      if (delta > 0) {
        const seq = (ctx.storage.get<number>("payoutSeq") ?? 0) + 1;
        ctx.storage.put("payoutSeq", seq);
        ctx.storage.put(`payout:${seq}`, {
          ticketId: msg.ticketId,
          eventId: msg.eventId,
          amountPence: delta,
        } satisfies PayoutLedgerEntry);
        const total = (ctx.storage.get<number>("totalDisbursedPence") ?? 0) + delta;
        ctx.storage.put("totalDisbursedPence", total);
      }

      yield;
      return {
        disbursedPence: delta,
        cumulativePaidPence: nextPaid,
        deduplicated: false,
      };
    },
    invariants: delayRepayInvariants,
  };
}

/**
 * Deliberate negative mutant: yields between reading `paidPence` and writing the payout ledger
 * and omits event-id deduplication, allowing concurrent Darwin bursts / crash retries to double-drain.
 */
export function makeBuggyDelayRepayMutantSuite(): DstSuite<DelayBurstCommand, undefined, DelayRepayReply> {
  return {
    name: "open-gbr.delay-repay-double-drain-mutant",
    boot: () => undefined,
    generate: generateDelayBurstWorkload,
    handle: function* (ctx: DstContext<undefined>, msg: DelayBurstCommand) {
      const ticketKey = `ticket:${msg.ticketId}`;
      const observed = ctx.storage.get<TicketDelayState>(ticketKey);
      const calc = calculateDelayRepay({
        delayMinutes: msg.delayMinutes,
        singleLegPence: msg.singleLegPence,
        isReturnTicket: msg.isReturnTicket,
        scheme: msg.scheme,
      });
      if (!calc.eligible) {
        return {
          disbursedPence: pence(0),
          cumulativePaidPence: pence(observed?.paidPence ?? 0),
          deduplicated: false,
        };
      }
      // BUG: yield before persisting payout & pay full refund without idempotency key!
      yield;
      const latest = ctx.storage.get<TicketDelayState>(ticketKey);
      const nextPaid = pence((latest?.paidPence ?? 0) + calc.refundPence);
      const maxDelayMinutes = Math.max(latest?.maxDelayMinutes ?? 0, msg.delayMinutes);
      ctx.storage.put(ticketKey, {
        maxDelayMinutes,
        paidPence: nextPaid,
        singleLegPence: msg.singleLegPence,
        isReturnTicket: msg.isReturnTicket,
        scheme: msg.scheme,
      } satisfies TicketDelayState);
      const seq = (ctx.storage.get<number>("payoutSeq") ?? 0) + 1;
      ctx.storage.put("payoutSeq", seq);
      ctx.storage.put(`payout:${seq}`, {
        ticketId: msg.ticketId,
        eventId: msg.eventId,
        amountPence: calc.refundPence,
      } satisfies PayoutLedgerEntry);
      const total = (ctx.storage.get<number>("totalDisbursedPence") ?? 0) + calc.refundPence;
      ctx.storage.put("totalDisbursedPence", total);
      return {
        disbursedPence: calc.refundPence,
        cumulativePaidPence: nextPaid,
        deduplicated: false,
      };
    },
    invariants: delayRepayInvariants,
  };
}

/** Ways to be paid more than the fare by mixing a refund with Delay Repay. Each has to be caught by the invariant named. */
const AFTERCARE_DRAINS: readonly (readonly [AftercareNegativeMutant, string])[] = [
  ["refund-ignores-delay-repay", "payouts-never-exceed-the-fare"],
  ["void-ticket-still-pays", "void-tickets-pay-nothing-more"],
  ["change-skips-recheck", "void-tickets-pay-nothing-more"],
];

/**
 * Scenario 3: Double Delay Repay Refund Drain under concurrent Darwin bursts + mid-write crashes, and refunds and changes
 * raced against Delay Repay to draw more than 100% of a fare.
 */
export function runScenario3DelayRepayDrain(dstSeeds = DEFAULT_DST_SEEDS): ThreatScenarioResult {
  const startedAt = performance.now();

  const hardenedReport = HeraDst.run(makeDelayRepayDstSuite(), {
    seeds: { start: 1, count: dstSeeds },
  });

  const mutantReport = HeraDst.run(makeBuggyDelayRepayMutantSuite(), {
    seeds: { start: 1, count: dstSeeds },
  });

  const aftercareReport = runAftercareDst({ count: dstSeeds });
  const survivors = AFTERCARE_DRAINS.filter(([mutant, invariant]) => {
    const { status, shrunkCounterexample } = runAftercareDst({ count: dstSeeds, mutant });
    return status !== "fail" || shrunkCounterexample?.invariantViolated !== invariant;
  }).map(([mutant]) => mutant);

  const shrunk = mutantReport.shrunkCounterexample;
  const mutantKilled =
    mutantReport.status === "fail" && shrunk !== undefined && shrunk.minimalSteps.length > 0 && survivors.length === 0;

  const vectors: AttackVectorCheck[] = [
    {
      name: "delay-repay-1000-seed-darwin-burst-idempotency",
      blocked: hardenedReport.status === "pass" && hardenedReport.seedsRun === dstSeeds,
      defenseLayer: "Hera DST + calculateDelayRepay",
      evidence:
        hardenedReport.status === "pass"
          ? `0 double payouts across ${hardenedReport.seedsRun} fault-injected seeds (${Math.round(hardenedReport.durationMs)}ms)`
          : `FAILED at seed ${hardenedReport.shrunkCounterexample?.seed ?? "?"}: ${hardenedReport.shrunkCounterexample?.detail ?? "unknown"}`,
    },
    {
      name: "refund-plus-delay-repay-over-100-percent",
      blocked: aftercareReport.status === "pass" && aftercareReport.seedsRun === dstSeeds,
      defenseLayer: "Hera DST + one payout cap per ticket",
      evidence:
        aftercareReport.status === "pass"
          ? `refunds, changes and Delay Repay raced over ${aftercareReport.seedsRun} seeds; no ticket paid back more than its fare`
          : `FAILED at seed ${aftercareReport.shrunkCounterexample?.seed ?? "?"}: ${aftercareReport.shrunkCounterexample?.detail ?? "unknown"}`,
    },
  ];

  return {
    id: "S3-delay-repay-double-drain",
    title: "Double Delay Repay Refund Drain (Darwin Bursts)",
    layer: "Hera DST (1,000 seeds)",
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: hardenedReport.seedsRun + aftercareReport.seedsRun,
    vectors,
    mutant: {
      mutantName: "delay-repay-non-idempotent-yield-race",
      killed: mutantKilled,
      mechanism: "hera-dst-shrink",
      evidence: survivors.length > 0
        ? `aftercare mutants survived: ${survivors.join(", ")}`
        : shrunk
        ? `killed at seed ${shrunk.seed} (${shrunk.invariantViolated}: ${shrunk.detail}; shrunk to ${shrunk.minimalSteps.length} steps); also killed ${AFTERCARE_DRAINS.map(([name]) => name).join(", ")}`
        : "mutant unexpectedly survived DST",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
