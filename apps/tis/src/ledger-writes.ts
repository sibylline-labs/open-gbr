/** The writes a sale, a change, a refund and a Delay Repay claim share, and the reads that guard them. */
import { Effect } from "effect";
import { Hera, type HeraSqlClient, type HeraSyncTx, type SyncEffect } from "@sibylline-labs/hera";
import { SyncTx } from "@sibylline-labs/hera/durable-object";
import { verifier, type Minted } from "@sibylline-labs/hera/v1";
import { mintPence, type Pence, type TicketBand } from "../../../packages/rail-core/src/index.ts";
import {
  LENNON_ENTRY_KINDS,
  type LennonJournalLine,
  type RspSignedBarcode,
  type TocRevenueAllocation,
} from "../../../packages/rail-twins/src/index.ts";
import type { IssuedTicketPayload, QuotedTicketInput } from "./contract.ts";
import { TICKETS } from "./lifecycle.ts";
import { TisLedgerError, TisValidationError } from "./ports.ts";

const MAX_RECONCILE_KEY_LENGTH = 256;

const LONDON_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" });
const LONDON_CLOCK = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" });
/** The day it is for the railway, as `YYYY-MM-DD`. */
export const londonToday = Effect.sync(() => LONDON_DATE.format(Date.now()));

/** The Europe/London calendar date (`YYYY-MM-DD`) and minute past midnight (`0..1439`) of an instant. */
export function londonPurchaseClock(nowMs: number): { readonly purchaseDate: string; readonly purchaseTimeMinutes: number } {
  const [purchaseDate = "", hhmm = "00:00"] = LONDON_CLOCK.format(nowMs).split(" ");
  const [hh = "0", mm = "0"] = hhmm.split(":");
  return { purchaseDate, purchaseTimeMinutes: Number(hh) * 60 + Number(mm) };
}

export type ReconcileKind = "ticket_issue" | "delay_repay" | "lennon_export" | "ticket_refund" | "ticket_change";

/**
 * Anchored Hera verifier that transitions a reserved settlement into a minted `RailTicket#issued`.
 */
