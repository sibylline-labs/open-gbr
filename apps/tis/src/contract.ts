/**
 * Shared RPC contract & canonical Mandate verbs for `open-gbr-tis`.
 *
 * Zero `cloudflare:workers` imports so callers (`apps/gateway`, `apps/darwin-ingest`,
 * and pure unit tests) can import types and constants directly.
 */
import { HeraSchema, type HeraRpcInvokeMeta, type HeraRpcResult, type OrgId } from "@sibylline-labs/hera";
import type {
  CouponType,
  DelayRepayScheme,
  Pence,
  RenderedAztecSvg,
  Rsps3001DecodedBarcode,
  Rsps3001TravelClass,
  Rsps3030ItineraryLeg,
  Rsps3030PdfArtifact,
  Rsps3030PkpassArtifact,
  TEST_UNACCREDITED_WATERMARK_BANNER,
} from "../../../packages/rail-core/src/index.ts";
import type {
  FulfilmentMethod,
  LennonJournalLine,
  RspSignedBarcode,
  TocRevenueAllocation,
  TocWeightShare,
} from "../../../packages/rail-twins/src/index.ts";

/** Canonical 2-segment Mandate v1 verb for UK rail ticket issuance. */
export const RAIL_TICKET_ISSUE_DOMAIN = "rail" as const;
export const RAIL_TICKET_ISSUE_ACTION = "ticket_issue" as const;
export const RAIL_TICKET_ISSUE_VERB = `${RAIL_TICKET_ISSUE_DOMAIN}:${RAIL_TICKET_ISSUE_ACTION}` as const;

/** Canonical 2-segment Mandate v1 verb for UK Delay Repay payout settlement. */
export const RAIL_DELAY_REPAY_DOMAIN = "rail" as const;
export const RAIL_DELAY_REPAY_ACTION = "delay_repay" as const;
export const RAIL_DELAY_REPAY_VERB = `${RAIL_DELAY_REPAY_DOMAIN}:${RAIL_DELAY_REPAY_ACTION}` as const;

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

/** @pragma:obj srn:obj:tis/ticket#quoted (entry) */
export interface QuotedTicketInput {
  readonly reconcileKey: string;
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

/** Least-privilege RPC surface bound by `open-gbr-darwin-ingest` (`TisDelayRepayEntrypoint`). */
export interface TisDelayRepayBinding {
  delayRepay(
    orgId: OrgId,
    request: DarwinDelayEventClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>>;
}

/** Full TIS RPC surface bound by `open-gbr-gateway` (`TisEntrypoint`). */
export interface TisBinding {
  issue(
    orgId: OrgId,
    request: IssueTicketRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<IssuedTicketPayload>>;
  delayRepay(
    orgId: OrgId,
    request: DelayRepayClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt>>;
  exportNightlyLennon(
    orgId: OrgId,
    request: ExportNightlyLennonRequest,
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
