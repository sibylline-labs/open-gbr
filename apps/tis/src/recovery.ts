/**
 * Orders whose outcome is unknown: the rail did not answer clearly, or the ledger stopped before its commit.
 *
 * Invariants:
 *  - An order is watched from the transaction that writes its key, so one that is cut off is always found.
 *  - Its ticket, its journal and its status commit together, and only from the status the attempt started in. So an
 *    order never has two tickets, or a ticket after a refund.
 *  - An attempt is counted before it runs. One that kills the object still uses up a try.
 *  - Each change of status writes its audit row in the same transaction.
 *  - An order's key is in the accounts and the operator's queue, so it never opens a ticket. That takes the buyer's secret,
 *    of which only the hash is kept.
 *  - The stored request is erased once the order is settled and the rail has back what it gave.
 */
import { Cause, Effect, Exit } from "effect";
import { Hera, HeraError, type HeraMigration, type HeraSqlClient, type HeraSyncTx } from "@sibylline-labs/hera";
import { SyncTx, type HeraJobScheduler } from "@sibylline-labs/hera/durable-object";
import { verifier } from "@sibylline-labs/hera/v1";
import { mintPence, orderPickupHash } from "../../../packages/rail-core/src/index.ts";
import type { LennonJournalLine, RspSignedBarcode } from "../../../packages/rail-twins/src/index.ts";
import {
  type ChangeTicketRequest,
  type CollectedOrder,
  type CollectOrderRequest,
  type IssueTicketRequest,
  OrderCodes,
  type OrderInReview,
  type OrderStatus,
  type OrderStatusName,
  type QuotedTicketInput,
  RECOVERY_ACTIONS,
  RECOVERY_NOTE_MAX,
  type RecoveryAuditEntry,
  type RecoveryQueue,
  type ReservedOrderRefund,
  type ResolvedOrder,
  type ResolveOrderRequest,
} from "./contract.ts";
import { giveBackRail } from "./fulfilment.ts";
import { insertJournalLines, londonToday, type ReconcileKeyInput, writeReconcileKey } from "./ledger-writes.ts";
import { assertDoubleEntryBalanced, reverseJournal } from "./lennon.ts";
import { RECOVERY } from "./lifecycle.ts";
import { Rars2PortError, RspSigningPortError, TisLedgerError, type TisPorts, TisValidationError, TodPortError } from "./ports.ts";

/** How long to wait before each attempt, counted from the one before. */
export const RECOVERY_WAITS_MS = [5_000, 30_000, 120_000] as const;
const MAX_ATTEMPTS = RECOVERY_WAITS_MS.length;
/** How long until a busy order, or a rail that will not take something back, is tried again. */
const BUSY_MS = 5_000;
const RELEASE_AGAIN_MS = 60_000;
const ORDERS_PER_WAKE = 20;
const QUEUE_PAGE = 50;
const MAX_KEY_LENGTH = 256;
const SLUG = /^[a-z0-9_]{1,64}$/;

