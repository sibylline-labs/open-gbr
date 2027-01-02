import { Schema } from "effect";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { addPence, formatGbp, mintPence, type Pence } from "../../../packages/rail-core/src/index.ts";
import {
  allocateMultiTocRevenuePence,
  type LennonJournalLine,
  type TocRevenueAllocation,
} from "../../../packages/rail-twins/src/index.ts";

export class LennonBalanceError extends HeraError.define("LennonBalanceError", {
  code: "internal_error",
  status: 500,
  publicMessage: "LENNON double-entry settlement posting is out of balance",
  fields: {
    debitPence: Schema.Number,
    creditPence: Schema.Number,
  },
}) {}

export class LennonAllocationError extends HeraError.define("LennonAllocationError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Invalid multi-TOC split-ticket revenue allocation input",
  fields: {
    reason: Schema.String,
  },
}) {}

import type {
  LennonNightlyExport,
  SplitTicketLegInput,
  TocSettlementSummary,
} from "./contract.ts";

export type { LennonNightlyExport, SplitTicketLegInput, TocSettlementSummary };

export interface SplitRevenueResult {
  readonly totalFarePence: Pence;
  readonly perToc: readonly TocRevenueAllocation[];
}

/**
 * Verifies every line carries a positive safe integer pence amount and that
 * `sum(debits) === sum(credits)` (exact integer double-entry conservation).
 */
export const assertDoubleEntryBalanced = heraFn("Lennon.assertDoubleEntryBalanced")(function* (
  lines: readonly LennonJournalLine[],
) {
  let debitPence = 0;
  let creditPence = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amountPence) || line.amountPence <= 0) {
      return yield* new LennonBalanceError({ debitPence, creditPence });
    }
    if (line.side === "debit") debitPence += line.amountPence;
    else creditPence += line.amountPence;
  }
  if (debitPence !== creditPence || lines.length === 0) {
    return yield* new LennonBalanceError({ debitPence, creditPence });
  }
  const mintedDebit = yield* mintPence(debitPence);
  const mintedCredit = yield* mintPence(creditPence);
  return { totalDebitPence: mintedDebit, totalCreditPence: mintedCredit };
});

/**
 * Allocates multi-TOC split-ticket revenue across all journey legs in exact integer pence
 * with zero rounding drift (`sum(perToc.pence) === totalFarePence`).
 */
export const allocateSplitTicketRevenue = heraFn("Lennon.allocateSplitTicketRevenue")(function* (
  legs: readonly SplitTicketLegInput[],
) {
  if (legs.length === 0) {
    return yield* new LennonAllocationError({ reason: "split-ticket must contain at least one leg" });
  }

  let totalFarePence = yield* mintPence(0);
  const byToc = new Map<string, number>();

  for (const leg of legs) {
    if (!/^[A-Z]{3}$/.test(leg.originCrs) || !/^[A-Z]{3}$/.test(leg.destinationCrs)) {
      return yield* new LennonAllocationError({ reason: "leg origin/destination must be 3-letter CRS codes" });
    }
    const legFare = yield* mintPence(leg.farePence);
    if (leg.tocShares.length === 0) {
      return yield* new LennonAllocationError({ reason: "every leg requires at least one TOC apportionment weight" });
    }
    for (const share of leg.tocShares) {
      if (!/^[A-Z0-9]{2}$/.test(share.tocCode) || !Number.isSafeInteger(share.weight) || share.weight <= 0) {
        return yield* new LennonAllocationError({ reason: "invalid TOC code or apportionment weight" });
      }
    }

    const allocated = allocateMultiTocRevenuePence(legFare, leg.tocShares);
    totalFarePence = addPence(totalFarePence, legFare);
    for (const entry of allocated) {
      byToc.set(entry.tocCode, (byToc.get(entry.tocCode) ?? 0) + entry.pence);
    }
  }

  const perToc: TocRevenueAllocation[] = [...byToc.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([tocCode, pence]) => ({ tocCode, pence }));

  const allocatedTotal = perToc.reduce((acc, row) => acc + row.pence, 0);
  if (allocatedTotal !== totalFarePence) {
    return yield* new LennonBalanceError({ debitPence: totalFarePence, creditPence: allocatedTotal });
  }

  return { totalFarePence, perToc } satisfies SplitRevenueResult;
});

