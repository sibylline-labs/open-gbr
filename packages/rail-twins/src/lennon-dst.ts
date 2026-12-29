import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";
import { allocateMultiTocRevenuePence, type TocWeightShare } from "./twins.ts";

export interface SplitLegSpec {
  readonly farePence: number;
  readonly shares: readonly TocWeightShare[];
}

export type LennonDstCommand =
  | {
      readonly op: "book-split-ticket";
      readonly ticketId: string;
      readonly legs: readonly SplitLegSpec[];
    }
  | {
      readonly op: "post-delay-repay";
      readonly claimId: string;
      readonly ticketId: string;
      readonly delayedToc: string;
      readonly refundPence: number;
    }
  | {
      readonly op: "export-lennon-batch";
      readonly batchKey: string;
    };

export interface LennonDstReply {
  readonly accepted: boolean;
  readonly postedPence: number;
  readonly reason: string;
}

export const LENNON_NEGATIVE_MUTANTS = [
  "float-round-toc-split",
  "unbalanced-delay-repay",
  "duplicate-batch-export-no-reconcile-key",
] as const;

export type LennonNegativeMutant = (typeof LENNON_NEGATIVE_MUTANTS)[number];
export type LennonMutantMode = "none" | LennonNegativeMutant;

export interface LennonDstOptions {
  readonly mutant?: LennonMutantMode;
  readonly operationCount?: number;
}

interface JournalLine {
  readonly account: string;
  readonly tocCode: string;
  readonly side: "debit" | "credit";
  readonly amountPence: number;
}

interface JournalPosting {
  readonly postingId: string;
  readonly kind: "ticket_sale" | "delay_repay";
  readonly ticketId: string;
  readonly grossPence: number;
  readonly lines: readonly JournalLine[];
  readonly exportedBatchKey: string | null;
}

interface ExportBatchRecord {
  readonly batchKey: string;
  readonly reconcileKey: string;
  readonly postingIds: readonly string[];
  readonly totalDebitPence: number;
  readonly totalCreditPence: number;
  readonly settled: boolean;
}

interface ClearingBatchRecord {
  readonly clearingKey: string;
  readonly batchKey: string;
  readonly totalDebitPence: number;
  readonly totalCreditPence: number;
  readonly postingCount: number;
}

const TOC_CODES = ["GW", "VT", "GR", "XC", "SR", "TP"] as const;

function naiveFloatRoundSplit(farePence: number, shares: readonly TocWeightShare[]): readonly { readonly tocCode: string; readonly pence: number }[] {
  const totalWeight = shares.reduce((acc, s) => acc + s.weight, 0);
  // Deliberate bug: independent rounding loses or creates 1p on non-divisible splits (e.g. 100p / 3 -> 99p).
  return shares.map((s) => ({
    tocCode: s.tocCode,
    pence: Math.round((farePence * s.weight) / totalWeight),
  }));
}

/**
 * Deterministic double-entry `LENNON` nightly revenue-allocation & Delay Repay settlement DST suite:
 * proves across 1,000 seeds that multi-TOC split-ticket revenue apportionment conserves exact integer
 * pence with zero rounding drift, every double-entry posting balances, Delay Repay never exceeds
 * ticket revenue, and nightly LENNON clearing batches settle exactly once under crash/retry races.
 */
