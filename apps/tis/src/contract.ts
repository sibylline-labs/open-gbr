/**
 * Shared RPC contract & canonical Mandate verbs for `open-gbr-tis`.
 *
 * Zero `cloudflare:workers` imports so callers (`apps/gateway`, `apps/darwin-ingest`,
 * the page and pure unit tests) can import types and constants directly.
 */
import * as Schema from "effect/Schema";
import type { OrgId } from "@sibylline-labs/hera";
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import type {
  AftercareCircumstance,
  CouponType,
  DelayRepayScheme,
  Pence,
  Refundability,
  RenderedAztecSvg,
  Rsps3001DecodedBarcode,
  Rsps3001TravelClass,
  Rsps3030ItineraryLeg,
  Rsps3030PdfArtifact,
  Rsps3030PkpassArtifact,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TicketBand,
  TicketChangeQuote,
} from "../../../packages/rail-core/src/index.ts";
import { toIsoDate } from "../../../packages/rail-core/src/index.ts";
import type {
  AssistTrain,
  FulfilmentMethod,
  LennonJournalLine,
  RspSignedBarcode,
  TocRevenueAllocation,
  TocWeightShare,
} from "../../../packages/rail-twins/src/index.ts";

export { UNKNOWN_OPERATOR } from "../../../packages/rail-twins/src/passenger-assist-twin.ts";

/** Canonical 2-segment Mandate v1 verb for UK rail ticket issuance. */
export const RAIL_TICKET_ISSUE_DOMAIN = "rail" as const;
export const RAIL_TICKET_ISSUE_ACTION = "ticket_issue" as const;
export const RAIL_TICKET_ISSUE_VERB = `${RAIL_TICKET_ISSUE_DOMAIN}:${RAIL_TICKET_ISSUE_ACTION}` as const;

/** Canonical 2-segment Mandate v1 verb for UK Delay Repay payout settlement. */
export const RAIL_DELAY_REPAY_DOMAIN = "rail" as const;
export const RAIL_DELAY_REPAY_ACTION = "delay_repay" as const;
export const RAIL_DELAY_REPAY_VERB = `${RAIL_DELAY_REPAY_DOMAIN}:${RAIL_DELAY_REPAY_ACTION}` as const;

/** Canonical 2-segment Mandate v1 verbs for changing and refunding a ticket already issued. */
export const RAIL_TICKET_CHANGE_VERB = "rail:ticket_change" as const;
export const RAIL_TICKET_REFUND_VERB = "rail:ticket_refund" as const;

/** Canonical reference tenant `OrgId` shared across `gateway`, `darwin-ingest`, and `tis`. */
export const OPEN_GBR_DEFAULT_ORG_ID: OrgId = HeraSchema.decodeSync(
  HeraSchema.OrgId,
  "org_01JGBR00000000000000000000",
);

export interface SplitTicketLegInput {
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: number;
  readonly ticketType: string;
  readonly tocShares: readonly TocWeightShare[];
}

export interface TocSettlementSummary {
  readonly tocCode: string;
  readonly revenueCreditPence: Pence;
  readonly delayRepayDebitPence: Pence;
  /** Revenue given back in refunds. Absent when there was none. */
  readonly refundDebitPence?: Pence;
  /** Revenue gained, or lost when negative, as tickets were changed. Absent when none were. */
  readonly exchangeNetPence?: number;
  readonly netSettlementPence: number;
}

export interface LennonNightlyExport {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly externalRef: string;
  readonly totalDebitPence: Pence;
  readonly totalCreditPence: Pence;
  readonly totalDebitGbp: string;
  readonly totalCreditGbp: string;
  readonly lineCount: number;
  readonly tocSummaries: readonly TocSettlementSummary[];
  readonly records: readonly string[];
}

/** Who a ticket was sold to. A change is priced for the same people. */
export interface TicketParty {
  readonly adults: number;
  readonly children: number;
  readonly railcard: string | null;
}