/**
 * Builds balanced double-entry LENNON journal lines for a multi-TOC split-ticket sale:
 * `DEBIT passenger:cash` for gross fare, `CREDIT toc:<TOC>:revenue` per TOC share.
 */
export const buildTicketSaleJournal = heraFn("Lennon.buildTicketSaleJournal")(function* (input: {
  readonly utn: string;
  readonly reconcileKey: string;
  readonly legs: readonly SplitTicketLegInput[];
}) {
  const allocation = yield* allocateSplitTicketRevenue(input.legs);
  if (allocation.totalFarePence <= 0) {
    return yield* new LennonAllocationError({ reason: "ticket sale total fare must exceed zero pence" });
  }

  const lines: LennonJournalLine[] = [
    {
      postingId: `${input.reconcileKey}:debit:passenger`,
      account: "passenger:cash",
      tocCode: "ZZ",
      side: "debit",
      amountPence: allocation.totalFarePence,
      utn: input.utn,
      entryKind: "ticket_sale",
    },
  ];

  for (const share of allocation.perToc) {
    if (share.pence > 0) {
      lines.push({
        postingId: `${input.reconcileKey}:credit:${share.tocCode}`,
        account: `toc:${share.tocCode}:revenue`,
        tocCode: share.tocCode,
        side: "credit",
        amountPence: share.pence,
        utn: input.utn,
        entryKind: "ticket_sale",
      });
    }
  }

  const totals = yield* assertDoubleEntryBalanced(lines);
  return {
    totalFarePence: allocation.totalFarePence,
    perToc: allocation.perToc,
    lines,
    ...totals,
  };
});

/**
 * Builds balanced double-entry LENNON journal lines for a UK Delay Repay payout:
 * `DEBIT toc:<TOC>:delay-repay` and `CREDIT passenger:cash` for the exact incremental delta pence.
 */
export const buildDelayRepayJournal = heraFn("Lennon.buildDelayRepayJournal")(function* (input: {
  readonly utn: string;
  readonly claimReconcileKey: string;
  readonly delayedToc: string;
  readonly deltaPence: number;
}) {
  if (!/^[A-Z0-9]{2}$/.test(input.delayedToc)) {
    return yield* new LennonAllocationError({ reason: "delayedToc must be a 2-character TOC code" });
  }
  const delta = yield* mintPence(input.deltaPence);
  if (delta <= 0) {
    return yield* new LennonAllocationError({ reason: "Delay Repay delta must exceed zero pence" });
  }

  const lines: LennonJournalLine[] = [
    {
      postingId: `${input.claimReconcileKey}:debit:${input.delayedToc}`,
      account: `toc:${input.delayedToc}:delay-repay`,
      tocCode: input.delayedToc,
      side: "debit",
      amountPence: delta,
      utn: input.utn,
      entryKind: "delay_repay",
    },
    {
      postingId: `${input.claimReconcileKey}:credit:passenger`,
      account: "passenger:cash",
      tocCode: input.delayedToc,
      side: "credit",
      amountPence: delta,
      utn: input.utn,
      entryKind: "delay_repay",
    },
  ];

  const totals = yield* assertDoubleEntryBalanced(lines);
  return { deltaPence: delta, lines, ...totals };
});

/** Splits `amountPence` across the TOCs in proportion to what each was credited when the ticket was sold. */
function reverseRevenue(
  amountPence: Pence,
  allocations: readonly TocRevenueAllocation[],
): readonly TocRevenueAllocation[] {
  const shares = allocations.filter(({ pence }) => pence > 0).map(({ tocCode, pence }) => ({ tocCode, weight: pence }));
  return allocateMultiTocRevenuePence(amountPence, shares).filter(({ pence }) => pence > 0);
}

