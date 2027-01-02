/**
 * Refunds and changes of tickets already issued.
 *
 * The ledger commits first. The same transaction registers the rail calls a dead ticket still owes
 * (hotlist its barcode, release its seat, cancel its collection reference), and the alarm retries them.
 * `isTicketVoid` reads the ledger, so the old barcode stops verifying at the commit, not at the rail call.
 */
import { Effect, Schema } from "effect";
import { Hera, type HeraSqlClient, type HeraSyncTx } from "@sibylline-labs/hera";
import { verifier, type Minted } from "@sibylline-labs/hera/v1";
import {
  AFTERCARE_CIRCUMSTANCES,
  evaluateRefundability,
  mintPence,
  quoteTicketChange,
  type AftercareCircumstance,
  type TicketBand,
} from "../../../packages/rail-core/src/index.ts";
import type { RspSignedBarcode, TocRevenueAllocation } from "../../../packages/rail-twins/src/index.ts";
import { endAssistFor } from "./assist.ts";
import type {
  ChangeQuote,
  ChangeQuoteRequest,
  ChangeTicketRequest,
  RefundQuote,
  RefundQuoteRequest,
  RefundTicketRequest,
  ReservedExchangePayload,
  ReservedRefundPayload,
  TicketExchangeReceipt,
  TicketRecord,
  TicketRefundReceipt,
  VerifiedTicketMandate,
} from "./contract.ts";
import { checkSellable, giveBackRail, reserveAndSign } from "./fulfilment.ts";
import {
  completeReconcileKey,
  insertIssuedTicket,
  insertJournalLines,
  londonToday,
  mintIssuedTicket,
  readPayouts,
  requireUnclaimed,
  requireUnmoved,
  TICKET_COLUMNS,
  writeReconcileKey,
  type ReconcileKind,
  type TicketRow,
} from "./ledger-writes.ts";
import {
  allocateSplitTicketRevenue,
  assertDoubleEntryBalanced,
  buildTicketExchangeJournal,
  buildTicketRefundJournal,
} from "./lennon.ts";
import { TICKETS } from "./lifecycle.ts";
import { closeFirstAttempt, isReconciling, openOrder, type OrderBook, requireRepeatable, requireSameBuyer, type Resume, settleOrder } from "./recovery.ts";
import { Rars2Port, RspSigningPort, TisLedgerError, TisMandateError, TisValidationError, TodPort } from "./ports.ts";

const MAX_RECONCILE_KEY_LENGTH = 256;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** What a ticket that stopped being valid still owes the rail. */
export const VoidTicket = Schema.Struct({
  utn: Schema.String,
  reason: Schema.Literals(["refunded", "exchanged"]),
  holdId: Schema.NullOr(Schema.String),
  /** The key its station collection reference was issued under. */
  todReconcileKey: Schema.NullOr(Schema.String),
});

/** Every step may run again: each one changes nothing the second time. */
export const settleVoidTicket = Hera.fn("Tis.settleVoidTicket")(function* (ticket: typeof VoidTicket.Type) {
  const signer = yield* RspSigningPort;
  yield* signer.hotlistBarcode(ticket.utn, ticket.reason);
  if (ticket.holdId !== null) yield* (yield* Rars2Port).releaseSeat(ticket.holdId);
  if (ticket.todReconcileKey !== null) {
    const tod = yield* TodPort;
    const collection = yield* tod.lookupCollectionRef(ticket.todReconcileKey);
    if (collection?.status === "issued") yield* tod.cancelCollectionRef(ticket.todReconcileKey);
  }
  return null;
});

const oweRailSettlement = (tx: HeraSyncTx, ticket: TicketRow, reason: (typeof VoidTicket.Type)["reason"]) =>
  tx.enqueueOperation<typeof VoidTicket.Type>({
    channel: "void-ticket",
    id: ticket.utn,
    op: "settleVoidTicket",
    payload: {
      utn: ticket.utn,
      reason,
      holdId: ticket.rars2_hold_id,
      todReconcileKey: ticket.tod_ctr === null ? null : ticket.reconcile_key,
    },
  });

