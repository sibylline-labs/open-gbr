import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";

export type DelayRepayScheme = "dr15" | "dr30";

export type DelayRepayCommand =
  | {
      readonly op: "issue-ticket";
      readonly ticketId: string;
      readonly singleLegPence: number;
      readonly isReturn: boolean;
      readonly scheme: DelayRepayScheme;
    }
  | {
      readonly op: "claim";
      readonly claimId: string;
      readonly ticketId: string;
      readonly legIndex: 0 | 1;
      readonly delayMinutes: 10 | 15 | 30 | 60 | 120;
    };

export interface DelayRepayReply {
  readonly accepted: boolean;
  readonly deltaPence: number;
  readonly reason: string;
}

export const DELAY_REPAY_NEGATIVE_MUTANTS = [
  "missing-reconcile-key",
  "check-then-yield-race",
  "upgrade-pays-full-instead-of-delta",
] as const;

export type DelayRepayNegativeMutant = (typeof DELAY_REPAY_NEGATIVE_MUTANTS)[number];
export type DelayRepayMutantMode = "none" | DelayRepayNegativeMutant;

export interface DelayRepayDstOptions {
  readonly mutant?: DelayRepayMutantMode;
  readonly claimCount?: number;
}

interface TicketRecord {
  readonly ticketId: string;
  readonly singleLegPence: number;
  readonly isReturn: boolean;
  readonly scheme: DelayRepayScheme;
  readonly maxCapPence: number;
}

interface PayoutLedgerEntry {
  readonly reconcileKey: string;
  readonly ticketId: string;
  readonly legIndex: 0 | 1;
  readonly deltaPence: number;
  readonly settled: boolean;
}

interface RailDisbursement {
  readonly railKey: string;
  readonly ticketId: string;
  readonly legIndex: 0 | 1;
  readonly amountPence: number;
}

function computeDelayEntitlementPence(ticket: TicketRecord, delayMinutes: number): {
  readonly bandMinutes: 0 | 15 | 30 | 60 | 120;
  readonly legEntitlementPence: number;
  readonly wholeTicket120: boolean;
} {
  if (delayMinutes < 15 || (ticket.scheme === "dr30" && delayMinutes < 30)) {
    return { bandMinutes: 0, legEntitlementPence: 0, wholeTicket120: false };
  }
  if (delayMinutes >= 120) {
    return { bandMinutes: 120, legEntitlementPence: ticket.maxCapPence, wholeTicket120: true };
  }
  if (delayMinutes >= 60) {
    return { bandMinutes: 60, legEntitlementPence: ticket.singleLegPence, wholeTicket120: false };
  }
  if (delayMinutes >= 30) {
    return {
      bandMinutes: 30,
      legEntitlementPence: Math.floor((ticket.singleLegPence + 1) / 2),
      wholeTicket120: false,
    };
  }
  return {
    bandMinutes: 15,
    legEntitlementPence: Math.floor((ticket.singleLegPence + 3) / 4),
    wholeTicket120: false,
  };
}

/**
 * Deterministic UK Delay Repay 15/30 two-node DST suite (`main` TIS ledger + `payout-rail` peer):
 * proves that under crashes, duplicates, reordered retries, timeout-after-mutation, and progressive
 * delay escalations (e.g. 15 min -> 60 min -> 120 min), no ticket leg is ever double-paid, total
 * payouts never exceed the ticket's fare cap, and the TIS ledger agrees with the payout rail.
 */