export const mintIssuedTicket = verifier(
  {
    name: "mint-issued-ticket",
    from: ["srn:obj:tis/settlement#reserved"],
    to: "srn:obj:tis/ticket#issued",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (payload: IssuedTicketPayload) => Effect.succeed(payload),
);

/** A key names one kind of request for good. */
export const requireKeyKind = (sql: Pick<HeraSyncTx, "query">, reconcileKey: string, kind: ReconcileKind) =>
  SyncTx.gen(function* () {
    const rows = yield* sql.query<{ readonly kind: string }>(
      "SELECT kind FROM tis_reconcile_keys WHERE reconcile_key = ?",
      [reconcileKey],
    );
    if (rows[0] !== undefined && rows[0].kind !== kind) {
      return yield* new TisLedgerError({ reason: "reconcile_key_reused" });
    }
  });

/**
 * A key names one request for good. Under another kind or another payload it is refused, never replayed.
 * Answers whether an earlier attempt under this key stopped before its commit.
 */
export const requireOwnKey = Hera.fn("Tis.requireOwnKey")(function* (
  db: HeraSqlClient,
  key: { readonly reconcileKey: string; readonly kind: ReconcileKind; readonly payloadJson: string },
) {
  if (key.reconcileKey.length === 0 || key.reconcileKey.length > MAX_RECONCILE_KEY_LENGTH) {
    return yield* new TisValidationError({ reason: "reconcile key must be 1 to 256 characters" });
  }
  if (!db.isInitialized()) return false;
  const rows = yield* db.query<{ readonly kind: string; readonly payload_json: string; readonly status: string }>(
    "SELECT kind, payload_json, status FROM tis_reconcile_keys WHERE reconcile_key = ?",
    [key.reconcileKey],
  );
  const held = rows[0];
  if (held && (held.kind !== key.kind || held.payload_json !== key.payloadJson)) {
    return yield* new TisLedgerError({ reason: "reconcile_key_reused" });
  }
  return held?.status === "pending";
});

/** No two tickets share a UTN or a seat hold, whatever state the other is in. */
export const requireUnclaimed = (sql: Pick<HeraSyncTx, "query">, utn: string, holdId: string | null) =>
  SyncTx.gen(function* () {
    const owners = yield* sql.query("SELECT 1 FROM tis_tickets WHERE utn = ? OR rars2_hold_id = ?", [utn, holdId]);
    if (owners.length > 0) return yield* new TisLedgerError({ reason: "new_ticket_or_hold_already_used" });
  });

export interface ReconcileKeyInput {
  readonly reconcileKey: string;
  readonly kind: ReconcileKind;
  readonly amountPence: Pence;
  readonly payloadJson: string;
  readonly createdAtMs: number;
}

/**
 * Persists a reconcile key in SQLite atomically BEFORE any money-moving external call
 * (`FinancialWorker` `mustPrecede` invariant). Refuses a key that another kind of request holds.
 */
export function writeReconcileKey<E = never>(
  db: HeraSqlClient,
  input: ReconcileKeyInput,
  /** Written in the same transaction. */
  also?: (tx: HeraSyncTx) => SyncEffect<void, E>,
) {
  return db.transactSync(function* (tx) {
    yield* requireKeyKind(tx, input.reconcileKey, input.kind);
    yield* tx.exec(
      `INSERT OR IGNORE INTO tis_reconcile_keys
       (reconcile_key, kind, amount_pence, status, payload_json, created_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      [input.reconcileKey, input.kind, input.amountPence, input.payloadJson, input.createdAtMs],
    );
    if (also !== undefined) yield* also(tx);
  });
}

export const TICKET_COLUMNS = `utn, reconcile_key, origin_crs, destination_crs, total_pence, is_return,
  delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, return_barcode_json, allocations_json, status, ticket_band, travel_date,
  ticket_code, departure_time, party_adults, party_children, party_railcard`;

export interface TicketRow {
  readonly utn: string;
  readonly reconcile_key: string;
  readonly origin_crs: string;
  readonly destination_crs: string;
  readonly total_pence: number;
  readonly is_return: number;
  readonly delay_repay_scheme: string;
  readonly rars2_hold_id: string | null;
  readonly tod_ctr: string | null;
  readonly barcode_json: string;
  readonly return_barcode_json: string | null;
  readonly allocations_json: string;
  readonly status: (typeof TICKETS.states)[number];
  readonly ticket_band: TicketBand | null;
  readonly travel_date: string | null;
  readonly ticket_code: string | null;
  readonly departure_time: string | null;
  readonly party_adults: number | null;
  readonly party_children: number | null;
  readonly party_railcard: string | null;
}

export interface JournalRow {
  readonly posting_id: string;
  readonly entry_kind: string;
  readonly toc_code: string;
  readonly account: string;
  readonly side: string;
  readonly amount_pence: number;
  readonly utn: string;
}

/** Reads stored journal rows back. A kind this code does not know is refused, never exported as a sale. */
export const readJournalLines = (rows: readonly JournalRow[]): Effect.Effect<LennonJournalLine[], TisLedgerError> =>
  Effect.forEach(rows, (r) => {
    const entryKind = LENNON_ENTRY_KINDS.find((kind) => kind === r.entry_kind);
    return entryKind === undefined
      ? Effect.fail(new TisLedgerError({ reason: "unknown_journal_entry_kind" }))
      : Effect.succeed({
          postingId: r.posting_id,
          entryKind,
          tocCode: r.toc_code,
          account: r.account,
          side: r.side === "debit" ? "debit" : "credit",
          amountPence: r.amount_pence,
          utn: r.utn,
        } satisfies LennonJournalLine);
  });

export interface TicketPayouts {
  readonly delayRepayPence: number;
  readonly refundedPence: number;
}

/** Everything already paid back on a ticket. */
export const readPayouts = (sql: Pick<HeraSyncTx, "query">, utn: string) =>
  SyncTx.gen(function* () {
    const rows = yield* sql.query<TicketPayouts>(
      `SELECT
         (SELECT COALESCE(SUM(delta_pence), 0) FROM tis_delay_repay_claims WHERE utn = ?) AS delayRepayPence,
         (SELECT COALESCE(SUM(gross_reversed_pence), 0) FROM tis_refunds WHERE utn = ?) AS refundedPence`,
      [utn, utn],
    );
    return rows[0] ?? { delayRepayPence: 0, refundedPence: 0 };
  });

/**
 * Re-reads, inside the transaction that pays, what the payout was priced on. Anything that moved
 * since refuses the whole transaction, so payouts never pass 100% of the fare.
 */
export const requireUnmoved = (tx: HeraSyncTx, utn: string, priced: TicketPayouts) =>
  SyncTx.gen(function* () {
    const rows = yield* tx.query<Pick<TicketRow, "status">>("SELECT status FROM tis_tickets WHERE utn = ?", [utn]);
    if (rows[0]?.status !== "issued") return yield* new TisLedgerError({ reason: "ticket_not_issued" });
    const now = yield* readPayouts(tx, utn);
    if (now.delayRepayPence !== priced.delayRepayPence || now.refundedPence !== priced.refundedPence) {
      return yield* new TisLedgerError({ reason: "ticket_payouts_moved" });
    }
  });

export const insertJournalLines = (
  tx: HeraSyncTx,
  reconcileKey: string,
  lines: readonly LennonJournalLine[],
  nowMs: number,
) =>
  SyncTx.gen(function* () {
    for (const line of lines) {
      yield* tx.exec(
        `INSERT INTO tis_lennon_journal
         (posting_id, batch_id, reconcile_key, entry_kind, toc_code, account, side, amount_pence, utn, created_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [line.postingId, reconcileKey, line.entryKind, line.tocCode, line.account, line.side, line.amountPence, line.utn, nowMs],
      );
    }
  });

export const completeReconcileKey = (tx: HeraSyncTx, reconcileKey: string) =>
  tx.exec("UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?", [reconcileKey]);

export const insertIssuedTicket = (
  tx: HeraSyncTx,
  issued: Minted<IssuedTicketPayload, "issued">,
  sale: { readonly quote: QuotedTicketInput; readonly band: TicketBand | null; readonly mandateId: string; readonly nowMs: number },
) =>
  TICKETS.insert(tx, {
    utn: issued.utn,
    reconcile_key: issued.reconcileKey,
    mandate_id: sale.mandateId,
    origin_crs: issued.originCrs,
    destination_crs: issued.destinationCrs,
    total_pence: issued.totalPence,
    is_return: sale.quote.isReturnTicket ? 1 : 0,
    delay_repay_scheme: sale.quote.delayRepayScheme,
    rars2_hold_id: issued.rars2HoldId,
    tod_ctr: issued.todCtr,
    barcode_json: JSON.stringify(issued.barcode),
    return_barcode_json: issued.returnBarcode === undefined ? null : JSON.stringify(issued.returnBarcode),
    allocations_json: JSON.stringify(issued.tocAllocations),
    status: "issued",
    created_at: sale.nowMs,
    ticket_code: sale.quote.ticketCode ?? null,
    ticket_band: sale.band,
    travel_date: sale.quote.validDate,
    departure_time: sale.quote.departureTime ?? null,
    party_adults: sale.quote.party?.adults ?? null,
    party_children: sale.quote.party?.children ?? null,
    party_railcard: sale.quote.party?.railcard ?? null,
  });

export const allocationsOf = (ticket: Pick<TicketRow, "allocations_json">) =>
  JSON.parse(ticket.allocations_json) as readonly TocRevenueAllocation[];

/** Rebuilds an issued ticket payload from its stored ledger row. */
export const ticketRowToPayload = (row: TicketRow) =>
  Effect.map(mintPence(row.total_pence), (totalPence): IssuedTicketPayload => ({
    utn: row.utn,
    reconcileKey: row.reconcile_key,
    originCrs: row.origin_crs,
    destinationCrs: row.destination_crs,
    totalPence,
    tocAllocations: allocationsOf(row),
    rars2HoldId: row.rars2_hold_id,
    todCtr: row.tod_ctr,
    barcode: JSON.parse(row.barcode_json) as RspSignedBarcode,
    ...(row.return_barcode_json === null ? {} : { returnBarcode: JSON.parse(row.return_barcode_json) as RspSignedBarcode }),
  }));