/** @pragma:obj srn:obj:tis/ticket#quoted (entry) */
export interface QuotedTicketInput {
  readonly reconcileKey: string;
  /** `orderPickupHash` of the secret that collects the ticket. Without one, only the reply to this request carries it. */
  readonly pickupHash?: string;
  readonly sequence9: string;
  readonly couponType: CouponType;
  readonly validDate: string;
  readonly fulfilmentMethod: FulfilmentMethod;
  readonly retailerId: string;
  readonly isReturnTicket: boolean;
  readonly delayRepayScheme: DelayRepayScheme;
  /** Signed into the barcode. Standard when omitted. */
  readonly travelClass?: "standard" | "first";
  /** 3-character fares feed ticket code, signed into the barcode. */
  readonly ticketCode?: string;
  /** Whose refund and change rules the ticket follows. A ticket sold without one follows Advance rules. */
  readonly ticketBand?: TicketBand;
  /** When the train it was sold for is due out, HH:MM. Says whose cancellation counts, and when a change is too late. */
  readonly departureTime?: string;
  /** A ticket sold without one cannot be changed. */
  readonly party?: TicketParty;
  readonly legs: readonly SplitTicketLegInput[];
  readonly seatReservation?: {
    readonly holdId: string;
    readonly trainKey: string;
    readonly seats: number;
  };
}

/** @pragma:obj srn:obj:tis/mandate#verified (minted: open-gbr-gateway) */
export interface VerifiedSpendMandate {
  readonly mandateId: string;
  readonly maxPence: number;
  readonly allowedOriginCrs: string;
  readonly allowedDestinationCrs: string;
}

/** @pragma:obj srn:obj:tis/settlement#reserved (minted: open-gbr-tis) */
export interface ReservedSettlementPayload {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly totalPence: Pence;
  readonly lines: readonly LennonJournalLine[];
}

/** @pragma:obj srn:obj:tis/ticket#issued (minted: open-gbr-tis) */
export interface IssuedTicketPayload {
  readonly utn: string;
  readonly reconcileKey: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly totalPence: Pence;
  readonly tocAllocations: readonly TocRevenueAllocation[];
  readonly rars2HoldId: string | null;
  readonly todCtr: string | null;
  readonly barcode: RspSignedBarcode;
  /** Signed `RET:` coupon barcode sharing `utn` with swapped origin/destination on return tickets (RSPS3001 §2.6.4). */
  readonly returnBarcode?: RspSignedBarcode;
}

export interface IssueTicketRequest {
  readonly quote: QuotedTicketInput;
  readonly mandate: VerifiedSpendMandate;
}

export interface DelayRepayClaimRequest {
  readonly claimReconcileKey: string;
  readonly utn: string;
  readonly legIndex: 0 | 1;
  readonly delayMinutes: number;
  readonly delayedToc: string;
  readonly mandate: VerifiedSpendMandate;
}

export interface DelayRepayClaimReceipt {
  readonly claimReconcileKey: string;
  readonly utn: string;
  readonly eligible: boolean;
  readonly bandMinutes: 0 | 15 | 30 | 60 | 120;
  readonly deltaPence: Pence;
  readonly cumulativePaidPence: Pence;
  readonly duplicate: boolean;
}

/**
 * Automated Delay Repay settlement request dispatched by `open-gbr-darwin-ingest`'s
 * `delaysDoor` queue consumer for every observed `DarwinDelayEvent`.
 */
export interface DarwinDelayEventClaimRequest {
  readonly kind: "darwin_event";
  readonly eventId: string;
  readonly boardingCrs: string;
  readonly alightingCrs: string | null;
  readonly callingCrs?: ReadonlyArray<string>;
  readonly delayMinutes: number;
  readonly delayedToc: string | null;
  readonly serviceId: string;
  readonly scheduledDeparture: string;
  readonly observedAt: string;
  readonly source: "live" | "published-timetable" | "fixture";
}