/** A refund: every TOC gives back its share of the gross, the passenger gets the net, the retailer keeps the fee. */
export const buildTicketRefundJournal = heraFn("Lennon.buildTicketRefundJournal")(function* (input: {
  readonly utn: string;
  readonly refundReconcileKey: string;
  readonly allocations: readonly TocRevenueAllocation[];
  readonly grossPence: Pence;
  readonly adminFeePence: Pence;
  readonly netPence: Pence;
}) {
  const { utn, refundReconcileKey: key } = input;
  const lines: LennonJournalLine[] = reverseRevenue(input.grossPence, input.allocations).map(({ tocCode, pence }) => ({
    postingId: `${key}:debit:${tocCode}`,
    account: `toc:${tocCode}:revenue`,
    tocCode,
    side: "debit",
    amountPence: pence,
    utn,
    entryKind: "ticket_refund",
  }));
  lines.push({
    postingId: `${key}:credit:passenger`,
    account: "passenger:cash",
    tocCode: "ZZ",
    side: "credit",
    amountPence: input.netPence,
    utn,
    entryKind: "ticket_refund",
  });
  if (input.adminFeePence > 0) {
    lines.push({
      postingId: `${key}:credit:admin-fee`,
      account: "retailer:admin-fee",
      tocCode: "ZZ",
      side: "credit",
      amountPence: input.adminFeePence,
      utn,
      entryKind: "refund_admin_fee",
    });
  }
  yield* assertDoubleEntryBalanced(lines);
  return lines;
});

/**
 * A change: the old fare moves to the new ticket's TOCs, the passenger pays any difference and the fee.
 * When the new ticket is cheaper, only its fare moves, and the old ticket's TOCs keep the rest.
 */
export const buildTicketExchangeJournal = heraFn("Lennon.buildTicketExchangeJournal")(function* (input: {
  readonly exchangeReconcileKey: string;
  readonly oldUtn: string;
  readonly oldFarePence: Pence;
  readonly oldAllocations: readonly TocRevenueAllocation[];
  readonly newUtn: string;
  readonly newFarePence: Pence;
  readonly newAllocations: readonly TocRevenueAllocation[];
  readonly adminFeePence: Pence;
  readonly totalDuePence: Pence;
}) {
  const key = input.exchangeReconcileKey;
  const entryKind = "ticket_exchange";
  const moved = input.newFarePence < input.oldFarePence ? input.newFarePence : input.oldFarePence;
  const lines: LennonJournalLine[] = reverseRevenue(moved, input.oldAllocations).map(({ tocCode, pence }) => ({
    postingId: `${key}:debit:${tocCode}`,
    account: `toc:${tocCode}:revenue`,
    tocCode,
    side: "debit",
    amountPence: pence,
    utn: input.oldUtn,
    entryKind,
  }));
  if (input.totalDuePence > 0) {
    lines.push({
      postingId: `${key}:debit:passenger`,
      account: "passenger:cash",
      tocCode: "ZZ",
      side: "debit",
      amountPence: input.totalDuePence,
      utn: input.newUtn,
      entryKind,
    });
  }
  for (const { tocCode, pence } of input.newAllocations) {
    if (pence <= 0) continue;
    lines.push({
      postingId: `${key}:credit:${tocCode}`,
      account: `toc:${tocCode}:revenue`,
      tocCode,
      side: "credit",
      amountPence: pence,
      utn: input.newUtn,
      entryKind,
    });
  }
  if (input.adminFeePence > 0) {
    lines.push({
      postingId: `${key}:credit:admin-fee`,
      account: "retailer:admin-fee",
      tocCode: "ZZ",
      side: "credit",
      amountPence: input.adminFeePence,
      utn: input.newUtn,
      entryKind,
    });
  }
  yield* assertDoubleEntryBalanced(lines);
  return lines;
});

/** The same lines the other way round. A sale is given back as a refund, which is what each TOC's totals count it as. */
export const reverseJournal = (lines: readonly LennonJournalLine[]): LennonJournalLine[] =>
  lines.map((line) => ({
    ...line,
    postingId: `${line.postingId}:reversed`,
    side: line.side === "debit" ? "credit" : "debit",
    entryKind: line.entryKind === "ticket_sale" ? "ticket_refund" : line.entryKind,
  }));