// Zero is a real cap: a change the railway caused can cost nothing.
const requireMandate = (mandate: VerifiedTicketMandate, utn: string, amountPence: number) => {
  if (!mandate.mandateId || !Number.isSafeInteger(mandate.maxPence) || mandate.maxPence < 0) {
    return Effect.fail(new TisMandateError({ reason: "verified mandate requires a maxPence of zero or more whole pence" }));
  }
  if (mandate.ticketUtn !== utn) {
    return Effect.fail(new TisMandateError({ reason: "mandate is for another ticket" }));
  }
  return amountPence > mandate.maxPence
    ? Effect.fail(new TisMandateError({ reason: `amount ${amountPence}p exceeds mandate cap ${mandate.maxPence}p` }))
    : Effect.void;
};

export const reserveTicketRefund = verifier(
  {
    name: "reserve-ticket-refund",
    from: ["srn:obj:tis/refund#requested", "srn:obj:tis/mandate#verified"],
    to: "srn:obj:tis/refund#reserved",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (payload: ReservedRefundPayload, mandate: VerifiedTicketMandate) =>
    Effect.gen(function* () {
      yield* requireMandate(mandate, payload.utn, payload.netRefundPence);
      yield* assertDoubleEntryBalanced(payload.lines);
      return payload;
    }),
);

export const reserveTicketExchange = verifier(
  {
    name: "reserve-ticket-exchange",
    from: ["srn:obj:tis/exchange#requested", "srn:obj:tis/mandate#verified"],
    to: "srn:obj:tis/exchange#reserved",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (payload: ReservedExchangePayload, mandate: VerifiedTicketMandate) =>
    Effect.gen(function* () {
      yield* requireMandate(mandate, payload.oldUtn, payload.totalDuePence);
      yield* assertDoubleEntryBalanced(payload.lines);
      return payload;
    }),
);

/**
 * A key names one request for good. Under another kind or another ticket it is refused, never replayed.
 * Answers whether an earlier attempt under this key stopped before its commit.
 */
const requireOwnKey = Hera.fn("Tis.requireOwnKey")(function* (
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

/** A ticket as the ledger alone knows it. The signed barcode holds the rest of its record. */
export type TicketFacts = Omit<TicketRecord, "travelClass" | "travelDate"> & { readonly travelDate: string | null };

/** What is on record about a ticket, dead ones included. */
export const readTicketFacts = Hera.fn("Tis.readTicketFacts")(function* (db: HeraSqlClient, utn: string) {
  const rows = db.isInitialized()
    ? yield* db.query<TicketRow>(`SELECT ${TICKET_COLUMNS} FROM tis_tickets WHERE utn = ?`, [utn])
    : [];
  const ticket = rows[0];
  if (!ticket) return yield* new TisLedgerError({ reason: "ticket_not_found" });
  const { delayRepayPence, refundedPence } = yield* readPayouts(db, utn);
  return {
    utn: ticket.utn,
    status: ticket.status,
    originCrs: ticket.origin_crs,
    destinationCrs: ticket.destination_crs,
    totalPence: yield* mintPence(ticket.total_pence),
    isReturn: ticket.is_return === 1,
    band: ticket.ticket_band,
    delayRepayScheme: ticket.delay_repay_scheme === "dr30" ? "dr30" : "dr15",
    ticketCode: ticket.ticket_code,
    travelDate: ticket.travel_date,
    departureTime: ticket.departure_time,
    party:
      ticket.party_adults === null
        ? null
        : { adults: ticket.party_adults, children: ticket.party_children ?? 0, railcard: ticket.party_railcard },
    paidBackPence: yield* mintPence(delayRepayPence + refundedPence),
  } satisfies TicketFacts;
});

const readTicket = Hera.fn("Tis.readTicket")(function* (db: HeraSqlClient, utn: string) {
  const rows = db.isInitialized()
    ? yield* db.query<TicketRow>(`SELECT ${TICKET_COLUMNS} FROM tis_tickets WHERE utn = ?`, [utn])
    : [];
  const ticket = rows[0];
  if (!ticket) return yield* new TisLedgerError({ reason: "ticket_not_found" });
  if (ticket.status !== "issued") return yield* new TisLedgerError({ reason: "ticket_not_issued" });
  return { ticket, payouts: yield* readPayouts(db, utn) };
});

const allocationsOf = (ticket: TicketRow) => JSON.parse(ticket.allocations_json) as readonly TocRevenueAllocation[];

export const isTicketVoid = Hera.fn("Tis.isTicketVoid")(function* (db: HeraSqlClient, utn: string) {
  const rows = db.isInitialized()
    ? yield* db.query<Pick<TicketRow, "status">>("SELECT status FROM tis_tickets WHERE utn = ?", [utn])
    : [];
  if (rows[0] !== undefined && rows[0].status !== "issued") return true;
  return yield* (yield* RspSigningPort).isHotlisted(utn);
});

/** It decides the fee and is stored with the refund, so an unknown one is refused, not guessed at. */
const requireCircumstance = (circumstance: AftercareCircumstance) =>
  AFTERCARE_CIRCUMSTANCES.includes(circumstance)
    ? Effect.void
    : Effect.fail(new TisValidationError({ reason: `circumstance must be one of ${AFTERCARE_CIRCUMSTANCES.join(", ")}` }));

const priceRefund = Hera.fn("Tis.priceRefund")(function* (db: HeraSqlClient, request: RefundQuoteRequest) {
  yield* requireCircumstance(request.circumstance);
  const { ticket, payouts } = yield* readTicket(db, request.utn);
  const usedLegPence = yield* mintPence(request.usedOutwardFarePence ?? 0);
  if (request.usedOutwardFarePence !== undefined && (ticket.is_return !== 1 || usedLegPence === 0)) {
    return yield* new TisValidationError({ reason: "usedOutwardFarePence needs a return ticket and a fare above zero" });
  }
  const farePence = yield* mintPence(ticket.total_pence);
  const alreadyPaidPence = yield* mintPence(payouts.delayRepayPence + payouts.refundedPence);
  const today = yield* londonToday;
  const outcome = evaluateRefundability({
    band: ticket.ticket_band,
    totalPence: farePence,
    usedLegPence,
    alreadyPaidPence,
    valid: ticket.travel_date === null || ticket.travel_date <= today,
    circumstance: request.circumstance,
  });
  return { ticket, payouts, outcome, quote: { ...outcome, utn: ticket.utn, farePence, alreadyPaidPence } satisfies RefundQuote };
});

/** What a refund would pay now. Changes nothing. */
export const quoteRefund = (db: HeraSqlClient, request: RefundQuoteRequest) =>
  Effect.map(priceRefund(db, request), ({ quote }): RefundQuote => quote);

interface RefundRow {
  readonly utn: string;
  readonly kind: ReservedRefundPayload["status"];
  readonly gross_reversed_pence: number;
  readonly admin_fee_pence: number;
  readonly net_refund_pence: number;
}

/** Refunds one ticket, once. No rail call comes before the commit, so nothing can move between the price and the payout. */
export const refundTicket = Hera.fn("Tis.refundTicket")(function* (db: HeraSqlClient, request: RefundTicketRequest) {
  const { refundReconcileKey, utn, circumstance, mandate } = request;
  const key = { reconcileKey: refundReconcileKey, kind: "ticket_refund", payloadJson: JSON.stringify({ utn }) } as const;
  yield* requireOwnKey(db, key);

  const done = db.isInitialized()
    ? yield* db.query<RefundRow>(
        `SELECT utn, kind, gross_reversed_pence, admin_fee_pence, net_refund_pence
         FROM tis_refunds WHERE refund_reconcile_key = ?`,
        [refundReconcileKey],
      )
    : [];
  if (done[0]) {
    return {
      refundReconcileKey,
      utn: done[0].utn,
      status: done[0].kind,
      grossReversedPence: yield* mintPence(done[0].gross_reversed_pence),
      adminFeePence: yield* mintPence(done[0].admin_fee_pence),
      netRefundPence: yield* mintPence(done[0].net_refund_pence),
      duplicate: true,
    } satisfies TicketRefundReceipt;
  }

  const { ticket, payouts, outcome } = yield* priceRefund(db, request);
  if (!outcome.refundable) return yield* new TisLedgerError({ reason: outcome.reason });

  const lines = yield* buildTicketRefundJournal({ utn, refundReconcileKey, allocations: allocationsOf(ticket), ...outcome });
  const refund: Minted<ReservedRefundPayload, "reserved"> = yield* reserveTicketRefund(
    {
      refundReconcileKey,
      utn,
      status: request.usedOutwardFarePence === undefined ? "refunded" : "partially_refunded",
      grossReversedPence: outcome.grossPence,
      adminFeePence: outcome.adminFeePence,
      netRefundPence: outcome.netPence,
      lines,
    },
    mandate,
  );

  const nowMs = yield* Effect.sync(() => Date.now());
  yield* writeReconcileKey(db, { ...key, amountPence: refund.netRefundPence, createdAtMs: nowMs });
  yield* db.transactWithOutbox(function* (tx) {
    yield* requireUnmoved(tx, utn, payouts);
    yield* TICKETS.transition(tx, utn, { from: ["issued"], to: refund.status, set: { voided_at: nowMs } });
    yield* tx.exec(
      `INSERT INTO tis_refunds
       (refund_reconcile_key, utn, kind, gross_reversed_pence, admin_fee_pence, net_refund_pence, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        refundReconcileKey,
        utn,
        refund.status,
        refund.grossReversedPence,
        refund.adminFeePence,
        refund.netRefundPence,
        circumstance,
        nowMs,
      ],
    );
    yield* insertJournalLines(tx, refundReconcileKey, refund.lines, nowMs);
    yield* completeReconcileKey(tx, refundReconcileKey);
    yield* oweRailSettlement(tx, ticket, "refunded");
    yield* endAssistFor(tx, utn, nowMs);
    yield* tx.enqueueOutbox({
      type: "tis.ticket.refunded@1",
      payload: {
        utn,
        refundReconcileKey,
        status: refund.status,
        grossReversedPence: refund.grossReversedPence,
        adminFeePence: refund.adminFeePence,
        netRefundPence: refund.netRefundPence,
      },
    });
  });

  const { lines: _lines, ...receipt } = refund;
  return { ...receipt, duplicate: false } satisfies TicketRefundReceipt;
});

const priceChange = Hera.fn("Tis.priceChange")(function* (db: HeraSqlClient, request: ChangeQuoteRequest) {
  yield* requireCircumstance(request.circumstance);
  const { ticket, payouts } = yield* readTicket(db, request.utn);
  // Money already paid back would be paid back again on the new ticket.
  if (payouts.delayRepayPence + payouts.refundedPence > 0) {
    return yield* new TisLedgerError({ reason: "ticket_has_payouts" });
  }
  if (ticket.travel_date === null) return yield* new TisLedgerError({ reason: "travel_date_unknown" });
  const today = yield* londonToday;
  const oldFarePence = yield* mintPence(ticket.total_pence);
  const newFarePence = yield* mintPence(request.newFarePence);
  const outcome = quoteTicketChange({
    oldFarePence,
    newFarePence,
    // The ledger knows only the day. The caller knows the train.
    departed: request.departed || ticket.travel_date < today,
    circumstance: request.circumstance,
  });
  return { ticket, payouts, today, outcome, quote: { ...outcome, utn: ticket.utn, oldFarePence, newFarePence } satisfies ChangeQuote };
});

/** What a change would cost now. Changes nothing. */
export const quoteChange = (db: HeraSqlClient, request: ChangeQuoteRequest) =>
  Effect.map(priceChange(db, request), ({ quote }): ChangeQuote => quote);

interface ExchangeRow extends TicketRow {
  readonly old_utn: string;
  readonly old_fare_pence: number;
  readonly new_fare_pence: number;
  readonly fare_diff_pence: number;
  readonly admin_fee_pence: number;
  readonly total_due_pence: number;
}

/** A ticket bought with an Advance ticket keeps Advance rules. Otherwise one fee would make any Advance fare refundable. */
const bandAfterChange = (ticket: TicketRow, asked: TicketBand | undefined): TicketBand =>
  ticket.ticket_band === null || ticket.ticket_band === "advance" ? "advance" : (asked ?? "advance");

/**
 * Swaps one ticket for another on the same route.
 *
 * The new seat is held and the new barcode signed while the old ticket is still good. Only the commit
 * ends the old one, so a full train or a signing outage leaves the passenger with the ticket they had.
 */
export const changeTicket = Hera.fn("Tis.changeTicket")(function* (book: OrderBook, request: ChangeTicketRequest, resume?: Resume) {
  const { db } = book;
  const { utn: oldUtn, quote } = request;
  const exchangeReconcileKey = quote.reconcileKey;
  const key = {
    reconcileKey: exchangeReconcileKey,
    kind: "ticket_change",
    payloadJson: JSON.stringify({ oldUtn, sequence9: quote.sequence9, holdId: quote.seatReservation?.holdId ?? null }),
  } as const;
  const cutOff = yield* requireOwnKey(db, key);

  const done = db.isInitialized()
    ? yield* db.query<ExchangeRow>(
        `SELECT t.*, e.old_utn, e.old_fare_pence, e.new_fare_pence, e.fare_diff_pence, e.admin_fee_pence, e.total_due_pence
         FROM tis_exchanges e JOIN tis_tickets t ON t.utn = e.new_utn WHERE e.exchange_reconcile_key = ?`,
        [exchangeReconcileKey],
      )
    : [];
  if (done[0]) {
    yield* requireSameBuyer(db, quote);
    const row = done[0];
    return {
      exchangeReconcileKey,
      oldUtn: row.old_utn,
      oldFarePence: yield* mintPence(row.old_fare_pence),
      newFarePence: yield* mintPence(row.new_fare_pence),
      fareDifferencePence: yield* mintPence(row.fare_diff_pence),
      adminFeePence: yield* mintPence(row.admin_fee_pence),
      totalDuePence: yield* mintPence(row.total_due_pence),
      ticket: {
        utn: row.utn,
        reconcileKey: row.reconcile_key,
        originCrs: row.origin_crs,
        destinationCrs: row.destination_crs,
        totalPence: yield* mintPence(row.total_pence),
        tocAllocations: allocationsOf(row),
        rars2HoldId: row.rars2_hold_id,
        todCtr: row.tod_ctr,
        barcode: JSON.parse(row.barcode_json) as RspSignedBarcode,
      },
      duplicate: true,
    } satisfies TicketExchangeReceipt;
  }

  if (resume === undefined) yield* requireRepeatable(db, quote);
  return yield* commitChange(book, request, key, resume).pipe(
    // Recovery keeps what the rail gave until the order is settled.
    Effect.tapError((error) =>
      cutOff && resume === undefined && !isReconciling(error) ? giveBackRail(db, quote).pipe(Effect.ignore) : Effect.void,
    ),
  );
});

const commitChange = Hera.fn("Tis.commitChange")(function* (
  book: OrderBook,
  request: ChangeTicketRequest,
  key: { readonly reconcileKey: string; readonly kind: "ticket_change"; readonly payloadJson: string },
  resume: Resume | undefined,
) {
  const { db } = book;
  const { utn: oldUtn, quote, mandate } = request;
  const exchangeReconcileKey = key.reconcileKey;
  const { totalFarePence: newFarePence, perToc } = yield* allocateSplitTicketRevenue(quote.legs);
  if (newFarePence === 0) return yield* new TisValidationError({ reason: "the new fare must exceed zero pence" });
  const { ticket: old, payouts, today, outcome } = yield* priceChange(db, { ...request, newFarePence });
  if (!outcome.changeable) return yield* new TisLedgerError({ reason: outcome.reason });
  if (!ISO_DATE_RE.test(quote.validDate) || quote.validDate < today) {
    return yield* new TisValidationError({ reason: "the new ticket's validDate must be YYYY-MM-DD, today or later" });
  }

  const { header, originCrs, destinationCrs } = yield* checkSellable(quote);
  if (originCrs !== old.origin_crs || destinationCrs !== old.destination_crs || quote.isReturnTicket !== (old.is_return === 1)) {
    return yield* new TisValidationError({ reason: "a change keeps the ticket's route, and its single or return kind" });
  }
  if (mandate.allowedOriginCrs !== originCrs || mandate.allowedDestinationCrs !== destinationCrs) {
    return yield* new TisMandateError({ reason: "CRS route does not match verified mandate predicate" });
  }
  yield* requireUnclaimed(db, header.utn, quote.seatReservation?.holdId ?? null);

  const oldFarePence = yield* mintPence(old.total_pence);
  const { fareDifferencePence, adminFeePence, totalDuePence } = outcome;
  const lines = yield* buildTicketExchangeJournal({
    exchangeReconcileKey,
    oldUtn,
    oldFarePence,
    oldAllocations: allocationsOf(old),
    newUtn: header.utn,
    newFarePence,
    newAllocations: perToc,
    adminFeePence,
    totalDuePence,
  });
  const exchange: Minted<ReservedExchangePayload, "reserved"> = yield* reserveTicketExchange(
    {
      exchangeReconcileKey,
      oldUtn,
      newUtn: header.utn,
      oldFarePence,
      newFarePence,
      fareDifferencePence,
      adminFeePence,
      totalDuePence,
      lines,
    },
    mandate,
  );

  const nowMs = yield* Effect.sync(() => Date.now());
  if (resume === undefined) {
    yield* openOrder(book, { ...key, amountPence: exchange.totalDuePence }, { kind: "ticket_change", request, lines: exchange.lines });
  }
  const issued = yield* Effect.gen(function* () {
    const { rars2HoldId, barcode, todCtr } = yield* reserveAndSign({
      quote,
      header,
      originCrs,
      destinationCrs,
      farePence: newFarePence,
      resume: resume !== undefined,
    });
    const ticket = yield* mintIssuedTicket({
      utn: exchange.newUtn,
      reconcileKey: exchangeReconcileKey,
      originCrs,
      destinationCrs,
      totalPence: newFarePence,
      tocAllocations: perToc,
      rars2HoldId,
      todCtr,
      barcode,
    });

    yield* db.transactWithOutbox(function* (tx) {
      // Delay Repay or a refund may have landed while the rail was answering.
      yield* requireUnmoved(tx, oldUtn, payouts);
      yield* requireUnclaimed(tx, ticket.utn, ticket.rars2HoldId);
      yield* TICKETS.transition(tx, oldUtn, {
        from: ["issued"],
        to: "exchanged",
        set: { superseded_by_utn: exchange.newUtn, voided_at: nowMs },
      });
      yield* insertIssuedTicket(tx, ticket, {
        quote,
        band: bandAfterChange(old, quote.ticketBand),
        mandateId: mandate.mandateId,
        nowMs,
      });
      yield* tx.exec(
        `INSERT INTO tis_exchanges
         (exchange_reconcile_key, old_utn, new_utn, old_fare_pence, new_fare_pence, fare_diff_pence,
          admin_fee_pence, total_due_pence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          exchangeReconcileKey,
          oldUtn,
          exchange.newUtn,
          exchange.oldFarePence,
          exchange.newFarePence,
          exchange.fareDifferencePence,
          exchange.adminFeePence,
          exchange.totalDuePence,
          nowMs,
        ],
      );
      yield* insertJournalLines(tx, exchangeReconcileKey, exchange.lines, nowMs);
      yield* completeReconcileKey(tx, exchangeReconcileKey);
      yield* settleOrder(tx, exchangeReconcileKey, resume, book.now());
      yield* oweRailSettlement(tx, old, "exchanged");
      yield* endAssistFor(tx, oldUtn, nowMs);
      yield* tx.enqueueOutbox({
        type: "tis.ticket.exchanged@1",
        payload: {
          oldUtn,
          newUtn: exchange.newUtn,
          exchangeReconcileKey,
          fareDifferencePence: exchange.fareDifferencePence,
          adminFeePence: exchange.adminFeePence,
          totalDuePence: exchange.totalDuePence,
        },
      });
    });
    return ticket;
  }).pipe(Effect.catch((error) => (resume === undefined ? closeFirstAttempt(book, quote, error) : Effect.fail(error))));

  const { lines: _lines, newUtn: _newUtn, ...receipt } = exchange;
  return { ...receipt, ticket: issued, duplicate: false } satisfies TicketExchangeReceipt;
});