export interface DarwinDelayRepayBatchReceipt {
  readonly eventId: string;
  readonly boardingCrs: string;
  readonly alightingCrs: string | null;
  readonly delayMinutes: number;
  readonly matchedTickets: number;
  readonly settledCount: number;
  readonly duplicateCount: number;
  readonly totalDeltaPence: Pence;
  readonly receipts: readonly DelayRepayClaimReceipt[];
}

/** A request with the gateway's signature over it. `attestTicketRequest` makes one. */
export type Attested<Request> = Request & { readonly attestation: string };

/** A spend Mandate the gateway verified for one ticket. */
export interface VerifiedTicketMandate {
  readonly mandateId: string;
  readonly maxPence: number;
  readonly ticketUtn: string;
}

export interface VerifiedChangeMandate extends VerifiedTicketMandate {
  readonly allowedOriginCrs: string;
  readonly allowedDestinationCrs: string;
}

/** What the ledger holds about a ticket, whether or not it is still good. */
export interface TicketRecord {
  readonly utn: string;
  readonly status: "issued" | "partially_refunded" | "refunded" | "exchanged";
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly totalPence: Pence;
  readonly isReturn: boolean;
  /** `null` when the sale did not record one. */
  readonly band: TicketBand | null;
  readonly delayRepayScheme: DelayRepayScheme;
  readonly ticketCode: string | null;
  readonly travelClass: Rsps3001TravelClass;
  readonly travelDate: string;
  /** `null` when the sale did not record a train. */
  readonly departureTime: string | null;
  /** `null` when the sale did not record who it was for. */
  readonly party: TicketParty | null;
  /** Delay Repay and refunds already paid on it. */
  readonly paidBackPence: Pence;
}

export interface RefundQuoteRequest {
  readonly utn: string;
  /** The gateway establishes this from Darwin. It is never what the passenger typed. */
  readonly circumstance: AftercareCircumstance;
  /** The single fare for the outward leg of a return, when that leg was travelled. Omit it when nothing was. */
  readonly usedOutwardFarePence?: number;
}

/** @pragma:obj srn:obj:tis/refund#requested (entry) */
export interface RefundTicketRequest extends RefundQuoteRequest {
  readonly refundReconcileKey: string;
  readonly mandate: VerifiedTicketMandate;
}

export type RefundQuote = Refundability & {
  readonly utn: string;
  readonly farePence: Pence;
  /** Delay Repay and refunds already paid on this ticket. */
  readonly alreadyPaidPence: Pence;
};

/** @pragma:obj srn:obj:tis/refund#reserved (minted: open-gbr-tis, terminal) */
export interface ReservedRefundPayload {
  readonly refundReconcileKey: string;
  readonly utn: string;
  readonly status: "refunded" | "partially_refunded";
  readonly grossReversedPence: Pence;
  readonly adminFeePence: Pence;
  readonly netRefundPence: Pence;
  readonly lines: readonly LennonJournalLine[];
}

export interface TicketRefundReceipt extends Omit<ReservedRefundPayload, "lines"> {
  readonly duplicate: boolean;
}

export interface ChangeQuoteRequest {
  readonly utn: string;
  readonly newFarePence: number;
  /** The gateway establishes both of these from Darwin. They are never what the passenger typed. */
  readonly circumstance: AftercareCircumstance;
  readonly departed: boolean;
}

/** @pragma:obj srn:obj:tis/exchange#requested (entry) */
export interface ChangeTicketRequest extends Omit<ChangeQuoteRequest, "newFarePence"> {
  /** The new ticket. Its `reconcileKey` identifies the whole change. */
  readonly quote: QuotedTicketInput;
  readonly mandate: VerifiedChangeMandate;
}

export type ChangeQuote = TicketChangeQuote & {
  readonly utn: string;
  readonly oldFarePence: Pence;
  readonly newFarePence: Pence;
};

