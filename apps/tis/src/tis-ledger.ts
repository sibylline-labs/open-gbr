import { Effect, Schema, type Layer } from "effect";
import {
  Hera,
  HeraError,
  TenantDurableObject,
  type HeraErrorStatus,
  type HeraMigration,
  type HeraRpcResult,
  type HeraSqlClient,
  type HeraWireErrorCode,
} from "@sibylline-labs/hera";
import { HeraOperation } from "@sibylline-labs/hera/durable-object";
import { verifier, type Minted } from "@sibylline-labs/hera/v1";
import {
  addPence,
  buildTestRsps3001Header,
  calculateDelayRepay,
  InvalidPenceError,
  mintPence,
  type Pence,
} from "../../../packages/rail-core/src/index.ts";
import {
  createRailTwinSuite,
  type LennonJournalLine,
  type LennonSettledBatch,
} from "../../../packages/rail-twins/src/index.ts";
import {
  changeTicket,
  isTicketVoid,
  quoteChange,
  quoteRefund,
  readTicketFacts,
  refundTicket,
  settleVoidTicket,
  type TicketFacts,
  VoidTicket,
} from "./aftercare.ts";
import { amendAssist, AssistMessage, cancelAssist, clearExpiredAssist, readAssist, requestAssist, tellAssistDesk } from "./assist.ts";
import type {
  AssistAmend,
  AssistAsk,
  AssistRequest,
  ChangeQuote,
  ChangeQuoteRequest,
  ChangeTicketRequest,
  DarwinDelayEventClaimRequest,
  DarwinDelayRepayBatchReceipt,
  DelayRepayClaimReceipt,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssuedTicketPayload,
  IssueTicketRequest,
  LennonNightlyExport,
  OrderStatus,
  CollectedOrder,
  CollectOrderRequest,
  QuotedTicketInput,
  RecoveryQueue,
  RefundQuote,
  RefundQuoteRequest,
  RefundTicketRequest,
  ReservedSettlementPayload,
  ResolvedOrder,
  ResolveOrderRequest,
  TicketExchangeReceipt,
  TicketRefundReceipt,
  TisLedgerSummary,
  VerifiedSpendMandate,
} from "./contract.ts";
import { makeTestSignerTisPortsLayer } from "./eticket.ts";
import { checkSellable, reserveAndSign } from "./fulfilment.ts";
import {
  allocationsOf,
  completeReconcileKey,
  insertIssuedTicket,
  insertJournalLines,
  mintIssuedTicket,
  readJournalLines,
  readPayouts,
  requireKeyKind,
  requireOwnKey,
  requireUnclaimed,
  requireUnmoved,
  TICKET_COLUMNS,
  ticketRowToPayload,
  writeReconcileKey,
  type JournalRow,
  type TicketRow,
} from "./ledger-writes.ts";
import {
  assertDoubleEntryBalanced,
  buildDelayRepayJournal,
  buildTicketSaleJournal,
  formatLennonNightlyExport,
  LennonAllocationError,
  LennonBalanceError,
  summariseTocSettlement,
} from "./lennon.ts";
import {
  LennonExportPort,
  LennonExportPortError,
  Rars2PortError,
  RcsPortError,
  RspSigningPortError,
  TisLedgerError,
  TisMandateError,
  TisValidationError,
  TodPortError,
  type TisPorts,
} from "./ports.ts";
import {
  closeFirstAttempt,
  openOrder,
  type OrderBook,
  orderReconciling,
  collectOrder,
  readOrderStatus,
  readRecoveryQueue,
  recoverDueOrders,
  RECOVERY_MIGRATION,
  requireRepeatable,
  requireSameBuyer,
  resolveOrder,
  type Resume,
  settleOrder,
  type StoredOrder,
} from "./recovery.ts";
import {
  claimReviewAlert,
  failReviewAlert,
  markReviewAlertSent,
  REVIEW_ALERTS_MIGRATION,
  type ReviewAlertClaim,
} from "./review-alerts.ts";

export type {
  DarwinDelayEventClaimRequest,
  DarwinDelayRepayBatchReceipt,
  DelayRepayClaimReceipt,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssuedTicketPayload,
  IssueTicketRequest,
  QuotedTicketInput,
  ReservedSettlementPayload,
  TisLedgerSummary,
  VerifiedSpendMandate,
};

export { mintIssuedTicket, writeReconcileKey };

const CRS_CODE_RE = /^[A-Z]{3}$/;
const TOC_CODE_RE = /^[A-Z0-9]{2}$/;
const HALF_DAY_MINUTES = 720;
const CLOCK_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)\*?$/;
const LONDON_DATE_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function clockMinutes(text: string): number | null {
  const match = CLOCK_HHMM_RE.exec(text);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** Local calendar date a service was scheduled to depart, handling midnight wraparound. */
function serviceDepartureDate(observedAt: string, scheduledDeparture: string): string | null {
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs)) return null;
  const due = clockMinutes(scheduledDeparture);
  if (due === null) return null;
  const parts = new Map(LONDON_DATE_TIME.formatToParts(observedMs).map((p) => [p.type, p.value]));
  const year = parts.get("year");
  const month = parts.get("month");
  const day = parts.get("day");
  const hour = parts.get("hour");
  const minute = parts.get("minute");
  if (!year || !month || !day || !hour || !minute) return null;
  const now = clockMinutes(`${hour}:${minute}`);
  if (now === null) return null;
  const daysAway = due - now > HALF_DAY_MINUTES ? -1 : due - now < -HALF_DAY_MINUTES ? 1 : 0;
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + daysAway);
  return date.toISOString().slice(0, 10);
}

function toTisRpcFailure(err: unknown): HeraRpcResult<never> {
  if (err instanceof TisValidationError || err instanceof LennonAllocationError || err instanceof InvalidPenceError) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "invalid_request",
      message: err.publicMessage,
      fields: { reason: err instanceof InvalidPenceError ? err.publicMessage : err.reason },
    };
  }
  if (err instanceof TisMandateError) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      error: "forbidden",
      message: err.publicMessage,
      fields: { reason: err.reason },
    };
  }
  if (err instanceof TisLedgerError) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      error: "conflict",
      message: err.publicMessage,
      fields: { reason: err.reason },
    };
  }
  if (err instanceof LennonBalanceError) {
    return {
      ok: false,
      status: 500,
      code: "internal_error",
      error: "internal_error",
      message: err.publicMessage,
      fields: { debitPence: err.debitPence, creditPence: err.creditPence },
    };
  }
  if (
    err instanceof Rars2PortError ||
    err instanceof RcsPortError ||
    err instanceof TodPortError ||
    err instanceof RspSigningPortError ||
    err instanceof LennonExportPortError
  ) {
    const code: HeraWireErrorCode = "tis_unavailable";
    return {
      ok: false,
      status: 503,
      code,
      error: code,
      message: err.publicMessage,
      fields: { reasonCode: err.reasonCode, retryable: err.retryable },
    };
  }
  if (HeraError.is(err)) {
    const status: HeraErrorStatus = err.status;
    const code: HeraWireErrorCode = err.code;
    return {
      ok: false,
      status,
      code,
      error: code,
      message: err.publicMessage,
      ...(err.fields === undefined ? {} : { fields: err.fields }),
    };
  }
  return {
    ok: false,
    status: 503,
    code: "tis_unavailable",
    error: "tis_unavailable",
    message: "TIS ledger unavailable",
  };
}