/** What each TOC is owed, in TOC order. */
export const summariseTocSettlement = heraFn("Lennon.summariseTocSettlement")(function* (
  lines: readonly LennonJournalLine[],
) {
  const tocStats = new Map<string, { revenue: number; delayRepay: number; refunded: number; exchanged: number }>();
  for (const line of lines) {
    if (!line.account.startsWith("toc:")) continue;
    const cur = tocStats.get(line.tocCode) ?? { revenue: 0, delayRepay: 0, refunded: 0, exchanged: 0 };
    if (line.entryKind === "ticket_sale" && line.side === "credit") cur.revenue += line.amountPence;
    else if (line.entryKind === "delay_repay" && line.side === "debit") cur.delayRepay += line.amountPence;
    else if (line.entryKind === "ticket_refund" && line.side === "debit") cur.refunded += line.amountPence;
    else if (line.entryKind === "ticket_exchange") {
      cur.exchanged += line.side === "credit" ? line.amountPence : -line.amountPence;
    }
    tocStats.set(line.tocCode, cur);
  }

  const tocSummaries: TocSettlementSummary[] = [];
  for (const [tocCode, stat] of [...tocStats.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    tocSummaries.push({
      tocCode,
      revenueCreditPence: yield* mintPence(stat.revenue),
      delayRepayDebitPence: yield* mintPence(stat.delayRepay),
      ...(stat.refunded === 0 ? {} : { refundDebitPence: yield* mintPence(stat.refunded) }),
      ...(stat.exchanged === 0 ? {} : { exchangeNetPence: stat.exchanged }),
      netSettlementPence: stat.revenue - stat.delayRepay - stat.refunded + stat.exchanged,
    });
  }
  return tocSummaries;
});

/**
 * Computes per-TOC net settlement totals and renders pipe-delimited LENNON nightly export records
 * with exact integer-pence control totals.
 */
export const formatLennonNightlyExport = heraFn("Lennon.formatLennonNightlyExport")(function* (input: {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly externalRef: string;
  readonly lines: readonly LennonJournalLine[];
}) {
  const { totalDebitPence, totalCreditPence } = yield* assertDoubleEntryBalanced(input.lines);

  const tocSummaries = yield* summariseTocSettlement(input.lines);

  const records: string[] = [
    `HDR|LENNON|V1|${input.businessDate}|${input.batchId}|${input.externalRef}|${input.reconcileKey}`,
  ];
  for (const line of input.lines) {
    records.push(
      `TXN|${line.postingId}|${line.entryKind}|${line.utn}|${line.tocCode}|${line.account}|${line.side.toUpperCase()}|${line.amountPence}`,
    );
  }
  for (const summary of tocSummaries) {
    // A TOC with no refund or change keeps the record it always had.
    const refunded = summary.refundDebitPence === undefined ? "" : `|REFUND_P=${summary.refundDebitPence}`;
    const exchanged = summary.exchangeNetPence === undefined ? "" : `|EXCHANGE_NET_P=${summary.exchangeNetPence}`;
    records.push(
      `TOC|${summary.tocCode}|REVENUE_P=${summary.revenueCreditPence}|DELAY_REPAY_P=${summary.delayRepayDebitPence}|NET_P=${summary.netSettlementPence}${refunded}${exchanged}`,
    );
  }
  records.push(
    `TRL|LINES=${input.lines.length}|DEBIT_P=${totalDebitPence}|CREDIT_P=${totalCreditPence}|BALANCED=TRUE`,
  );

  return {
    batchId: input.batchId,
    reconcileKey: input.reconcileKey,
    businessDate: input.businessDate,
    externalRef: input.externalRef,
    totalDebitPence,
    totalCreditPence,
    totalDebitGbp: formatGbp(totalDebitPence),
    totalCreditGbp: formatGbp(totalCreditPence),
    lineCount: input.lines.length,
    tocSummaries,
    records,
  } satisfies LennonNightlyExport;
});