/** @pragma:obj srn:obj:tis/exchange#reserved (minted: open-gbr-tis, terminal) */
export interface ReservedExchangePayload {
  readonly exchangeReconcileKey: string;
  readonly oldUtn: string;
  readonly newUtn: string;
  readonly oldFarePence: Pence;
  readonly newFarePence: Pence;
  readonly fareDifferencePence: Pence;
  readonly adminFeePence: Pence;
  readonly totalDuePence: Pence;
  readonly lines: readonly LennonJournalLine[];
}

export interface TicketExchangeReceipt extends Omit<ReservedExchangePayload, "newUtn" | "lines"> {
  readonly ticket: IssuedTicketPayload;
  readonly duplicate: boolean;
}

/** Where an order stands. `pending` is the first attempt, still running or cut off. */
export const ORDER_STATUSES = [
  "pending",
  "reconciling",
  "issued",
  "needs_review",
  "resolved_retry",
  "resolved_refund",
  "refused",
] as const;
export type OrderStatusName = (typeof ORDER_STATUSES)[number];

/** What anyone who holds an order's reconcile key may know about it. The key is in the accounts, so it opens no ticket. */
export interface OrderStatus {
  readonly reconcileKey: string;
  readonly status: OrderStatusName;
  readonly updatedAt: string;
}

/** Asks for an order's ticket. Only the buyer can work out the secret. */
export interface CollectOrderRequest {
  readonly reconcileKey: string;
  readonly pickupSecret: string;
}

export interface CollectedOrder extends OrderStatus {
  /** Set while the order has a ticket that is good for travel. */
  readonly ticket: {
    readonly utn: string;
    readonly barcode233: string;
    readonly returnBarcode233?: string;
    readonly totalPence: Pence;
  } | null;
}

export const OrderCodes = HeraError.codes("open_gbr_tis", {
  order_reconciling: { status: 409, publicMessage: "We are checking your ticket with the railway. Do not pay again" },
  order_refunded: { status: 409, publicMessage: "This order was refunded. Start a new one to buy again" },
  order_not_found: { status: 404, publicMessage: "There is no such order" },
  order_not_in_review: { status: 409, publicMessage: "This order is not waiting for an operator" },
  order_too_late: { status: 409, publicMessage: "The day of travel has come, so this order can only be refunded" },
  order_retry_failed: { status: 503, publicMessage: "The railway still gave no ticket. The order stays in review" },
});

export const RECOVERY_NOTE_MAX = 500;
export const RECOVERY_ACTIONS = ["safe_retry", "agreed_refund"] as const;
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];

/** @pragma:obj srn:obj:tis/recovery#requested (entry) */
export interface ResolveOrderRequest {
  readonly reconcileKey: string;
  readonly action: RecoveryAction;
  /** Why, in the operator's words. It is kept for good, so it must not name the passenger. */
  readonly note: string;
}

/** @pragma:obj srn:obj:tis/recovery#reserved (minted: open-gbr-tis, terminal) */
export interface ReservedOrderRefund {
  readonly reconcileKey: string;
  readonly amountPence: Pence;
  /** The sale or change as it would have been posted, then the same lines the other way round. */
  readonly lines: readonly LennonJournalLine[];
}

export interface ResolvedOrder {
  readonly reconcileKey: string;
  readonly status: "resolved_retry" | "resolved_refund";
  readonly utn: string | null;
  readonly duplicate: boolean;
}

/** One line of an order's history. None is ever changed or deleted. */
export interface RecoveryAuditEntry {
  readonly actor: "ledger" | "operator";
  readonly from: OrderStatusName;
  readonly to: OrderStatusName;
  readonly action: string;
  readonly note: string;
  readonly at: string;
}

/** An order waiting for an operator. */
export interface OrderInReview {
  readonly reconcileKey: string;
  readonly kind: "ticket_issue" | "ticket_change";
  readonly attempts: number;
  readonly lastErrorCode: string | null;
  readonly amountPence: Pence;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly travelDate: string;
  readonly openedAt: string;
  readonly audit: readonly RecoveryAuditEntry[];
}

/** The longest-waiting orders first. `waiting` counts all of them. */
export interface RecoveryQueue {
  readonly waiting: number;
  readonly orders: readonly OrderInReview[];
}