export function makeDelayRepayDstSuite(
  options?: DelayRepayDstOptions,
): DstSuite<DelayRepayCommand, undefined, DelayRepayReply> {
  const mutant: DelayRepayMutantMode = options?.mutant ?? "none";
  const claimCount = options?.claimCount ?? 20;
  const ticketCount = 4;

  return {
    name: mutant === "none" ? "open-gbr.delay-repay-no-double-payout" : `open-gbr.delay-repay-no-double-payout:${mutant}`,
    boot: () => undefined,
    generate: (random) => {
      const commands: Array<{ readonly actor: string; readonly message: DelayRepayCommand }> = [];
      const delays: readonly (10 | 15 | 30 | 60 | 120)[] = [10, 15, 30, 60, 120];
      const fares = [1250, 3199, 4101, 6755, 9250];
      const ticketIds: string[] = [];

      for (let t = 0; t < ticketCount; t++) {
        const ticketId = `ZZ00000000${t + 1}`;
        ticketIds.push(ticketId);
        commands.push({
          actor: "tis-issuer",
          message: {
            op: "issue-ticket",
            ticketId,
            singleLegPence: random.pick(fares),
            isReturn: random.chance(0.5),
            scheme: random.chance(0.7) ? ("dr15" as const) : ("dr30" as const),
          },
        });
      }

      for (let i = 0; i < claimCount; i++) {
        const ticketId = random.pick(ticketIds);
        const legIndex: 0 | 1 = random.chance(0.65) ? 0 : 1;
        const delayMinutes = random.pick(delays);
        commands.push({
          actor: i % 2 === 0 ? "darwin-auto" : `passenger-${i % 4}`,
          message: {
            op: "claim",
            claimId: `claim-${i}`,
            ticketId,
            legIndex,
            delayMinutes,
          },
        });
      }

      return commands;
    },
    handle: function* (ctx: DstContext<undefined>, msg: DelayRepayCommand) {
      if (msg.op === "issue-ticket") {
        const tKey = `ticket:${msg.ticketId}`;
        if (!ctx.storage.get<TicketRecord>(tKey)) {
          const maxCapPence = msg.isReturn ? msg.singleLegPence * 2 : msg.singleLegPence;
          ctx.storage.put(tKey, {
            ticketId: msg.ticketId,
            singleLegPence: msg.singleLegPence,
            isReturn: msg.isReturn,
            scheme: msg.scheme,
            maxCapPence,
          } satisfies TicketRecord);
        }
        return { accepted: true, deltaPence: 0, reason: "ticket-issued" };
      }

      const ticket = ctx.storage.get<TicketRecord>(`ticket:${msg.ticketId}`);
      if (!ticket) {
        return { accepted: false, deltaPence: 0, reason: "ticket-not-found" };
      }
      if (msg.legIndex === 1 && !ticket.isReturn) {
        return { accepted: false, deltaPence: 0, reason: "single-ticket-has-no-return-leg" };
      }

      const { bandMinutes, legEntitlementPence, wholeTicket120 } = computeDelayEntitlementPence(ticket, msg.delayMinutes);
      if (bandMinutes === 0 || legEntitlementPence <= 0) {
        return { accepted: false, deltaPence: 0, reason: "below-delay-threshold" };
      }

      const railStorage = ctx.peer("payout-rail").storage;

      // Deterministic reconcile key derived from (ticket, leg, band) so retries & duplicates converge.
      const reconcileKey = wholeTicket120
        ? `dr:${ticket.ticketId}:whole:b120`
        : `dr:${ticket.ticketId}:leg${msg.legIndex}:b${bandMinutes}`;
      const recStorageKey = `reconcile:${reconcileKey}`;
      const existingRec = ctx.storage.get<PayoutLedgerEntry>(recStorageKey);

      if (existingRec) {
        if (!existingRec.settled) {
          // Recover from crash between persisting reconcile key and confirming payout rail.
          const railKey =
            mutant === "missing-reconcile-key"
              ? `rail:${reconcileKey}:step${ctx.step}:a${ctx.attempt}`
              : `rail:${reconcileKey}`;
          if (!railStorage.get<RailDisbursement>(railKey)) {
            railStorage.put(railKey, {
              railKey,
              ticketId: ticket.ticketId,
              legIndex: existingRec.legIndex,
              amountPence: existingRec.deltaPence,
            } satisfies RailDisbursement);
          }
          yield;
          ctx.storage.put(recStorageKey, { ...existingRec, settled: true } satisfies PayoutLedgerEntry);
        }
        return { accepted: true, deltaPence: existingRec.deltaPence, reason: "idempotent-replay" };
      }

      const legPaidKey = `legPaid:${ticket.ticketId}:${msg.legIndex}`;
      const ticketPaidKey = `ticketPaid:${ticket.ticketId}`;
      const legPaid = ctx.storage.get<number>(legPaidKey) ?? 0;
      const ticketPaid = ctx.storage.get<number>(ticketPaidKey) ?? 0;

      let deltaPence: number;
      if (mutant === "upgrade-pays-full-instead-of-delta") {
        // Deliberate bug: pays the full band entitlement on delay escalation instead of subtracting prior payouts.
        deltaPence = legEntitlementPence;
      } else if (wholeTicket120) {
        deltaPence = Math.max(0, ticket.maxCapPence - ticketPaid);
      } else {
        const legRemaining = Math.max(0, legEntitlementPence - legPaid);
        const ticketRemaining = Math.max(0, ticket.maxCapPence - ticketPaid);
        deltaPence = Math.min(legRemaining, ticketRemaining);
      }

      if (deltaPence === 0) {
        return { accepted: false, deltaPence: 0, reason: "already-compensated-at-or-above-band" };
      }

      if (mutant === "check-then-yield-race") {
        // Deliberate bug: yields between checking legPaid/ticketPaid and reserving the payout lock.
        yield;
      }

      // Persist reconcile key and reserve cap atomically BEFORE contacting the payout rail.
      const nextLegPaid = (ctx.storage.get<number>(legPaidKey) ?? 0) + deltaPence;
      const nextTicketPaid = (ctx.storage.get<number>(ticketPaidKey) ?? 0) + deltaPence;
      ctx.storage.put(legPaidKey, nextLegPaid);
      ctx.storage.put(ticketPaidKey, nextTicketPaid);
      ctx.storage.put(recStorageKey, {
        reconcileKey,
        ticketId: ticket.ticketId,
        legIndex: msg.legIndex,
        deltaPence,
        settled: false,
      } satisfies PayoutLedgerEntry);

      yield;

      const railKey =
        mutant === "missing-reconcile-key"
          ? `rail:${reconcileKey}:step${ctx.step}:a${ctx.attempt}`
          : `rail:${reconcileKey}`;
      if (!railStorage.get<RailDisbursement>(railKey)) {
        railStorage.put(railKey, {
          railKey,
          ticketId: ticket.ticketId,
          legIndex: msg.legIndex,
          amountPence: deltaPence,
        } satisfies RailDisbursement);
      }

      yield;

      ctx.storage.put(recStorageKey, {
        reconcileKey,
        ticketId: ticket.ticketId,
        legIndex: msg.legIndex,
        deltaPence,
        settled: true,
      } satisfies PayoutLedgerEntry);

      return { accepted: true, deltaPence, reason: "payout-settled" };
    },
    invariants: {
      "payout-never-exceeds-ticket-cap": (world) => {
        const storage = world.node().storage;
        const rail = world.node("payout-rail").storage;
        const tickets = new Map<string, TicketRecord>(
          storage.list<TicketRecord>("ticket:").map(([, t]) => [t.ticketId, t]),
        );

        const railSumByTicket = new Map<string, number>();
        for (const [, payout] of rail.list<RailDisbursement>("rail:")) {
          if (!Number.isSafeInteger(payout.amountPence) || payout.amountPence <= 0) {
            return `non-integer or non-positive payout ${payout.amountPence} on ${payout.railKey}`;
          }
          railSumByTicket.set(payout.ticketId, (railSumByTicket.get(payout.ticketId) ?? 0) + payout.amountPence);
        }

        for (const [ticketId, ticket] of tickets) {
          const ledgerPaid = storage.get<number>(`ticketPaid:${ticketId}`) ?? 0;
          const railPaid = railSumByTicket.get(ticketId) ?? 0;
          if (ledgerPaid < 0 || ledgerPaid > ticket.maxCapPence) {
            return `ledgerPaid=${ledgerPaid}p exceeds ticket cap=${ticket.maxCapPence}p for ${ticketId}`;
          }
          if (railPaid > ticket.maxCapPence) {
            return `railPaid=${railPaid}p exceeds ticket cap=${ticket.maxCapPence}p for ${ticketId}`;
          }
        }
        return true;
      },
      "no-duplicate-rail-payout-per-reconcile-key": (world) => {
        const rail = world.node("payout-rail").storage;
        const seenBaseKey = new Set<string>();
        for (const [, payout] of rail.list<RailDisbursement>("rail:")) {
          const base = payout.railKey.replace(/:step\d+:a\d+$/, "");
          if (seenBaseKey.has(base)) {
            return `duplicate payout disbursed on payout-rail for ${base}`;
          }
          seenBaseKey.add(base);
        }
        return true;
      },
    },
    settled: {
      "ledger-matches-payout-rail": (world) => {
        const storage = world.node().storage;
        const rail = world.node("payout-rail").storage;

        const railByTicket = new Map<string, number>();
        let railTotal = 0;
        for (const [, payout] of rail.list<RailDisbursement>("rail:")) {
          railByTicket.set(payout.ticketId, (railByTicket.get(payout.ticketId) ?? 0) + payout.amountPence);
          railTotal += payout.amountPence;
        }

        let ledgerTotal = 0;
        for (const [, rec] of storage.list<PayoutLedgerEntry>("reconcile:")) {
          if (!rec.settled) {
            return `unsettled reconcile record ${rec.reconcileKey} left after all deliveries settled`;
          }
          ledgerTotal += rec.deltaPence;
        }

        if (ledgerTotal !== railTotal) {
          return `ledgerTotal=${ledgerTotal}p diverged from railTotal=${railTotal}p`;
        }
        for (const [, ticket] of storage.list<TicketRecord>("ticket:")) {
          const ledgerPaid = storage.get<number>(`ticketPaid:${ticket.ticketId}`) ?? 0;
          const railPaid = railByTicket.get(ticket.ticketId) ?? 0;
          if (ledgerPaid !== railPaid) {
            return `ticket ${ticket.ticketId}: ledgerPaid=${ledgerPaid}p != railPaid=${railPaid}p`;
          }
        }
        return true;
      },
    },
  };
}

export function runDelayRepayDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: DelayRepayMutantMode;
}): DstReport<DelayRepayCommand> {
  const start = options?.startSeed ?? 1;
  const count = options?.count ?? 1_000;
  return HeraDst.run(
    makeDelayRepayDstSuite(options?.mutant !== undefined ? { mutant: options.mutant } : undefined),
    { seeds: { start, count } },
  );
}