export interface TisEnv {
  /** @pragma:key srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY */
  readonly TIS_ATTESTATION_KEY: string;
  readonly TisLedger: DurableObjectNamespace<TisLedger>;
  readonly EVENTS?: Queue;
  readonly EMAIL?: SendEmail;
  readonly EMAIL_FROM?: string;
  /** @pragma:key srn:secret:open-gbr-tis/OPERATOR_ALERT_EMAIL */
  readonly OPERATOR_ALERT_EMAIL?: string;
}

const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Anchored Hera verifier that validates mandate cap + double-entry balance and mints a
 * `Minted<ReservedSettlementPayload, "reserved">` value with zero type casts.
 */
export const reserveTicketSettlement = verifier(
  {
    name: "reserve-ticket-settlement",
    from: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
    to: "srn:obj:tis/settlement#reserved",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (input: {
    readonly batchId: string;
    readonly reconcileKey: string;
    readonly businessDate: string;
    readonly lines: readonly LennonJournalLine[];
    readonly mandate: VerifiedSpendMandate;
    readonly originCrs?: string;
    readonly destinationCrs?: string;
  }) =>
    Effect.gen(function* () {
      if (!DATE_ISO_RE.test(input.businessDate)) {
        return yield* new TisValidationError({ reason: "businessDate must be YYYY-MM-DD" });
      }
      if (!input.mandate.mandateId || !Number.isSafeInteger(input.mandate.maxPence) || input.mandate.maxPence <= 0) {
        return yield* new TisMandateError({ reason: "mandate missing positive integer maxPence" });
      }
      if (
        input.originCrs &&
        input.destinationCrs &&
        (input.originCrs !== input.mandate.allowedOriginCrs ||
          input.destinationCrs !== input.mandate.allowedDestinationCrs)
      ) {
        return yield* new TisMandateError({ reason: "CRS route does not match verified mandate predicate" });
      }
      const { totalDebitPence } = yield* assertDoubleEntryBalanced(input.lines);
      if (totalDebitPence > input.mandate.maxPence) {
        return yield* new TisMandateError({
          reason: `reserved amount ${totalDebitPence}p exceeds mandate cap ${input.mandate.maxPence}p`,
        });
      }
      return {
        batchId: input.batchId,
        reconcileKey: input.reconcileKey,
        businessDate: input.businessDate,
        totalPence: totalDebitPence,
        lines: input.lines,
      } satisfies ReservedSettlementPayload;
    }),
);

// ---------------------------------------------------------------------------
// FinancialWorker Reconcile-Before-Move-Money Helpers
// ---------------------------------------------------------------------------

/**
 * Submits a minted, reserved settlement batch to `LennonExportPort` (`maxRetries: 0`).
 * On `timeout_after_mutation`, reconciles via `findBatchByReconcileKey` instead of re-sending
 * under a new key so clearinghouse totals never double-settle.
 */
export function executePaymentRail(
  reserved: Minted<ReservedSettlementPayload, "reserved">,
): Effect.Effect<LennonSettledBatch & { readonly duplicate: boolean }, TisLedgerError, LennonExportPort> {
  return Effect.gen(function* () {
    const lennonPort = yield* LennonExportPort;
    const submitted = yield* lennonPort
      .submitSettlementBatch({
        batchId: reserved.batchId,
        reconcileKey: reserved.reconcileKey,
        businessDate: reserved.businessDate,
        lines: reserved.lines,
      })
      .pipe(
        Effect.catch((err) =>
          Effect.gen(function* () {
            if (err.reasonCode === "timeout_after_mutation") {
              const found = yield* lennonPort.findBatchByReconcileKey(reserved.reconcileKey).pipe(
                Effect.mapError((lookupErr) => new TisLedgerError({ reason: lookupErr.reasonCode })),
              );
              if (found) {
                return { ...found, duplicate: true };
              }
            }
            return yield* new TisLedgerError({ reason: err.reasonCode });
          }),
        ),
      );
    return submitted;
  });
}

// ---------------------------------------------------------------------------
// TisLedger Durable Object SQLite Schema Migrations
// ---------------------------------------------------------------------------

export const TIS_LEDGER_MIGRATIONS: ReadonlyArray<HeraMigration> = [
  {
    version: 1,
    name: "001_tis_ledger_core",
    sql: `
      CREATE TABLE tis_reconcile_keys (
        reconcile_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_tickets (
        utn TEXT PRIMARY KEY,
        reconcile_key TEXT NOT NULL UNIQUE,
        mandate_id TEXT NOT NULL,
        origin_crs TEXT NOT NULL,
        destination_crs TEXT NOT NULL,
        total_pence INTEGER NOT NULL,
        is_return INTEGER NOT NULL,
        delay_repay_scheme TEXT NOT NULL,
        rars2_hold_id TEXT,
        tod_ctr TEXT,
        barcode_json TEXT NOT NULL,
        allocations_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_delay_repay_claims (
        claim_reconcile_key TEXT PRIMARY KEY,
        utn TEXT NOT NULL,
        leg_index INTEGER NOT NULL,
        delay_minutes INTEGER NOT NULL,
        band_minutes INTEGER NOT NULL,
        delta_pence INTEGER NOT NULL,
        cumulative_paid_pence INTEGER NOT NULL,
        delayed_toc TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_lennon_journal (
        posting_id TEXT PRIMARY KEY,
        batch_id TEXT,
        reconcile_key TEXT NOT NULL,
        entry_kind TEXT NOT NULL,
        toc_code TEXT NOT NULL,
        account TEXT NOT NULL,
        side TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        utn TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_lennon_batches (
        batch_id TEXT PRIMARY KEY,
        reconcile_key TEXT NOT NULL UNIQUE,
        business_date TEXT NOT NULL,
        total_debit_pence INTEGER NOT NULL,
        total_credit_pence INTEGER NOT NULL,
        line_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        external_ref TEXT,
        exported_at INTEGER
      );
    `,
  },
  {
    // A ticket sold before this has no band or travel date. It follows Advance rules and cannot be changed.
    version: 2,
    name: "002_tis_aftercare",
    sql: [
      "ALTER TABLE tis_tickets ADD COLUMN ticket_code TEXT",
      "ALTER TABLE tis_tickets ADD COLUMN ticket_band TEXT CHECK (ticket_band IN ('advance', 'offPeak', 'anytime'))",
      "ALTER TABLE tis_tickets ADD COLUMN travel_date TEXT",
      "ALTER TABLE tis_tickets ADD COLUMN superseded_by_utn TEXT",
      "ALTER TABLE tis_tickets ADD COLUMN voided_at INTEGER",
      `CREATE TABLE tis_refunds (
        refund_reconcile_key TEXT PRIMARY KEY,
        utn TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('refunded', 'partially_refunded')),
        gross_reversed_pence INTEGER NOT NULL CHECK (gross_reversed_pence > 0),
        admin_fee_pence INTEGER NOT NULL CHECK (admin_fee_pence >= 0),
        net_refund_pence INTEGER NOT NULL CHECK (net_refund_pence = gross_reversed_pence - admin_fee_pence),
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      "CREATE INDEX tis_refunds_by_ticket ON tis_refunds (utn)",
      `CREATE TABLE tis_exchanges (
        exchange_reconcile_key TEXT PRIMARY KEY,
        old_utn TEXT NOT NULL UNIQUE,
        new_utn TEXT NOT NULL UNIQUE,
        old_fare_pence INTEGER NOT NULL,
        new_fare_pence INTEGER NOT NULL,
        fare_diff_pence INTEGER NOT NULL,
        admin_fee_pence INTEGER NOT NULL,
        total_due_pence INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    // A ticket sold before this has no train and no party on record. No late train counts as its own, and it cannot be changed.
    version: 3,
    name: "003_tis_booked_train_and_party",
    sql: [
      "ALTER TABLE tis_tickets ADD COLUMN departure_time TEXT",
      "ALTER TABLE tis_tickets ADD COLUMN party_adults INTEGER",
      "ALTER TABLE tis_tickets ADD COLUMN party_children INTEGER",
      "ALTER TABLE tis_tickets ADD COLUMN party_railcard TEXT",
    ],
  },
  {
    // What a passenger needs is health data, tied to a ticket and to nobody's name. A cancelled row holds none of it.
    version: 4,
    name: "004_tis_assist",
    sql: [
      `CREATE TABLE tis_assist_requests (
        request_id TEXT PRIMARY KEY,
        utn TEXT NOT NULL,
        leg TEXT NOT NULL CHECK (leg IN ('outward', 'return')),
        status TEXT NOT NULL CHECK (status IN ('submitted', 'confirmed', 'amended', 'pending_timeout', 'cancelled')),
        revision INTEGER NOT NULL CHECK (revision > 0),
        travel_date TEXT NOT NULL,
        wheelchair INTEGER NOT NULL CHECK (wheelchair IN (0, 1)),
        ramp_needed INTEGER NOT NULL CHECK (ramp_needed IN (0, 1)),
        visual_aid INTEGER NOT NULL CHECK (visual_aid IN (0, 1)),
        hearing_aid INTEGER NOT NULL CHECK (hearing_aid IN (0, 1)),
        notes TEXT NOT NULL CHECK (length(notes) <= 280),
        legs_json TEXT NOT NULL,
        sla_deadline_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (status <> 'cancelled' OR (notes = '' AND wheelchair + ramp_needed + visual_aid + hearing_aid = 0))
      )`,
      "CREATE UNIQUE INDEX tis_assist_one_live_per_leg ON tis_assist_requests (utn, leg) WHERE status <> 'cancelled'",
      "CREATE INDEX tis_assist_by_ticket ON tis_assist_requests (utn)",
    ],
  },
  RECOVERY_MIGRATION,
  REVIEW_ALERTS_MIGRATION,
  {
    // Open returns sign an outward (OUT:) and a return (RET:) barcode sharing one UTN (RSPS3001 §2.6.4).
    version: 7,
    name: "007_tis_return_barcode",
    sql: ["ALTER TABLE tis_tickets ADD COLUMN return_barcode_json TEXT"],
  },
];

interface ClaimRow {
  readonly claim_reconcile_key: string;
  readonly utn: string;
  readonly band_minutes: number;
  readonly delta_pence: number;
  readonly cumulative_paid_pence: number;
}

interface BatchRow {
  readonly batch_id: string;
  readonly reconcile_key: string;
  readonly business_date: string;
  readonly status: string;
  readonly external_ref: string | null;
}

interface DelayRepayPayout {
  readonly bandMinutes: 0 | 15 | 30 | 60 | 120;
  readonly deltaPence: Pence;
  readonly cumulativePaidPence: Pence;
  readonly priorTotalPaid: number;
  readonly refundedPence: number;
}

/** Looks up a previously committed Delay Repay claim and maps it to a duplicate receipt. */
function findDuplicateDelayRepayClaim(db: HeraSqlClient, claimReconcileKey: string) {
  return Effect.gen(function* () {
    const existingClaims = yield* db.query<ClaimRow>(
      `SELECT claim_reconcile_key, utn, band_minutes, delta_pence, cumulative_paid_pence
       FROM tis_delay_repay_claims WHERE claim_reconcile_key = ?`,
      [claimReconcileKey],
    );
    const existingClaim = existingClaims[0];
    if (!existingClaim) return null;
    const delta = yield* mintPence(existingClaim.delta_pence);
    const cumulative = yield* mintPence(existingClaim.cumulative_paid_pence);
    return {
      claimReconcileKey: existingClaim.claim_reconcile_key,
      utn: existingClaim.utn,
      eligible: delta > 0,
      bandMinutes: existingClaim.band_minutes as 0 | 15 | 30 | 60 | 120,
      deltaPence: delta,
      cumulativePaidPence: cumulative,
      duplicate: true,
    } satisfies DelayRepayClaimReceipt;
  });
}

/** Computes the capped incremental Delay Repay payout for a ticket leg after prior claims and refunds. */
function computeDelayRepayPayout(db: HeraSqlClient, ticket: TicketRow, legIndex: 0 | 1, delayMinutes: number) {
  return Effect.gen(function* () {
    const isReturn = ticket.is_return === 1;
    const singleLegPence = yield* mintPence(isReturn ? Math.floor((ticket.total_pence + 1) / 2) : ticket.total_pence);
    const calc = calculateDelayRepay({
      delayMinutes,
      singleLegPence,
      isReturnTicket: isReturn,
      scheme: ticket.delay_repay_scheme === "dr30" ? "dr30" : "dr15",
    });
    const priorRows = yield* db.query<{ readonly total_paid: number | null; readonly leg_paid: number | null }>(
      `SELECT
         COALESCE(SUM(delta_pence), 0) AS total_paid,
         COALESCE(SUM(CASE WHEN leg_index = ? THEN delta_pence ELSE 0 END), 0) AS leg_paid
       FROM tis_delay_repay_claims WHERE utn = ?`,
      [legIndex, ticket.utn],
    );
    const priorTotalPaid = priorRows[0]?.total_paid ?? 0;
    const priorLegPaid = priorRows[0]?.leg_paid ?? 0;
    const { refundedPence } = yield* readPayouts(db, ticket.utn);
    const maxCapPence = Math.max(0, ticket.total_pence - refundedPence);
    const rawDelta = !calc.eligible
      ? 0
      : calc.bandMinutes === 120
        ? Math.max(0, maxCapPence - priorTotalPaid)
        : Math.min(Math.max(0, calc.refundPence - priorLegPaid), Math.max(0, maxCapPence - priorTotalPaid));
    const deltaPence = yield* mintPence(rawDelta);
    const cumulativePaidPence = yield* mintPence(priorTotalPaid + deltaPence);
    return { bandMinutes: calc.bandMinutes, deltaPence, cumulativePaidPence, priorTotalPaid, refundedPence };
  });
}

/** Atomically commits a settled Delay Repay claim, its LENNON journal lines, reconcile key, and outbox event. */
function commitDelayRepayClaim(
  db: HeraSqlClient,
  input: DelayRepayPayout & {
    readonly claimReconcileKey: string;
    readonly utn: string;
    readonly legIndex: 0 | 1;
    readonly delayMinutes: number;
    readonly delayedToc: string;
    readonly journalLines: readonly LennonJournalLine[];
    readonly nowMs: number;
    readonly eventId?: string;
  },
) {
  return db.transactWithOutbox(function* (tx) {
    yield* requireUnmoved(tx, input.utn, { delayRepayPence: input.priorTotalPaid, refundedPence: input.refundedPence });
    yield* tx.exec(
      `INSERT INTO tis_delay_repay_claims
       (claim_reconcile_key, utn, leg_index, delay_minutes, band_minutes, delta_pence,
        cumulative_paid_pence, delayed_toc, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.claimReconcileKey, input.utn, input.legIndex, input.delayMinutes, input.bandMinutes, input.deltaPence, input.cumulativePaidPence, input.delayedToc, input.nowMs],
    );
    yield* insertJournalLines(tx, input.claimReconcileKey, input.journalLines, input.nowMs);
    yield* completeReconcileKey(tx, input.claimReconcileKey);
    yield* tx.enqueueOutbox({
      type: "tis.delay_repay.settled@1",
      payload: {
        ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
        utn: input.utn,
        claimReconcileKey: input.claimReconcileKey,
        deltaPence: input.deltaPence,
        cumulativePaidPence: input.cumulativePaidPence,
        bandMinutes: input.bandMinutes,
      },
    });
  });
}

/**
 * `TisLedger` — `FinancialWorker` tenant-scoped SQLite Durable Object (`OrgTenant`, US jurisdiction).
 *
 * Owns atomic ticket issuance, Delay Repay 15/30 compensation tracking, double-entry `LENNON`
 * journal postings, reconcile-before-move-money key persistence, and nightly LENNON export.
 */
export class TisLedger extends TenantDurableObject.configure<TisEnv>({
  service: "open-gbr-tis",
  migrations: TIS_LEDGER_MIGRATIONS,
}) {
  /** Rail calls a commit still owes. The alarm retries them until they are done. */
  static operations = {
    settleVoidTicket: HeraOperation.define({
      payload: VoidTicket,
      result: Schema.Null,
      run: (ticket, _ctx, self: TisLedger) => settleVoidTicket(ticket).pipe(Effect.provide(self.resolvePortsLayer())),
    }),
    tellAssistDesk: HeraOperation.define({
      payload: AssistMessage,
      result: Schema.Null,
      run: (message, _ctx, self: TisLedger) =>
        tellAssistDesk(self.db, message).pipe(Effect.provide(self.resolvePortsLayer())),
    }),
  };

  static jobs = {
    /** Finishes orders whose outcome is unknown. One wake, at the earliest time in `tis_recovery_cases`. */
    recover: (nowMs: number, self: TisLedger) => self.recoverOrders(nowMs),
    /** Clears what passengers needed once their journeys are past the retention window. */
    clearAssist: (nowMs: number, self: TisLedger) => clearExpiredAssist(self.db, nowMs),
  };

  private readonly inFlight = new Set<string>();
  private defaultPortsLayer: Layer.Layer<TisPorts> | undefined;

  /** Lazily initializes the twin-backed RSPS3001 test-signer ports layer (`NFR-FAILCLOSED-6`). */
  private resolvePortsLayer(portsLayer?: Layer.Layer<TisPorts>): Layer.Layer<TisPorts> {
    // The alarm settles what this call leaves owed, through the same ports.
    if (portsLayer !== undefined) this.defaultPortsLayer = portsLayer;
    this.defaultPortsLayer ??= makeTestSignerTisPortsLayer(createRailTwinSuite());
    return this.defaultPortsLayer;
  }

  /**
   * One sale or change at a time for each key and seat hold. A second would share what the first took from
   * the rail, and give it back on failing. Lost with the object, as the requests are.
   */
  private exclusively<A, E, R>(quote: QuotedTicketInput, effect: Effect.Effect<A, E, R>) {
    const { inFlight } = this;
    return Effect.suspend((): Effect.Effect<A, E | TisLedgerError | HeraError, R> => {
      const holdId = quote.seatReservation?.holdId;
      const claims = [`key:${quote.reconcileKey}`, ...(holdId === undefined ? [] : [`hold:${holdId}`])];
      if (inFlight.has(`key:${quote.reconcileKey}`)) return Effect.fail(orderReconciling("pending"));
      if (claims.some((claim) => inFlight.has(claim))) {
        return Effect.fail(new TisLedgerError({ reason: "request_in_progress" }));
      }
      for (const claim of claims) inFlight.add(claim);
      return effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            for (const claim of claims) inFlight.delete(claim);
          }),
        ),
      );
    });
  }

  private get book(): OrderBook {
    return { db: this.db, jobs: this.jobs, now: () => this.now() };
  }

  private readonly runner = {
    alone: <A, E, R>(quote: QuotedTicketInput, effect: Effect.Effect<A, E, R>) => this.exclusively(quote, effect),
    finish: (order: StoredOrder, resume: Resume) =>
      order.kind === "ticket_issue"
        ? Effect.asVoid(this.sell(order.request, resume))
        : Effect.asVoid(changeTicket(this.book, order.request, resume)),
  };

  private recoverOrders(nowMs: number) {
    return recoverDueOrders(this.book, this.runner, nowMs).pipe(Effect.provide(this.resolvePortsLayer()));
  }

  orderStatusRpc(reconcileKey: string): Promise<HeraRpcResult<OrderStatus>> {
    return this.answer(readOrderStatus(this.db, reconcileKey));
  }

  collectOrderRpc(request: CollectOrderRequest): Promise<HeraRpcResult<CollectedOrder>> {
    return this.answer(collectOrder(this.db, request));
  }

  recoveryQueueRpc(): Promise<HeraRpcResult<RecoveryQueue>> {
    return this.answer(readRecoveryQueue(this.db));
  }

  resolveOrderRpc(request: ResolveOrderRequest): Promise<HeraRpcResult<ResolvedOrder>> {
    return this.answer(resolveOrder(this.book, this.runner, request).pipe(Effect.provide(this.resolvePortsLayer())));
  }

  claimReviewAlertRpc(eventId: string): Promise<HeraRpcResult<ReviewAlertClaim>> {
    return this.answer(claimReviewAlert(this.db, eventId, this.now()));
  }

  markReviewAlertSentRpc(eventId: string, leaseToken: number): Promise<HeraRpcResult<boolean>> {
    return this.answer(markReviewAlertSent(this.db, eventId, leaseToken, this.now()));
  }

  failReviewAlertRpc(eventId: string, leaseToken: number): Promise<HeraRpcResult<boolean>> {
    return this.answer(failReviewAlert(this.db, eventId, leaseToken, this.now()));
  }

  /** Sells a ticket, or with `resume` finishes a sale that an earlier attempt opened. */
  private sell(request: IssueTicketRequest, resume?: Resume) {
    const { db, book } = this;
    const isInit = () => this.isInitialized();

    const issue = Hera.fn("TisLedger.issueTicket")(function* () {
        const { quote, mandate } = request;
        if (!quote.reconcileKey || quote.legs.length === 0) {
          return yield* new TisValidationError({ reason: "reconcileKey and at least one journey leg are required" });
        }

        if (isInit()) {
          // A change stores its key on the new ticket, so that ticket must not answer for a sale.
          yield* requireKeyKind(db, quote.reconcileKey, "ticket_issue");
        }

        const firstLeg = quote.legs[0]!;
        const lastLeg = quote.legs.at(-1)!;
        const { originCrs } = firstLeg;
        const { destinationCrs } = lastLeg;
        const header = yield* Effect.try({
          try: () => buildTestRsps3001Header({ sequence9: quote.sequence9, couponType: quote.couponType }),
          catch: () => new TisValidationError({ reason: "RSPS3001 UTN sequence9 must be exactly 9 alphanumeric characters" }),
        });

        // Build balanced multi-TOC split-ticket double-entry LENNON journal lines.
        const saleJournal = yield* buildTicketSaleJournal({
          utn: header.utn,
          reconcileKey: quote.reconcileKey,
          legs: quote.legs,
        });

        const saleKey = {
          reconcileKey: quote.reconcileKey,
          kind: "ticket_issue",
          payloadJson: JSON.stringify({
            utn: header.utn,
            originCrs,
            destinationCrs,
            holdId: quote.seatReservation?.holdId ?? null,
            farePence: saleJournal.totalFarePence,
          }),
        } as const;
        yield* requireOwnKey(db, saleKey);

        // Fast idempotent replay if ticket was already issued under this reconcileKey.
        if (isInit()) {
          const existingRows = yield* db.query<TicketRow>(
            `SELECT ${TICKET_COLUMNS} FROM tis_tickets WHERE reconcile_key = ?`,
            [quote.reconcileKey],
          );
          const existing = existingRows[0];
          if (existing) {
            yield* requireSameBuyer(db, quote);
            return yield* ticketRowToPayload(existing);
          }
        }

        if (resume === undefined) yield* requireRepeatable(db, quote);

        yield* checkSellable(quote);
        // Before the rail is asked: a dead ticket's released hold would otherwise be taken afresh, for nobody.
        if (isInit()) yield* requireUnclaimed(db, header.utn, quote.seatReservation?.holdId ?? null);

        // Mint Minted<ReservedSettlementPayload, "reserved"> through anchored verifier (checks mandate cap & route).
        const reserved: Minted<ReservedSettlementPayload, "reserved"> = yield* reserveTicketSettlement({
          batchId: `sale:${quote.reconcileKey}`,
          reconcileKey: quote.reconcileKey,
          businessDate: quote.validDate,
          lines: saleJournal.lines,
          mandate,
          originCrs,
          destinationCrs,
        });

        // Persist reconcile key atomically before external rail reservations/issuance.
        const nowMs = yield* Effect.sync(() => Date.now());
        if (resume === undefined) {
          yield* openOrder(
            book,
            {
              reconcileKey: reserved.reconcileKey,
              kind: "ticket_issue",
              amountPence: reserved.totalPence,
              payloadJson: saleKey.payloadJson,
            },
            { kind: "ticket_issue", request, lines: saleJournal.lines },
          );
        }

        return yield* Effect.gen(function* () {
          // Reserve the seat, sign the barcode(s), and give out a station collection reference if one was asked for.
          const { rars2HoldId, barcode, returnBarcode, todCtr } = yield* reserveAndSign({
            quote,
            header,
            originCrs,
            destinationCrs,
            farePence: reserved.totalPence,
            nowMs,
            resume: resume !== undefined,
          });

          // Mint issued ticket state & commit ticket + double-entry LENNON journal + outbox atomically.
          const issued: Minted<IssuedTicketPayload, "issued"> = yield* mintIssuedTicket({
            utn: header.utn,
            reconcileKey: reserved.reconcileKey,
            originCrs,
            destinationCrs,
            totalPence: reserved.totalPence,
            tocAllocations: saleJournal.perToc,
            rars2HoldId,
            todCtr,
            barcode,
            ...(returnBarcode === undefined ? {} : { returnBarcode }),
          });

          yield* db.transactWithOutbox(function* (tx) {
            yield* requireUnclaimed(tx, issued.utn, issued.rars2HoldId);
            yield* insertIssuedTicket(tx, issued, {
              quote,
              band: quote.ticketBand ?? null,
              mandateId: mandate.mandateId,
              nowMs,
            });
            yield* insertJournalLines(tx, issued.reconcileKey, saleJournal.lines, nowMs);
            yield* completeReconcileKey(tx, issued.reconcileKey);
            yield* settleOrder(tx, issued.reconcileKey, resume, book.now());

            yield* tx.enqueueOutbox({
              type: "tis.ticket.issued@1",
              payload: {
                utn: issued.utn,
                reconcileKey: issued.reconcileKey,
                originCrs: issued.originCrs,
                destinationCrs: issued.destinationCrs,
                totalPence: issued.totalPence,
              },
            });
          });

          return issued;
        }).pipe(Effect.catch((error) => (resume === undefined ? closeFirstAttempt(book, quote, error) : Effect.fail(error))));
      });
    return issue();
  }

  private issueTicketEffect(request: IssueTicketRequest, portsLayer?: Layer.Layer<TisPorts>) {
    return this.exclusively(request.quote, this.sell(request)).pipe(Effect.provide(this.resolvePortsLayer(portsLayer)));
  }

  issueTicket(
    request: IssueTicketRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ): Promise<IssuedTicketPayload> {
    return this.runWithTenantCtx(this.issueTicketEffect(request, portsLayer));
  }

  issueTicketRpc(request: IssueTicketRequest): Promise<HeraRpcResult<IssuedTicketPayload>> {
    return this.answer(this.issueTicketEffect(request));
  }

  refundTicket(request: RefundTicketRequest): Promise<TicketRefundReceipt> {
    return this.runWithTenantCtx(refundTicket(this.db, request));
  }

  refundTicketRpc(request: RefundTicketRequest): Promise<HeraRpcResult<TicketRefundReceipt>> {
    return this.answer(refundTicket(this.db, request));
  }

  quoteRefundRpc(request: RefundQuoteRequest): Promise<HeraRpcResult<RefundQuote>> {
    return this.answer(quoteRefund(this.db, request));
  }

  private changeTicketEffect(request: ChangeTicketRequest, portsLayer?: Layer.Layer<TisPorts>) {
    return this.exclusively(request.quote, changeTicket(this.book, request)).pipe(
      Effect.provide(this.resolvePortsLayer(portsLayer)),
    );
  }

  changeTicket(request: ChangeTicketRequest, portsLayer?: Layer.Layer<TisPorts>): Promise<TicketExchangeReceipt> {
    return this.runWithTenantCtx(this.changeTicketEffect(request, portsLayer));
  }

  changeTicketRpc(request: ChangeTicketRequest): Promise<HeraRpcResult<TicketExchangeReceipt>> {
    return this.answer(this.changeTicketEffect(request));
  }

  quoteChangeRpc(request: ChangeQuoteRequest): Promise<HeraRpcResult<ChangeQuote>> {
    return this.answer(quoteChange(this.db, request));
  }

  ticketFactsRpc(utn: string): Promise<HeraRpcResult<TicketFacts>> {
    return this.answer(readTicketFacts(this.db, utn));
  }

  /** Whether a barcode with a good signature belongs to a ticket that was refunded or changed. */
  isTicketVoidRpc(utn: string): Promise<HeraRpcResult<boolean>> {
    return this.answer(isTicketVoid(this.db, utn).pipe(Effect.provide(this.resolvePortsLayer())));
  }

  requestAssistRpc(utn: string, ask: AssistAsk): Promise<HeraRpcResult<AssistRequest>> {
    return this.answer(requestAssist(this.db, utn, ask, this.jobs));
  }

  readAssistRpc(utn: string, portsLayer?: Layer.Layer<TisPorts>): Promise<HeraRpcResult<readonly AssistRequest[]>> {
    return this.answer(readAssist(this.db, utn, this.jobs).pipe(Effect.provide(this.resolvePortsLayer(portsLayer))));
  }

  amendAssistRpc(utn: string, requestId: string, ask: AssistAmend): Promise<HeraRpcResult<AssistRequest>> {
    return this.answer(amendAssist(this.db, utn, requestId, ask, this.jobs));
  }

  cancelAssistRpc(utn: string, requestId: string): Promise<HeraRpcResult<AssistRequest>> {
    return this.answer(cancelAssist(this.db, utn, requestId));
  }

  private answer<T, E>(effect: Effect.Effect<T, E>): Promise<HeraRpcResult<T>> {
    return this.runWithTenantCtx(
      effect.pipe(
        Effect.map((value): HeraRpcResult<T> => ({ ok: true, value })),
        Effect.catch((err) => Effect.succeed(toTisRpcFailure(err))),
      ),
    );
  }

  private claimDelayRepayEffect(request: DelayRepayClaimRequest) {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return Hera.fn("TisLedger.claimDelayRepay")(function* () {
        if (!isInit()) {
          return yield* new TisLedgerError({ reason: "ticket_not_found" });
        }
        if (!request.claimReconcileKey) {
          return yield* new TisValidationError({ reason: "claimReconcileKey is required" });
        }
        if (!request.mandate.mandateId || !Number.isSafeInteger(request.mandate.maxPence) || request.mandate.maxPence <= 0) {
          return yield* new TisMandateError({ reason: "verified mandate requires positive integer maxPence" });
        }

        // Idempotent replay by claimReconcileKey.
        const existingClaim = yield* findDuplicateDelayRepayClaim(db, request.claimReconcileKey);
        if (existingClaim) return existingClaim;

        const ticketRows = yield* db.query<TicketRow>(
          `SELECT ${TICKET_COLUMNS} FROM tis_tickets WHERE utn = ?`,
          [request.utn],
        );
        const ticket = ticketRows[0];
        if (!ticket) {
          return yield* new TisLedgerError({ reason: "ticket_not_found" });
        }
        if (ticket.status !== "issued") {
          return yield* new TisLedgerError({ reason: "ticket_not_issued" });
        }

        const isReturn = ticket.is_return === 1;
        if (request.legIndex === 1 && !isReturn) {
          return yield* new TisValidationError({ reason: "single ticket has no return leg" });
        }
        const [legOrigin, legDestination] =
          request.legIndex === 0
            ? [ticket.origin_crs, ticket.destination_crs]
            : [ticket.destination_crs, ticket.origin_crs];
        if (
          request.mandate.allowedOriginCrs !== legOrigin ||
          request.mandate.allowedDestinationCrs !== legDestination
        ) {
          return yield* new TisMandateError({ reason: "claim route is not the ticket's route for that leg" });
        }

        const payout = yield* computeDelayRepayPayout(db, ticket, request.legIndex, request.delayMinutes);
        const { bandMinutes, deltaPence, cumulativePaidPence } = payout;

        if (deltaPence === 0) {
          return {
            claimReconcileKey: request.claimReconcileKey,
            utn: ticket.utn,
            eligible: false,
            bandMinutes,
            deltaPence,
            cumulativePaidPence,
            duplicate: false,
          } satisfies DelayRepayClaimReceipt;
        }

        if (deltaPence > request.mandate.maxPence) {
          return yield* new TisMandateError({
            reason: `Delay Repay payout ${deltaPence}p exceeds mandate cap ${request.mandate.maxPence}p`,
          });
        }

        const drJournal = yield* buildDelayRepayJournal({
          utn: ticket.utn,
          claimReconcileKey: request.claimReconcileKey,
          delayedToc: request.delayedToc,
          deltaPence,
        });

        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: request.claimReconcileKey,
          kind: "delay_repay",
          amountPence: deltaPence,
          payloadJson: JSON.stringify({ utn: ticket.utn, legIndex: request.legIndex, bandMinutes }),
          createdAtMs: nowMs,
        });

        yield* commitDelayRepayClaim(db, {
          ...payout,
          claimReconcileKey: request.claimReconcileKey,
          utn: ticket.utn,
          legIndex: request.legIndex,
          delayMinutes: request.delayMinutes,
          delayedToc: request.delayedToc,
          journalLines: drJournal.lines,
          nowMs,
        });

        return {
          claimReconcileKey: request.claimReconcileKey,
          utn: ticket.utn,
          eligible: true,
          bandMinutes,
          deltaPence,
          cumulativePaidPence,
          duplicate: false,
        } satisfies DelayRepayClaimReceipt;
      })();
  }

  claimDelayRepay(request: DelayRepayClaimRequest): Promise<DelayRepayClaimReceipt> {
    return this.runWithTenantCtx(this.claimDelayRepayEffect(request));
  }

  claimDelayRepayRpc(request: DelayRepayClaimRequest): Promise<HeraRpcResult<DelayRepayClaimReceipt>> {
    return this.answer(this.claimDelayRepayEffect(request));
  }

  private processDarwinDelayEventEffect(request: DarwinDelayEventClaimRequest) {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return Hera.fn("TisLedger.processDarwinDelayEvent")(function* () {
      if (!request.eventId || request.eventId.trim().length === 0) {
        return yield* new TisValidationError({ reason: "eventId is required" });
      }
      if (!CRS_CODE_RE.test(request.boardingCrs)) {
        return yield* new TisValidationError({ reason: "boardingCrs must be a 3-letter CRS code" });
      }
      if (request.alightingCrs !== null && !CRS_CODE_RE.test(request.alightingCrs)) {
        return yield* new TisValidationError({ reason: "alightingCrs must be a 3-letter CRS code or null" });
      }
      if (!Number.isSafeInteger(request.delayMinutes) || request.delayMinutes < 0) {
        return yield* new TisValidationError({ reason: "delayMinutes must be a non-negative integer" });
      }
      const serviceDate = serviceDepartureDate(request.observedAt, request.scheduledDeparture);
      if (serviceDate === null) {
        return yield* new TisValidationError({
          reason: "observedAt must be a valid timestamp and scheduledDeparture must be HH:MM",
        });
      }

      const zero = yield* mintPence(0);
      if (!isInit()) {
        return {
          eventId: request.eventId,
          boardingCrs: request.boardingCrs,
          alightingCrs: request.alightingCrs,
          delayMinutes: request.delayMinutes,
          matchedTickets: 0,
          settledCount: 0,
          duplicateCount: 0,
          totalDeltaPence: zero,
          receipts: [],
        } satisfies DarwinDelayRepayBatchReceipt;
      }

      const targetDestinations = new Set<string>();
      if (request.alightingCrs !== null) targetDestinations.add(request.alightingCrs);
      for (const crs of request.callingCrs ?? []) {
        if (!CRS_CODE_RE.test(crs)) {
          return yield* new TisValidationError({ reason: "callingCrs entries must be 3-letter CRS codes" });
        }
        targetDestinations.add(crs);
      }

      const originTickets = yield* db.query<TicketRow>(
        `SELECT ${TICKET_COLUMNS} FROM tis_tickets
         WHERE status = 'issued' AND origin_crs = ? AND travel_date = ?
         ORDER BY created_at ASC, utn ASC`,
        [request.boardingCrs, serviceDate],
      );
      const matchingTickets =
        targetDestinations.size > 0
          ? originTickets.filter((t) => targetDestinations.has(t.destination_crs))
          : originTickets;

      const receipts: DelayRepayClaimReceipt[] = [];
      let settledCount = 0;
      let duplicateCount = 0;
      let totalDeltaPence = zero;

      for (const ticket of matchingTickets) {
        const claimReconcileKey = `${request.eventId}:${ticket.utn}`;

        const existingClaim = yield* findDuplicateDelayRepayClaim(db, claimReconcileKey);
        if (existingClaim) {
          duplicateCount += 1;
          receipts.push(existingClaim);
          continue;
        }

        const payout = yield* computeDelayRepayPayout(db, ticket, 0, request.delayMinutes);
        const { bandMinutes, deltaPence, cumulativePaidPence } = payout;

        if (deltaPence === 0) {
          receipts.push({
            claimReconcileKey,
            utn: ticket.utn,
            eligible: false,
            bandMinutes,
            deltaPence,
            cumulativePaidPence,
            duplicate: false,
          });
          continue;
        }

        const allocations = allocationsOf(ticket);
        const fallbackToc = allocations[0]?.tocCode ?? "ZZ";
        const candidateToc = request.delayedToc?.toUpperCase() ?? "";
        const delayedToc = TOC_CODE_RE.test(candidateToc) ? candidateToc : fallbackToc;

        const drJournal = yield* buildDelayRepayJournal({
          utn: ticket.utn,
          claimReconcileKey,
          delayedToc,
          deltaPence,
        });

        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: claimReconcileKey,
          kind: "delay_repay",
          amountPence: deltaPence,
          payloadJson: JSON.stringify({
            eventId: request.eventId,
            utn: ticket.utn,
            legIndex: 0,
            bandMinutes,
          }),
          createdAtMs: nowMs,
        });

        yield* commitDelayRepayClaim(db, {
          ...payout,
          claimReconcileKey,
          utn: ticket.utn,
          legIndex: 0,
          delayMinutes: request.delayMinutes,
          delayedToc,
          journalLines: drJournal.lines,
          nowMs,
          eventId: request.eventId,
        });

        settledCount += 1;
        totalDeltaPence = addPence(totalDeltaPence, deltaPence);
        receipts.push({
          claimReconcileKey,
          utn: ticket.utn,
          eligible: true,
          bandMinutes,
          deltaPence,
          cumulativePaidPence,
          duplicate: false,
        });
      }

      return {
        eventId: request.eventId,
        boardingCrs: request.boardingCrs,
        alightingCrs: request.alightingCrs,
        delayMinutes: request.delayMinutes,
        matchedTickets: matchingTickets.length,
        settledCount,
        duplicateCount,
        totalDeltaPence,
        receipts,
      } satisfies DarwinDelayRepayBatchReceipt;
    })();
  }

  processDarwinDelayEvent(request: DarwinDelayEventClaimRequest): Promise<DarwinDelayRepayBatchReceipt> {
    return this.runWithTenantCtx(this.processDarwinDelayEventEffect(request));
  }

  processDarwinDelayEventRpc(
    request: DarwinDelayEventClaimRequest,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>> {
    return this.answer(this.processDarwinDelayEventEffect(request));
  }

  private exportNightlyLennonEffect(
    request: ExportNightlyLennonRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ) {
    const db = this.db;
    const isInit = () => this.isInitialized();
    const resolvedPorts = this.resolvePortsLayer(portsLayer);

    return Hera.fn("TisLedger.exportNightlyLennon")(function* () {
        if (!isInit()) {
          return yield* new TisLedgerError({ reason: "no_unexported_journal_entries" });
        }

        // 1. Check if this reconcileKey already created a batch (supports crash/timeout recovery!).
        const existingBatches = yield* db.query<BatchRow>(
          `SELECT batch_id, reconcile_key, business_date, status, external_ref
           FROM tis_lennon_batches WHERE reconcile_key = ?`,
          [request.reconcileKey],
        );
        const existingBatch = existingBatches[0];

        let batchId = request.batchId;
        let businessDate = request.businessDate;
        let lines: LennonJournalLine[];

        if (existingBatch) {
          batchId = existingBatch.batch_id;
          businessDate = existingBatch.business_date;
          const rows = yield* db.query<JournalRow>(
            `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
             FROM tis_lennon_journal WHERE batch_id = ? ORDER BY posting_id ASC`,
            [batchId],
          );
          lines = yield* readJournalLines(rows);
          if (existingBatch.status === "settled" && existingBatch.external_ref) {
            return yield* formatLennonNightlyExport({
              batchId,
              reconcileKey: request.reconcileKey,
              businessDate,
              externalRef: existingBatch.external_ref,
              lines,
            });
          }
        } else {
          // Freeze all unexported journal lines into this batch atomically.
          const unexportedRows = yield* db.query<JournalRow>(
            `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
             FROM tis_lennon_journal WHERE batch_id IS NULL ORDER BY posting_id ASC`,
            [],
          );
          if (unexportedRows.length === 0) {
            return yield* new TisLedgerError({ reason: "no_unexported_journal_entries" });
          }
          lines = yield* readJournalLines(unexportedRows);
        }

        // 2. Mint Minted<ReservedSettlementPayload, "reserved"> through anchored verifier.
        const reserved: Minted<ReservedSettlementPayload, "reserved"> = yield* reserveTicketSettlement({
          batchId,
          reconcileKey: request.reconcileKey,
          businessDate,
          lines,
          mandate: request.mandate,
        });

        // 3. Persist reconcile key + frozen pending batch BEFORE calling executePaymentRail.
        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: reserved.reconcileKey,
          kind: "lennon_export",
          amountPence: reserved.totalPence,
          payloadJson: JSON.stringify({ batchId: reserved.batchId, businessDate: reserved.businessDate }),
          createdAtMs: nowMs,
        });

        if (!existingBatch) {
          yield* db.transactSync(function* (tx) {
            yield* tx.exec(
              `INSERT INTO tis_lennon_batches
               (batch_id, reconcile_key, business_date, total_debit_pence, total_credit_pence,
                line_count, status, external_ref, exported_at)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL)`,
              [
                reserved.batchId,
                reserved.reconcileKey,
                reserved.businessDate,
                reserved.totalPence,
                reserved.totalPence,
                reserved.lines.length,
              ],
            );
            for (const line of reserved.lines) {
              yield* tx.exec(
                `UPDATE tis_lennon_journal SET batch_id = ? WHERE posting_id = ? AND batch_id IS NULL`,
                [reserved.batchId, line.postingId],
              );
            }
          });
        }

        // 4. Move money / export nightly settlement batch ONLY with Minted reserved value.
        const settled = yield* executePaymentRail(reserved);

        // 5. Mark batch settled and emit outbox event atomically.
        yield* db.transactWithOutbox(function* (tx) {
          yield* tx.exec(
            `UPDATE tis_lennon_batches SET status = 'settled', external_ref = ?, exported_at = ?
             WHERE batch_id = ?`,
            [settled.externalRef, nowMs, reserved.batchId],
          );
          yield* tx.exec(
            `UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?`,
            [reserved.reconcileKey],
          );
          yield* tx.enqueueOutbox({
            type: "tis.lennon.batch_settled@1",
            payload: {
              batchId: reserved.batchId,
              reconcileKey: reserved.reconcileKey,
              externalRef: settled.externalRef,
              totalDebitPence: settled.totalDebitPence,
              totalCreditPence: settled.totalCreditPence,
            },
          });
        });

        return yield* formatLennonNightlyExport({
          batchId: reserved.batchId,
          reconcileKey: reserved.reconcileKey,
          businessDate: reserved.businessDate,
          externalRef: settled.externalRef,
          lines: reserved.lines,
        });
      })().pipe(Effect.provide(resolvedPorts));
  }

  exportNightlyLennon(
    request: ExportNightlyLennonRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ): Promise<LennonNightlyExport> {
    return this.runWithTenantCtx(this.exportNightlyLennonEffect(request, portsLayer));
  }

  exportNightlyLennonRpc(
    request: ExportNightlyLennonRequest,
  ): Promise<HeraRpcResult<LennonNightlyExport>> {
    return this.answer(this.exportNightlyLennonEffect(request));
  }

  getLedgerSummary(): Promise<TisLedgerSummary> {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return this.runWithTenantCtx(
      Hera.fn("TisLedger.getLedgerSummary")(function* () {
        if (!isInit()) {
          return {
            initialized: false,
            ticketCount: 0,
            claimCount: 0,
            settledBatchCount: 0,
            totalDebitPence: 0,
            totalCreditPence: 0,
            balanced: true,
            tocSummaries: [],
          } satisfies TisLedgerSummary;
        }

        const ticketCountRows = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM tis_tickets", []);
        const claimCountRows = yield* db.query<{ readonly cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM tis_delay_repay_claims",
          [],
        );
        const batchCountRows = yield* db.query<{ readonly cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM tis_lennon_batches WHERE status = 'settled'",
          [],
        );
        const journalRows = yield* db.query<JournalRow>(
          `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
           FROM tis_lennon_journal ORDER BY posting_id ASC`,
          [],
        );

        const lines = yield* readJournalLines(journalRows);
        let totalDebitPence = 0;
        let totalCreditPence = 0;
        for (const line of lines) {
          if (line.side === "debit") totalDebitPence += line.amountPence;
          else totalCreditPence += line.amountPence;
        }
        const tocSummaries = yield* summariseTocSettlement(lines);

        return {
          initialized: true,
          ticketCount: ticketCountRows[0]?.cnt ?? 0,
          claimCount: claimCountRows[0]?.cnt ?? 0,
          settledBatchCount: batchCountRows[0]?.cnt ?? 0,
          totalDebitPence,
          totalCreditPence,
          balanced: totalDebitPence === totalCreditPence,
          tocSummaries,
        } satisfies TisLedgerSummary;
      })(),
    );
  }
}