export interface ExportNightlyLennonRequest {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly mandate: VerifiedSpendMandate;
}

export interface TisLedgerSummary {
  readonly initialized: boolean;
  readonly ticketCount: number;
  readonly claimCount: number;
  readonly settledBatchCount: number;
  readonly totalDebitPence: number;
  readonly totalCreditPence: number;
  readonly balanced: boolean;
  readonly tocSummaries: readonly TocSettlementSummary[];
}

export interface FulfilEticketRpcRequest {
  /** Verified 233-char RSPS3001 v03-00 Type 06 barcode emitted by `TisLedger.issueTicket`. */
  readonly barcode233: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly originName?: string;
  readonly destinationName?: string;
  readonly ticketTypeCode?: string;
  readonly ticketTypeName?: string;
  readonly routeDescription?: string;
  readonly travelClass?: Rsps3001TravelClass;
  readonly couponType?: CouponType;
  readonly validUntilDate?: string;
  readonly departureTime?: string;
  readonly restrictionCode?: string;
  readonly railcardLabel?: string;
  readonly itineraryLegs?: readonly Rsps3030ItineraryLeg[];
}

export interface FulfilledEticketBundle {
  readonly utn: string;
  readonly ubi: string;
  readonly barcode233: string;
  readonly decoded: Rsps3001DecodedBarcode;
  readonly aztecSvg: RenderedAztecSvg;
  readonly pdf: Rsps3030PdfArtifact;
  readonly pkpass: Rsps3030PkpassArtifact;
  readonly watermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
}

/** The most a passenger can write for station staff. */
export const ASSIST_NOTE_MAX = 280;
const ASSIST_TRAINS_MAX = 8;

/** The help a passenger asks for on one leg of a ticket. It names nobody: no field takes a name, an email or a phone number. */
const assistAmendFields = {
  /** The day of the first train, `YYYY-MM-DD`. */
  date: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
    Schema.makeFilter((value: string) => toIsoDate(value) !== null, { expected: "a day the calendar holds" }),
  ),
  /** Every train on the leg, in order. Each one's company has to answer. */
  trains: Schema.Array(
    HeraSchema.closedStruct({
      from: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)),
      to: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)),
      operator: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/u)),
      departs: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u)),
    }),
  ).check(Schema.isBetweenLength(1, ASSIST_TRAINS_MAX)),
  needs: HeraSchema.closedStruct({
    wheelchair: Schema.Boolean,
    rampNeeded: Schema.Boolean,
    visualAid: Schema.Boolean,
    hearingAid: Schema.Boolean,
  }),
  notes: Schema.String.check(Schema.isPattern(/^[^\p{Cc}]*$/u), Schema.isMaxLength(ASSIST_NOTE_MAX)),
};
export const AssistAmend = HeraSchema.closedStruct(assistAmendFields);
export type AssistAmend = typeof AssistAmend.Type;
/** For a schema that carries an ask beside something else. */
export const assistAskFields = { leg: Schema.Literals(["outward", "return"]), ...assistAmendFields };
export const AssistAsk = HeraSchema.closedStruct(assistAskFields);
export type AssistAsk = typeof AssistAsk.Type;

export const AssistRequestId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u));

export type AssistStatus = "submitted" | "confirmed" | "amended" | "pending_timeout" | "cancelled";

/** One request as its passenger sees it. After a cancel, or 28 days after travel, its needs are blank. */
export interface AssistRequest extends AssistAmend {
  readonly requestId: string;
  readonly utn: string;
  readonly leg: AssistAsk["leg"];
  readonly status: AssistStatus;
  readonly trains: readonly (AssistTrain & { readonly acknowledged: boolean })[];
  /** When silence starts to count as no answer. */
  readonly answerBy: string;
}