export function makeLennonValueConservationDstSuite(
  options?: LennonDstOptions,
): DstSuite<LennonDstCommand, undefined, LennonDstReply> {
  const mutant: LennonMutantMode = options?.mutant ?? "none";
  const opCount = options?.operationCount ?? 18;

  return {
    name:
      mutant === "none"
        ? "open-gbr.lennon-double-entry-value-conservation"
        : `open-gbr.lennon-double-entry-value-conservation:${mutant}`,
    boot: () => undefined,
    generate: (random) => {
      const commands: Array<{ readonly actor: string; readonly message: LennonDstCommand }> = [];
      const ticketIds: string[] = [];
      const oddFares = [100, 333, 1001, 2455, 4101, 7777];
      const weightPatterns: readonly (readonly number[])[] = [
        [1, 1, 1],
        [2, 3, 4],
        [3, 7, 11],
        [1, 2],
      ];

      for (let i = 0; i < opCount; i++) {
        const roll = random.int(0, 9);
        if (ticketIds.length === 0 || roll < 5) {
          const ticketId = `ZZLENNON${String(i).padStart(3, "0")}`;
          ticketIds.push(ticketId);
          const legCount = random.int(1, 3);
          const legs: SplitLegSpec[] = [];
          for (let l = 0; l < legCount; l++) {
            const weights = random.pick(weightPatterns);
            const startToc = random.int(0, TOC_CODES.length - 1);
            const shares: TocWeightShare[] = weights.map((w, idx) => ({
              tocCode: TOC_CODES[(startToc + idx) % TOC_CODES.length]!,
              weight: w,
            }));
            legs.push({ farePence: random.pick(oddFares), shares });
          }
          commands.push({
            actor: `buyer-${i % 4}`,
            message: { op: "book-split-ticket", ticketId, legs },
          });
        } else if (roll < 8) {
          const ticketId = random.pick(ticketIds);
          commands.push({
            actor: "darwin-repay",
            message: {
              op: "post-delay-repay",
              claimId: `dr-${i}`,
              ticketId,
              delayedToc: random.pick(TOC_CODES),
              refundPence: random.pick([25, 100, 250, 500]),
            },
          });
        } else {
          commands.push({
            actor: "lennon-cron",
            message: { op: "export-lennon-batch", batchKey: `nightly-${i}` },
          });
        }
      }

      // Final nightly settlement export guarantees every run exercises batch export + clearing reconciliation.
      commands.push({
        actor: "lennon-cron",
        message: { op: "export-lennon-batch", batchKey: "nightly-final" },
      });

      return commands;
    },
    handle: function* (ctx: DstContext<undefined>, msg: LennonDstCommand) {
      if (msg.op === "book-split-ticket") {
        const postingKey = `posting:sale:${msg.ticketId}`;
        const existing = ctx.storage.get<JournalPosting>(postingKey);
        if (existing) {
          return { accepted: true, postedPence: existing.grossPence, reason: "idempotent-sale" };
        }

        const tocTotals = new Map<string, number>();
        let grossPence = 0;
        for (const leg of msg.legs) {
          grossPence += leg.farePence;
          const splits =
            mutant === "float-round-toc-split"
              ? naiveFloatRoundSplit(leg.farePence, leg.shares)
              : allocateMultiTocRevenuePence(leg.farePence, leg.shares);
          for (const split of splits) {
            tocTotals.set(split.tocCode, (tocTotals.get(split.tocCode) ?? 0) + split.pence);
          }
        }

        const lines: JournalLine[] = [
          { account: "passenger:cash", tocCode: "ZZ", side: "debit", amountPence: grossPence },
        ];
        for (const [tocCode, amountPence] of [...tocTotals.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
          if (amountPence > 0) {
            lines.push({ account: `toc:${tocCode}:revenue`, tocCode, side: "credit", amountPence });
          }
        }

        ctx.storage.put(postingKey, {
          postingId: `sale:${msg.ticketId}`,
          kind: "ticket_sale",
          ticketId: msg.ticketId,
          grossPence,
          lines,
          exportedBatchKey: null,
        } satisfies JournalPosting);
        ctx.storage.put(`ticketGross:${msg.ticketId}`, grossPence);
        yield;
        return { accepted: true, postedPence: grossPence, reason: "sale-posted" };
      }

      if (msg.op === "post-delay-repay") {
        const postingKey = `posting:dr:${msg.claimId}`;
        const existing = ctx.storage.get<JournalPosting>(postingKey);
        if (existing) {
          return { accepted: true, postedPence: existing.grossPence, reason: "idempotent-delay-repay" };
        }
        const ticketGross = ctx.storage.get<number>(`ticketGross:${msg.ticketId}`);
        if (ticketGross === undefined) {
          return { accepted: false, postedPence: 0, reason: "ticket-not-found" };
        }
        const alreadyRefunded = ctx.storage.get<number>(`ticketRefunded:${msg.ticketId}`) ?? 0;
        const delta = Math.min(msg.refundPence, Math.max(0, ticketGross - alreadyRefunded));
        if (delta <= 0) {
          return { accepted: false, postedPence: 0, reason: "ticket-already-fully-refunded" };
        }

        const lines: JournalLine[] =
          mutant === "unbalanced-delay-repay"
            ? // Deliberate bug: credits passenger without debiting delayed TOC liability.
              [{ account: "passenger:cash", tocCode: msg.delayedToc, side: "credit", amountPence: delta }]
            : [
                { account: `toc:${msg.delayedToc}:delay-repay`, tocCode: msg.delayedToc, side: "debit", amountPence: delta },
                { account: "passenger:cash", tocCode: msg.delayedToc, side: "credit", amountPence: delta },
              ];

        ctx.storage.put(postingKey, {
          postingId: `dr:${msg.claimId}`,
          kind: "delay_repay",
          ticketId: msg.ticketId,
          grossPence: delta,
          lines,
          exportedBatchKey: null,
        } satisfies JournalPosting);
        ctx.storage.put(`ticketRefunded:${msg.ticketId}`, alreadyRefunded + delta);
        yield;
        return { accepted: true, postedPence: delta, reason: "delay-repay-posted" };
      }

      // op === "export-lennon-batch"
      const lennonPeer = ctx.peer("lennon").storage;
      const batchStorageKey = `batch:${msg.batchKey}`;
      let batch = ctx.storage.get<ExportBatchRecord>(batchStorageKey);

      if (!batch) {
        const unexported = ctx.storage
          .list<JournalPosting>("posting:")
          .filter(([, p]) => p.exportedBatchKey === null)
          .toSorted(([a], [b]) => (a < b ? -1 : 1));

        if (unexported.length === 0) {
          return { accepted: false, postedPence: 0, reason: "nothing-to-export" };
        }

        let totalDebitPence = 0;
        let totalCreditPence = 0;
        const postingIds: string[] = [];
        for (const [k, posting] of unexported) {
          postingIds.push(posting.postingId);
          for (const line of posting.lines) {
            if (line.side === "debit") totalDebitPence += line.amountPence;
            else totalCreditPence += line.amountPence;
          }
          if (mutant !== "duplicate-batch-export-no-reconcile-key") {
            ctx.storage.put(k, { ...posting, exportedBatchKey: msg.batchKey } satisfies JournalPosting);
          }
        }

        batch = {
          batchKey: msg.batchKey,
          reconcileKey: `lennon-reconcile:${msg.batchKey}`,
          postingIds,
          totalDebitPence,
          totalCreditPence,
          settled: false,
        };
        if (mutant !== "duplicate-batch-export-no-reconcile-key") {
          // Persist reconcile key and frozen batch membership BEFORE yielding or contacting clearinghouse.
          ctx.storage.put(batchStorageKey, batch);
        }
      }

      if (batch.settled) {
        return { accepted: true, postedPence: batch.totalDebitPence, reason: "batch-already-settled" };
      }

      yield;

      const clearingKey =
        mutant === "duplicate-batch-export-no-reconcile-key"
          ? `clearing:${batch.batchKey}:step${ctx.step}:a${ctx.attempt}`
          : `clearing:${batch.reconcileKey}`;

      if (!lennonPeer.get<ClearingBatchRecord>(clearingKey)) {
        lennonPeer.put(clearingKey, {
          clearingKey,
          batchKey: batch.batchKey,
          totalDebitPence: batch.totalDebitPence,
          totalCreditPence: batch.totalCreditPence,
          postingCount: batch.postingIds.length,
        } satisfies ClearingBatchRecord);
      }

      yield;

      if (mutant === "duplicate-batch-export-no-reconcile-key") {
        // Deliberate bug: marks batch & postings exported ONLY after clearinghouse call + yield.
        for (const postingId of batch.postingIds) {
          const pKey = `posting:${postingId}`;
          const p = ctx.storage.get<JournalPosting>(pKey);
          if (p) ctx.storage.put(pKey, { ...p, exportedBatchKey: batch.batchKey } satisfies JournalPosting);
        }
      }
      ctx.storage.put(batchStorageKey, { ...batch, settled: true } satisfies ExportBatchRecord);

      return { accepted: true, postedPence: batch.totalDebitPence, reason: "batch-settled" };
    },
    invariants: {
      "every-posting-balanced-integer-pence": (world) => {
        const storage = world.node().storage;
        for (const [, posting] of storage.list<JournalPosting>("posting:")) {
          let debits = 0;
          let credits = 0;
          for (const line of posting.lines) {
            if (!Number.isSafeInteger(line.amountPence) || line.amountPence <= 0) {
              return `posting ${posting.postingId} has non-integer or non-positive line ${line.amountPence}`;
            }
            if (line.side === "debit") debits += line.amountPence;
            else credits += line.amountPence;
          }
          if (debits !== credits) {
            return `posting ${posting.postingId} out of balance: debits=${debits}p != credits=${credits}p`;
          }
          if (debits !== posting.grossPence) {
            return `posting ${posting.postingId} debits=${debits}p != grossPence=${posting.grossPence}p`;
          }
        }
        return true;
      },
      "global-double-entry-value-conservation": (world) => {
        const storage = world.node().storage;
        let totalDebits = 0;
        let totalCredits = 0;
        let grossTicketSales = 0;
        let tocRevenueCredits = 0;
        let delayRepayDebits = 0;
        let delayRepayPassengerCredits = 0;

        for (const [, posting] of storage.list<JournalPosting>("posting:")) {
          if (posting.kind === "ticket_sale") grossTicketSales += posting.grossPence;
          for (const line of posting.lines) {
            if (line.side === "debit") {
              totalDebits += line.amountPence;
              if (line.account.endsWith(":delay-repay")) delayRepayDebits += line.amountPence;
            } else {
              totalCredits += line.amountPence;
              if (line.account.endsWith(":revenue")) tocRevenueCredits += line.amountPence;
              if (line.account === "passenger:cash") delayRepayPassengerCredits += line.amountPence;
            }
          }
        }

        if (totalDebits !== totalCredits) {
          return `global ledger unbalanced: debits=${totalDebits}p != credits=${totalCredits}p`;
        }
        if (tocRevenueCredits !== grossTicketSales) {
          return `TOC revenue drift: tocRevenueCredits=${tocRevenueCredits}p != grossTicketSales=${grossTicketSales}p`;
        }
        if (delayRepayDebits !== delayRepayPassengerCredits) {
          return `Delay Repay drift: tocDebits=${delayRepayDebits}p != passengerCredits=${delayRepayPassengerCredits}p`;
        }
        return true;
      },
    },
    settled: {
      "lennon-clearing-agrees-with-ledger": (world) => {
        const storage = world.node().storage;
        const lennon = world.node("lennon").storage;

        const ledgerBatches = storage.list<ExportBatchRecord>("batch:").map(([, b]) => b);
        const clearingBatches = lennon.list<ClearingBatchRecord>("clearing:").map(([, c]) => c);

        let ledgerExportedDebit = 0;
        let ledgerExportedCredit = 0;
        for (const batch of ledgerBatches) {
          if (!batch.settled) {
            return `batch ${batch.batchKey} remained unsettled after all deliveries completed`;
          }
          ledgerExportedDebit += batch.totalDebitPence;
          ledgerExportedCredit += batch.totalCreditPence;
        }

        let clearingDebit = 0;
        let clearingCredit = 0;
        const seenBatchKeys = new Set<string>();
        for (const c of clearingBatches) {
          if (seenBatchKeys.has(c.batchKey)) {
            return `duplicate LENNON clearing settlement for batch ${c.batchKey}`;
          }
          seenBatchKeys.add(c.batchKey);
          clearingDebit += c.totalDebitPence;
          clearingCredit += c.totalCreditPence;
        }

        if (clearingDebit !== ledgerExportedDebit || clearingCredit !== ledgerExportedCredit) {
          return `LENNON clearing (${clearingDebit}p/${clearingCredit}p) diverged from TIS exported batches (${ledgerExportedDebit}p/${ledgerExportedCredit}p)`;
        }
        return true;
      },
    },
  };
}

export function runLennonValueConservationDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: LennonMutantMode;
}): DstReport<LennonDstCommand> {
  const start = options?.startSeed ?? 1;
  const count = options?.count ?? 1_000;
  return HeraDst.run(
    makeLennonValueConservationDstSuite(options?.mutant !== undefined ? { mutant: options.mutant } : undefined),
    { seeds: { start, count } },
  );
}