export const RECOVERY_MIGRATION: HeraMigration = {
  version: 5,
  name: "005_tis_recovery",
  sql: [
    `CREATE TABLE tis_recovery_cases (
      reconcile_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('ticket_issue', 'ticket_change')),
      status TEXT NOT NULL CHECK (status IN
        ('pending', 'reconciling', 'issued', 'needs_review', 'resolved_retry', 'resolved_refund', 'refused')),
      attempt_count INTEGER NOT NULL CHECK (attempt_count >= 0),
      next_retry_at_ms INTEGER,
      last_error_code TEXT,
      payload_json TEXT,
      pickup_hash TEXT,
      resolution_action TEXT,
      resolved_at_ms INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX tis_recovery_due ON tis_recovery_cases (next_retry_at_ms) WHERE next_retry_at_ms IS NOT NULL",
    "CREATE INDEX tis_recovery_review ON tis_recovery_cases (created_at) WHERE status = 'needs_review'",
    `CREATE TABLE tis_recovery_audit (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      reconcile_key TEXT NOT NULL,
      actor TEXT NOT NULL CHECK (actor IN ('ledger', 'operator')),
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL,
      action TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX tis_recovery_audit_by_order ON tis_recovery_audit (reconcile_key)",
    "CREATE TRIGGER tis_recovery_audit_no_update BEFORE UPDATE ON tis_recovery_audit BEGIN SELECT RAISE(ABORT, 'tis_recovery_audit is append-only'); END",
    "CREATE TRIGGER tis_recovery_audit_no_replace BEFORE INSERT ON tis_recovery_audit WHEN EXISTS (SELECT 1 FROM tis_recovery_audit WHERE seq = NEW.seq) BEGIN SELECT RAISE(ABORT, 'tis_recovery_audit is append-only'); END",
    "CREATE TRIGGER tis_recovery_audit_no_delete BEFORE DELETE ON tis_recovery_audit BEGIN SELECT RAISE(ABORT, 'tis_recovery_audit is append-only'); END",
  ],
};

/** All it takes to run an order again, or to refund it. It names no passenger. */
export type StoredOrder = { readonly lines: readonly LennonJournalLine[] } & (
  | { readonly kind: "ticket_issue"; readonly request: IssueTicketRequest }
  | { readonly kind: "ticket_change"; readonly request: ChangeTicketRequest }
);

/** What recovery needs of the ledger object. */
export interface OrderBook {
  readonly db: HeraSqlClient;
  readonly jobs: Pick<HeraJobScheduler<"recover">, "schedule">;
  readonly now: () => number;
}

/** An attempt after the first, and the status it starts from. */
export type Resume =
  | { readonly from: "reconciling" }
  | { readonly from: "needs_review"; readonly note: string };

export interface OrderRunner<E> {
  readonly finish: (order: StoredOrder, resume: Resume) => Effect.Effect<unknown, E, TisPorts>;
  /** Runs alone for an order's key and seat hold, or fails at once. */
  readonly alone: <A, F, R>(
    quote: QuotedTicketInput,
    effect: Effect.Effect<A, F, R>,
  ) => Effect.Effect<A, F | TisLedgerError | HeraError, R>;
}

interface CaseRow {
  readonly reconcile_key: string;
  readonly kind: StoredOrder["kind"];
  readonly status: OrderStatusName;
  readonly attempt_count: number;
  readonly next_retry_at_ms: number | null;
  readonly last_error_code: string | null;
  readonly payload_json: string | null;
  readonly created_at: number;
}
const CASE_COLUMNS =
  "reconcile_key, kind, status, attempt_count, next_retry_at_ms, last_error_code, payload_json, created_at";

const readCase = (sql: Pick<HeraSyncTx, "query">, reconcileKey: string) =>
  SyncTx.gen(function* () {
    const rows = yield* sql.query<CaseRow>(`SELECT ${CASE_COLUMNS} FROM tis_recovery_cases WHERE reconcile_key = ?`, [
      reconcileKey,
    ]);
    return rows[0] ?? null;
  });

const storedOrder = (row: CaseRow): StoredOrder | null =>
  row.payload_json === null ? null : (JSON.parse(row.payload_json) as StoredOrder);

/** A stable name for a failure, never its text. */
function codeOf(error: unknown): string {
  for (const field of ["reasonCode", "reason", "code"]) {
    const value: unknown = typeof error === "object" && error !== null ? Reflect.get(error, field) : undefined;
    if (typeof value === "string" && SLUG.test(value)) return value;
  }
  return "internal_error";
}

/** The rail may have done what it was asked. A clear no is not one of these. */
const isIndeterminate = (error: unknown): boolean =>
  (error instanceof Rars2PortError || error instanceof TodPortError || error instanceof RspSigningPortError) && error.retryable;

export const orderReconciling = (status: OrderStatusName): HeraError => OrderCodes.make("order_reconciling", { fields: { status } });

export const isReconciling = (error: unknown): boolean => HeraError.is(error) && error.code === "order_reconciling";

interface Move extends Omit<RecoveryAuditEntry, "at"> {
  readonly reconcileKey: string;
  readonly nowMs: number;
}

const audit = (tx: HeraSyncTx, { reconcileKey, actor, from, to, action, note, nowMs }: Move) =>
  tx.exec(
    `INSERT INTO tis_recovery_audit (reconcile_key, actor, from_status, to_status, action, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [reconcileKey, actor, from, to, action, note, nowMs],
  );

/** Writes the audit row of a transition that happened, and refuses the whole transaction when it did not. */
const moved = (tx: HeraSyncTx, { matched }: { readonly matched: boolean }, move: Move) =>
  matched ? audit(tx, move) : tx.fail(new TisLedgerError({ reason: "order_moved" }));

/**
 * Refuses to answer a repeat with a ticket that another proof bought. A key covers what was asked for and not who signed
 * it, so the same request signed by someone else has the same key.
 */
export const requireSameBuyer = Hera.fn("Tis.requireSameBuyer")(function* (db: HeraSqlClient, { reconcileKey, pickupHash }: QuotedTicketInput) {
  const [held] = yield* db.query<{ readonly pickup_hash: string | null }>("SELECT pickup_hash FROM tis_recovery_cases WHERE reconcile_key = ?", [
    reconcileKey,
  ]);
  if (held !== undefined && held.pickup_hash !== null && held.pickup_hash !== pickupHash) {
    return yield* new TisLedgerError({ reason: "reconcile_key_reused" });
  }
});

/** Refuses a repeat of an order that is still open or was refunded. One that was refused may try again, whoever signs it. */
export const requireRepeatable = Hera.fn("Tis.requireRepeatable")(function* (db: HeraSqlClient, quote: QuotedTicketInput) {
  const held = db.isInitialized() ? yield* readCase(db, quote.reconcileKey) : null;
  if (held === null || held.status === "refused") return;
  // Told to wait, another signer would wait for a ticket that is not theirs to collect.
  yield* requireSameBuyer(db, quote);
  if (held.status === "resolved_refund") return yield* OrderCodes.make("order_refunded");
  return yield* orderReconciling(held.status);
});

/** Writes an order's key and starts watching it, in one transaction, before the rail is asked for anything. */
export const openOrder = (book: OrderBook, key: Omit<ReconcileKeyInput, "createdAtMs">, order: StoredOrder) => {
  const nowMs = book.now();
  const { reconcileKey } = key;
  const watch = {
    attempt_count: 0,
    next_retry_at_ms: nowMs + RECOVERY_WAITS_MS[0],
    last_error_code: null,
    payload_json: JSON.stringify(order),
    pickup_hash: order.request.quote.pickupHash ?? null,
    updated_at: nowMs,
  };
  return writeReconcileKey(book.db, { ...key, createdAtMs: nowMs }, (tx) =>
    SyncTx.gen(function* () {
      const held = yield* readCase(tx, reconcileKey);
      if (held === null) {
        yield* RECOVERY.insert(tx, { reconcile_key: reconcileKey, kind: order.kind, status: "pending", created_at: nowMs, ...watch });
      } else {
        // The rail still has something of the attempt before, and only that attempt's request says what.
        if (held.next_retry_at_ms !== null) return yield* new TisLedgerError({ reason: "previous_attempt_closing" });
        const move = { reconcileKey, actor: "ledger", from: "refused", to: "pending", action: "tried_again", note: "", nowMs } as const;
        yield* moved(tx, yield* RECOVERY.transition(tx, reconcileKey, { from: ["refused"], to: "pending", set: watch }), move);
      }
      yield* book.jobs.schedule("recover", watch.next_retry_at_ms);
    }),
  );
};

/** Marks an order as having its ticket, in the transaction that makes the ticket. */
export const settleOrder = (tx: HeraSyncTx, reconcileKey: string, resume: Resume | undefined, nowMs: number) =>
  SyncTx.gen(function* () {
    const set = { next_retry_at_ms: null, payload_json: null, resolved_at_ms: nowMs, updated_at: nowMs };
    const move = { reconcileKey, actor: "ledger", to: "issued", note: "", nowMs } as const;
    if (resume === undefined) {
      const done = yield* RECOVERY.transition(tx, reconcileKey, { from: ["pending"], to: "issued", set });
      return yield* moved(tx, done, { ...move, from: "pending", action: "issue" });
    }
    if (resume.from === "reconciling") {
      const done = yield* RECOVERY.transition(tx, reconcileKey, { from: ["reconciling"], to: "issued", set });
      return yield* moved(tx, done, { ...move, from: "reconciling", action: "retry" });
    }
    const done = yield* RECOVERY.transition(tx, reconcileKey, {
      from: ["needs_review"],
      to: "resolved_retry",
      set: { ...set, resolution_action: "safe_retry" },
    });
    return yield* moved(tx, done, {
      ...move,
      actor: "operator",
      from: "needs_review",
      to: "resolved_retry",
      action: "safe_retry",
      note: resume.note,
    });
  });

/**
 * What a failed first attempt leaves behind. After a clear no, the rail gets back what it gave, and the error stands.
 * After anything else the order is left to the alarm, and the caller is told so.
 */
export const closeFirstAttempt = Hera.fn("Tis.closeFirstAttempt")(function* <E>(
  { db, jobs, now }: OrderBook,
  quote: QuotedTicketInput,
  error: E,
) {
  const { reconcileKey } = quote;
  const code = codeOf(error);
  if (isIndeterminate(error)) {
    yield* db
      .transactSync(function* (tx) {
        const nowMs = now();
        const at = nowMs + RECOVERY_WAITS_MS[0];
        const done = yield* RECOVERY.transition(tx, reconcileKey, {
          from: ["pending"],
          to: "reconciling",
          set: { next_retry_at_ms: at, last_error_code: code, updated_at: nowMs },
        });
        yield* moved(tx, done, { reconcileKey, actor: "ledger", from: "pending", to: "reconciling", action: "rail_unclear", note: code, nowMs });
        yield* jobs.schedule("recover", at);
      })
      // Left `pending`, it is found all the same.
      .pipe(Effect.ignore);
    return yield* orderReconciling("reconciling");
  }
  const released = Exit.isSuccess(yield* Effect.exit(giveBackRail(db, quote)));
  const closed = yield* Effect.exit(
    db.transactSync(function* (tx) {
      const nowMs = now();
      const at = released ? null : nowMs + RELEASE_AGAIN_MS;
      const done = yield* RECOVERY.transition(tx, reconcileKey, {
        from: ["pending"],
        to: "refused",
        set: { next_retry_at_ms: at, last_error_code: code, updated_at: nowMs, ...(released ? { payload_json: null } : {}) },
      });
      yield* moved(tx, done, { reconcileKey, actor: "ledger", from: "pending", to: "refused", action: "rail_refused", note: code, nowMs });
      if (at !== null) yield* jobs.schedule("recover", at);
    }),
  );
  // Nobody is told no while the alarm may still say yes.
  return yield* Exit.isSuccess(closed) ? Effect.fail(error) : orderReconciling("pending");
});

const postpone = ({ db, now }: OrderBook, reconcileKey: string, waitMs: number) =>
  db.exec("UPDATE tis_recovery_cases SET next_retry_at_ms = ? WHERE reconcile_key = ? AND next_retry_at_ms IS NOT NULL", [
    now() + waitMs,
    reconcileKey,
  ]);

const escalate = (tx: HeraSyncTx, { reconcile_key: reconcileKey, kind }: CaseRow, code: string, nowMs: number) =>
  SyncTx.gen(function* () {
    const done = yield* RECOVERY.transition(tx, reconcileKey, {
      from: ["reconciling"],
      to: "needs_review",
      set: { next_retry_at_ms: null, last_error_code: code, updated_at: nowMs },
    });
    yield* moved(tx, done, { reconcileKey, actor: "ledger", from: "reconciling", to: "needs_review", action: "retries_exhausted", note: code, nowMs });
    yield* tx.enqueueOutbox({ type: "tis.order.needs_review@1", payload: { reconcileKey, kind, errorCode: code } });
  });

/** Counts the attempt that is about to run, or hands the order to an operator when none is left. */
const claimAttempt = ({ db, now }: OrderBook, reconcileKey: string) =>
  db.transactWithOutbox(function* (tx) {
    const nowMs = now();
    const held = yield* readCase(tx, reconcileKey);
    if (held === null || (held.status !== "pending" && held.status !== "reconciling")) return null;
    if (held.status === "pending") {
      const done = yield* RECOVERY.transition(tx, reconcileKey, { from: ["pending"], to: "reconciling", set: { updated_at: nowMs } });
      yield* moved(tx, done, { reconcileKey, actor: "ledger", from: "pending", to: "reconciling", action: "cut_off", note: "", nowMs });
    }
    if (held.attempt_count >= MAX_ATTEMPTS) {
      yield* escalate(tx, held, held.last_error_code ?? "cut_off", nowMs);
      return null;
    }
    const attempt = held.attempt_count + 1;
    yield* tx.exec("UPDATE tis_recovery_cases SET attempt_count = ?, next_retry_at_ms = ?, updated_at = ? WHERE reconcile_key = ?", [
      attempt,
      nowMs + (RECOVERY_WAITS_MS[attempt] ?? RECOVERY_WAITS_MS[MAX_ATTEMPTS - 1]!),
      nowMs,
      reconcileKey,
    ]);
    return { ...held, attempt_count: attempt };
  });

const recordFailure = ({ db, now }: OrderBook, held: CaseRow, error: unknown) =>
  db.transactWithOutbox(function* (tx) {
    const nowMs = now();
    const code = codeOf(error);
    const wait = RECOVERY_WAITS_MS[held.attempt_count];
    if (wait === undefined) return yield* escalate(tx, held, code, nowMs);
    yield* tx.exec(
      `UPDATE tis_recovery_cases SET next_retry_at_ms = ?, last_error_code = ?, updated_at = ?
       WHERE reconcile_key = ? AND status = 'reconciling'`,
      [nowMs + wait, code, nowMs, held.reconcile_key],
    );
  });

const attemptOrder = Hera.fn("Tis.attemptOrder")(function* <E>(
  book: OrderBook,
  runner: OrderRunner<E>,
  reconcileKey: string,
  order: StoredOrder,
) {
  const held = yield* claimAttempt(book, reconcileKey);
  if (held === null) return;
  yield* runner
    .finish(order, { from: "reconciling" })
    .pipe(Effect.catchCause((cause) => recordFailure(book, held, Cause.squash(cause))));
});

/** Gives the rail back what an order took that will never be a ticket. */
const releaseOrder = Hera.fn("Tis.releaseOrder")(function* (book: OrderBook, reconcileKey: string, { request }: StoredOrder) {
  const held = yield* readCase(book.db, reconcileKey);
  if (held?.status !== "refused" && held?.status !== "resolved_refund") return;
  yield* giveBackRail(book.db, request.quote);
  yield* book.db.exec("UPDATE tis_recovery_cases SET next_retry_at_ms = NULL, payload_json = NULL WHERE reconcile_key = ?", [reconcileKey]);
});

/** One wake of the alarm: does what is due, and answers when the next order is. */
export const recoverDueOrders = Hera.fn("Tis.recoverDueOrders")(function* <E>(book: OrderBook, runner: OrderRunner<E>, nowMs: number) {
  const { db } = book;
  const due = yield* db.query<CaseRow>(
    `SELECT ${CASE_COLUMNS} FROM tis_recovery_cases WHERE next_retry_at_ms <= ? ORDER BY next_retry_at_ms, reconcile_key LIMIT ?`,
    [nowMs, ORDERS_PER_WAKE],
  );
  for (const row of due) {
    const { reconcile_key: reconcileKey, status } = row;
    const order = storedOrder(row);
    if (order === null) continue;
    const ending = status === "refused" || status === "resolved_refund";
    const work: Effect.Effect<void, unknown, TisPorts> = ending ? releaseOrder(book, reconcileKey, order) : attemptOrder(book, runner, reconcileKey, order);
    yield* runner
      .alone(order.request.quote, work)
      .pipe(Effect.catchCause(() => postpone(book, reconcileKey, ending ? RELEASE_AGAIN_MS : BUSY_MS)));
  }
  const [next] = yield* db.query<{ readonly at: number | null }>(
    "SELECT MIN(next_retry_at_ms) AS at FROM tis_recovery_cases WHERE next_retry_at_ms IS NOT NULL AND payload_json IS NOT NULL",
    [],
  );
  return next?.at ?? null;
});

/** Where an order stands. Only a sale or a change is an order: other keys can be guessed, and are not told of. */
export const readOrderStatus = Hera.fn("Tis.readOrderStatus")(function* (db: HeraSqlClient, reconcileKey: string) {
  const rows = db.isInitialized()
    ? yield* db.query<{
        readonly status: OrderStatusName | null;
        readonly at: number;
        readonly utn: string | null;
      }>(
        `SELECT c.status, COALESCE(c.updated_at, k.created_at) AS at, t.utn
         FROM tis_reconcile_keys k
         LEFT JOIN tis_recovery_cases c ON c.reconcile_key = k.reconcile_key
         LEFT JOIN tis_tickets t ON t.reconcile_key = k.reconcile_key
         WHERE k.reconcile_key = ? AND k.kind IN ('ticket_issue', 'ticket_change')`,
        [reconcileKey],
      )
    : [];
  const row = rows[0];
  const status = row?.status ?? (row?.utn == null ? null : "issued");
  if (row === undefined || status === null) return yield* OrderCodes.make("order_not_found");
  return { reconcileKey, status, updatedAt: new Date(row.at).toISOString() } satisfies OrderStatus;
});

/** An order with its ticket, for its buyer. A wrong secret is answered as an unknown order is. */
export const collectOrder = Hera.fn("Tis.collectOrder")(function* (db: HeraSqlClient, { reconcileKey, pickupSecret }: CollectOrderRequest) {
  const pickupHash = yield* Effect.promise(() => orderPickupHash(pickupSecret));
  const rows = db.isInitialized()
    ? yield* db.query<{
        readonly utn: string | null;
        readonly ticket_status: string | null;
        readonly total_pence: number;
        readonly barcode_json: string;
      }>(
        `SELECT t.utn, t.status AS ticket_status, t.total_pence, t.barcode_json
         FROM tis_recovery_cases c LEFT JOIN tis_tickets t ON t.reconcile_key = c.reconcile_key
         WHERE c.reconcile_key = ? AND c.pickup_hash = ?`,
        [reconcileKey, pickupHash],
      )
    : [];
  const row = rows[0];
  if (row === undefined) return yield* OrderCodes.make("order_not_found");
  const ticket =
    row.utn !== null && row.ticket_status === "issued"
      ? {
          utn: row.utn,
          barcode233: (JSON.parse(row.barcode_json) as RspSignedBarcode).payload,
          totalPence: yield* mintPence(row.total_pence),
        }
      : null;
  return { ...(yield* readOrderStatus(db, reconcileKey)), ticket } satisfies CollectedOrder;
});

export const readRecoveryQueue = Hera.fn("Tis.readRecoveryQueue")(function* (db: HeraSqlClient) {
  if (!db.isInitialized()) return { waiting: 0, orders: [] } satisfies RecoveryQueue;
  const [count] = yield* db.query<{ readonly waiting: number }>(
    "SELECT COUNT(*) AS waiting FROM tis_recovery_cases WHERE status = 'needs_review'",
    [],
  );
  const rows = yield* db.query<CaseRow>(
    `SELECT ${CASE_COLUMNS} FROM tis_recovery_cases WHERE status = 'needs_review' ORDER BY created_at, reconcile_key LIMIT ?`,
    [QUEUE_PAGE],
  );
  const orders: OrderInReview[] = [];
  for (const row of rows) {
    const order = storedOrder(row);
    if (order === null) continue;
    const { legs, validDate } = order.request.quote;
    const history = yield* db.query<Omit<RecoveryAuditEntry, "at"> & { readonly created_at: number }>(
      `SELECT actor, from_status AS "from", to_status AS "to", action, note, created_at
       FROM tis_recovery_audit WHERE reconcile_key = ? ORDER BY seq`,
      [row.reconcile_key],
    );
    orders.push({
      reconcileKey: row.reconcile_key,
      kind: row.kind,
      attempts: row.attempt_count,
      lastErrorCode: row.last_error_code,
      amountPence: yield* paidBy(order.lines),
      originCrs: legs[0]?.originCrs ?? "",
      destinationCrs: legs.at(-1)?.destinationCrs ?? "",
      travelDate: validDate,
      openedAt: new Date(row.created_at).toISOString(),
      audit: history.map(({ created_at, ...entry }) => ({ ...entry, at: new Date(created_at).toISOString() })),
    });
  }
  return { waiting: count?.waiting ?? 0, orders } satisfies RecoveryQueue;
});

/** What the passenger pays under these lines. */
const paidBy = (lines: readonly LennonJournalLine[]) =>
  mintPence(
    lines
      .filter(({ account, side }) => account === "passenger:cash" && side === "debit")
      .reduce((sum, { amountPence }) => sum + amountPence, 0),
  );

export const reserveOrderRefund = verifier(
  {
    name: "reserve-order-refund",
    from: ["srn:obj:tis/recovery#requested", "srn:obj:clients/operator#verified"],
    to: "srn:obj:tis/recovery#reserved",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (refund: ReservedOrderRefund) => Effect.as(assertDoubleEntryBalanced(refund.lines), refund),
);

/**
 * Refunds an order that has no ticket. Nothing was posted for it, so the purchase and its reversal are posted together
 * and every account ends where it was.
 */
const refundOrder = Hera.fn("Tis.refundOrder")(function* ({ db, jobs, now }: OrderBook, order: StoredOrder, note: string) {
  const { reconcileKey } = order.request.quote;
  const refund = yield* reserveOrderRefund({
    reconcileKey,
    amountPence: yield* paidBy(order.lines),
    lines: [...order.lines, ...reverseJournal(order.lines)],
  });
  yield* db.transactWithOutbox(function* (tx) {
    const nowMs = now();
    const done = yield* RECOVERY.transition(tx, reconcileKey, {
      from: ["needs_review"],
      to: "resolved_refund",
      // The stored request stays until the alarm has given the rail back what it holds.
      set: { next_retry_at_ms: nowMs, resolution_action: "agreed_refund", resolved_at_ms: nowMs, updated_at: nowMs },
    });
    yield* moved(tx, done, { reconcileKey, actor: "operator", from: "needs_review", to: "resolved_refund", action: "agreed_refund", note, nowMs });
    yield* insertJournalLines(tx, reconcileKey, refund.lines, nowMs);
    yield* tx.exec("UPDATE tis_reconcile_keys SET status = 'closed' WHERE reconcile_key = ?", [reconcileKey]);
    yield* jobs.schedule("recover", nowMs);
    yield* tx.enqueueOutbox({ type: "tis.order.refunded@1", payload: { reconcileKey, kind: order.kind, amountPence: refund.amountPence } });
  });
});

const ticketOf = Hera.fn("Tis.ticketOf")(function* (db: HeraSqlClient, reconcileKey: string) {
  const rows = yield* db.query<{ readonly utn: string }>("SELECT utn FROM tis_tickets WHERE reconcile_key = ?", [reconcileKey]);
  return rows[0]?.utn ?? null;
});

/**
 * Refuses to sell for a day that has gone. A change is refused from the day the old ticket is for: that ticket was good
 * all along, and the passenger may have travelled on it.
 */
const requireInTime = Hera.fn("Tis.requireInTime")(function* (db: HeraSqlClient, order: StoredOrder) {
  const today = yield* londonToday;
  const old =
    order.kind === "ticket_change"
      ? yield* db.query<{ readonly travel_date: string | null }>("SELECT travel_date FROM tis_tickets WHERE utn = ?", [order.request.utn])
      : [];
  if (order.request.quote.validDate < today || old.some(({ travel_date: day }) => day === null || day <= today)) {
    return yield* OrderCodes.make("order_too_late");
  }
});

/** What an operator decided about an order in review. The same decision again changes nothing. */
export const resolveOrder = Hera.fn("Tis.resolveOrder")(function* <E>(
  book: OrderBook,
  runner: OrderRunner<E>,
  { reconcileKey, action, note }: ResolveOrderRequest,
) {
  const { db, now } = book;
  if (!RECOVERY_ACTIONS.includes(action)) {
    return yield* new TisValidationError({ reason: `action must be one of ${RECOVERY_ACTIONS.join(", ")}` });
  }
  if (typeof note !== "string" || note.trim().length === 0 || note.length > RECOVERY_NOTE_MAX) {
    return yield* new TisValidationError({ reason: `note must be 1 to ${RECOVERY_NOTE_MAX} characters` });
  }
  if (typeof reconcileKey !== "string" || reconcileKey.length > MAX_KEY_LENGTH || !db.isInitialized()) {
    return yield* OrderCodes.make("order_not_found");
  }
  const to = action === "safe_retry" ? "resolved_retry" : "resolved_refund";
  const held = yield* readCase(db, reconcileKey);
  if (held === null) return yield* OrderCodes.make("order_not_found");
  if (held.status === to) {
    return { reconcileKey, status: to, utn: yield* ticketOf(db, reconcileKey), duplicate: true } satisfies ResolvedOrder;
  }
  const order = storedOrder(held);
  if (held.status !== "needs_review" || order === null) {
    return yield* OrderCodes.make("order_not_in_review", { fields: { status: held.status } });
  }
  if (action === "safe_retry") yield* requireInTime(db, order);
  const work =
    action === "agreed_refund"
      ? refundOrder(book, order, note)
      : runner.finish(order, { from: "needs_review", note }).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const errorCode = codeOf(Cause.squash(cause));
              yield* db.transactSync(function* (tx) {
                const nowMs = now();
                yield* tx.exec("UPDATE tis_recovery_cases SET last_error_code = ?, updated_at = ? WHERE reconcile_key = ?", [
                  errorCode,
                  nowMs,
                  reconcileKey,
                ]);
                yield* audit(tx, { reconcileKey, actor: "operator", from: "needs_review", to: "needs_review", action, note, nowMs });
              });
              return yield* OrderCodes.make("order_retry_failed", { fields: { errorCode } });
            }),
          ),
        );
  yield* runner.alone(order.request.quote, work);
  return { reconcileKey, status: to, utn: yield* ticketOf(db, reconcileKey), duplicate: false } satisfies ResolvedOrder;
});