export const AssistCodes = HeraError.codes("open_gbr_tis", {
  assist_exists: { status: 409, publicMessage: "There is already a request for this journey. Change or cancel that one" },
  assist_closed: { status: 409, publicMessage: "This request can no longer be changed. Cancel it and ask again" },
  assist_not_found: { status: 404, publicMessage: "This ticket has no such request" },
  assist_ticket_unknown: { status: 404, publicMessage: "That ticket was not sold here" },
  assist_wrong_journey: { status: 422, publicMessage: "Those trains or that day are not this ticket's journey" },
  assist_nothing_needed: { status: 422, publicMessage: "Say what help is needed" },
  assist_departed: { status: 409, publicMessage: "That train has already left" },
  assist_limit: { status: 409, publicMessage: "This ticket has had as many requests or changes as it can" },
});

/** Least-privilege RPC surface bound by `open-gbr-darwin-ingest` (`TisDelayRepayEntrypoint`). */
export interface TisDelayRepayBinding {
  /** Moves money. Needs an attestation signed under `TIS_ATTESTATION_KEY`. */
  delayRepay(
    orgId: OrgId,
    request: Attested<DarwinDelayEventClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>>;
}

/** Full TIS RPC surface bound by `open-gbr-gateway` (`TisEntrypoint`). */
export interface TisBinding {
  /** Moves money. Needs a verified `rail:ticket_issue` Mandate and the gateway's attestation. */
  issue(
    orgId: OrgId,
    request: Attested<IssueTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<IssuedTicketPayload>>;
  /** Moves money. Needs a verified `rail:delay_repay` Mandate and the gateway's attestation. */
  delayRepay(
    orgId: OrgId,
    request: Attested<DelayRepayClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt>>;
  /** Moves money. Needs a verified `rail:ticket_change` Mandate and the gateway's attestation. */
  change(
    orgId: OrgId,
    request: Attested<ChangeTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<TicketExchangeReceipt>>;
  /** Moves money. Needs a verified `rail:ticket_refund` Mandate and the gateway's attestation. */
  refund(
    orgId: OrgId,
    request: Attested<RefundTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<TicketRefundReceipt>>;
  /** Checks the barcode's signature and reads its ticket. Unlike `verifyEticket`, it answers for a dead one too. */
  ticketRecord(orgId: OrgId, barcode233: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<TicketRecord>>;
  /** Passenger Assist. The barcode is the proof: each call checks that it is signed and still good. */
  requestAssist(orgId: OrgId, barcode233: string, ask: AssistAsk, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<AssistRequest>>;
  /** Every request made for the ticket, newest first. */
  readAssist(orgId: OrgId, barcode233: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<readonly AssistRequest[]>>;
  amendAssist(orgId: OrgId, barcode233: string, requestId: string, ask: AssistAmend, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<AssistRequest>>;
  cancelAssist(orgId: OrgId, barcode233: string, requestId: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<AssistRequest>>;
  quoteChange(orgId: OrgId, request: ChangeQuoteRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<ChangeQuote>>;
  quoteRefund(orgId: OrgId, request: RefundQuoteRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<RefundQuote>>;
  /** Where a sale or a change stands, for whoever holds its key. */
  orderStatus(orgId: OrgId, reconcileKey: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<OrderStatus>>;
  /** The same with its ticket, for the buyer. */
  collectOrder(orgId: OrgId, request: CollectOrderRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<CollectedOrder>>;
  /** Orders that recovery could not finish. */
  recoveryQueue(orgId: OrgId, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<RecoveryQueue>>;
  /** Settles one of them. Needs the gateway's attestation that an operator asked. */
  resolveOrder(
    orgId: OrgId,
    request: Attested<ResolveOrderRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<ResolvedOrder>>;
  /** Exports the nightly LENNON settlement batch. Needs an attestation signed under `TIS_ATTESTATION_KEY`. */
  exportNightlyLennon(
    orgId: OrgId,
    request: Attested<ExportNightlyLennonRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<LennonNightlyExport>>;
  fulfilEticket(
    request: FulfilEticketRpcRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<FulfilledEticketBundle>>;
  verifyEticket(
    barcode233: string,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<Rsps3001DecodedBarcode>>;
}
