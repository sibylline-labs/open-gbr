import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import type { ReplayStore } from "@sibylline-labs/mandate";
import {
  assessDelayRepay,
  BoardQuery,
  type DepartureBoard,
} from "@open-gbr/darwin-ingest/contract";
import {
  areLinkedTerminals,
  type CouponType,
  CrsCode,
  type DelayRepayResult,
  type DelayRepayScheme,
  formatGbp,
  formatRsps3030TicketName,
  mintPence,
  normalizeRailcardCode,
  operatorName,
  type Pence,
  RAIL_REPLACEMENT,
  RAILCARD_RULES,
  RailcardQuerySchema,
  RSPS3001_BARCODE_LENGTH,
  RSPS3001_SPEC_VERSION,
  type Rsps3030ItineraryLeg,
  type Rsps3030PassJson,
  orderPickupHash,
  orderPickupSecret,
  saleReconcileKey,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
  ticketBand,
  type TicketBand,
  type TicketOption,
} from "@open-gbr/rail-core";
import {
  DEFAULT_TRAVEL_DATE,
  normalizeTocCode,
  type InspectedEticket,
  openEticket,
  lookUpCorridor,
  operatorOf,
  type PricedTrain,
  type RailReadPorts,
  searchTrains,
  splitLegsOf,
  type SplitLegSummary,
} from "@open-gbr/rail-tools";
import { attestTicketRequest } from "../../tis/src/attestation.ts";
import {
  type CollectOrderRequest,
  OPEN_GBR_DEFAULT_ORG_ID,
  type SplitTicketLegInput,
  type TicketParty,
} from "../../tis/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import {
  formatCrsRoute,
  type PresentedMandate,
  presentedSignatures,
  signGatewayAttestation,
  type VerifiedMandate,
  verifyMandate,
} from "./mandate.ts";

const MAX_ISSUE_BODY_BYTES = 65_536;
/** The most trains a board returns, so a claim finds its service on a busy one. */
const CLAIM_BOARD_ROWS = 20;
const ALPHANUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const TravelDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
export const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u));

/** What booking needs of the gateway's `api` door. */
export interface BookingDoor {
  readonly env: { readonly SESSION_SIGNING_KEY: string; readonly TIS_ATTESTATION_KEY?: string };
  readonly clients: Pick<GatewayClients, "darwin" | "journey" | "tis">;
}

export const IssueTicketRequest = Schema.Struct({
  from: CrsCode,
  to: CrsCode,
  date: Schema.optionalKey(TravelDate),
  departAfter: Schema.optionalKey(ClockTime),
  railcard: Schema.optionalKey(RailcardQuerySchema),
  farePence: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }))),
  couponType: Schema.optionalKey(Schema.Literals(["single", "season", "outward", "return"])),
  scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
  ticketCode: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z0-9]{3}$/))),
  travelClass: Schema.optionalKey(Schema.Literals(["standard", "first"])),
  /** Everyone `farePence` is for, with the Railcard they hold. One adult without them. */
  adults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))),
  children: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))),
  /** Zero-based passenger slot when buying multiple individual tickets under one Mandate. */
  passengerIndex: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 17 }))),
  mandate: Schema.optionalKey(Schema.Unknown),
});
export type IssueTicketRequest = typeof IssueTicketRequest.Type;

/** The delay is never part of the request: the gateway reads it from Darwin. */
export const DelayRepayClaim = Schema.Struct({
  barcode233: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{233}$/u)),
  /** The sold leg on the ticket, in the direction travelled. */
  from: CrsCode,
  to: CrsCode,
  /** Where the train actually departed, when diverted to a terminal linked to `from`. */
  boardAt: Schema.optionalKey(CrsCode),
  /** Where the train actually arrived, when diverted to a terminal linked to `to`. */
  alightAt: Schema.optionalKey(CrsCode),
  leg: Schema.Literals(["outward", "return"]),
  serviceId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_+/=-]{1,64}$/u)),
  mandate: Schema.optionalKey(Schema.Unknown),
});
export type DelayRepayClaim = typeof DelayRepayClaim.Type;

export const ClaimCodes = HeraError.codes("open_gbr", {
  station_not_linked: {
    status: 400,
    publicMessage: "That boarding or alighting station is not linked to the ticket's route",
  },
});

export class DelayUnknownError extends HeraError.define("DelayUnknownError", {
  code: "conflict",
  status: 409,
  publicMessage: "That train has no confirmed delay yet, so there is nothing to assess",
  fields: { serviceId: Schema.String },
}) {}

export class WrongTravelDayError extends HeraError.define("WrongTravelDayError", {
  code: "conflict",
  status: 409,
  publicMessage: "That ticket is not for a train running today",
  fields: { validFrom: Schema.String },
}) {}

export interface BookingDelayRepayStatus {
  readonly status: "live_assessed" | "unavailable";
  readonly scheme: DelayRepayScheme;
  readonly boardSource?: DepartureBoard["source"];
  readonly matchingServices: number;
  readonly eligibleServices: number;
  readonly maxRefundPence: Pence;
  readonly maxRefundDisplay: string;
  readonly sampleServiceId?: string;
  readonly sampleAssessment?: DelayRepayResult | null;
}

export interface FulfilledEticketResponse {
  readonly barcodeType: "06";
  readonly utn: string;
  readonly ubi: string;
  readonly issuingSystemId: string;
  readonly couponType: CouponType;
  readonly unaccreditedTestWatermark: typeof TEST_UNACCREDITED_WATERMARK_SHORT;
  readonly watermarkBanner: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly crsRoute: string;
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  /** Real 233-character RSPS3001 v03-00 Type 06 signed barcode. */
  readonly barcode233: string;
  /** Alias for `barcode233` carrying the real 233-character RSPS3001 barcode. */
  readonly payload: string;
  readonly validForRailTravel: false;
  readonly barrierAccepted: false;
  readonly rsps3001: {
    readonly specVersion: typeof RSPS3001_SPEC_VERSION;
    readonly barcodeLength: number;
    readonly originNlc: string;
    readonly destinationNlc: string;
    readonly startDateIso: string;
    readonly keyId: string;
    readonly signatureHex: string;
  };
  readonly rsps3030: {
    readonly aztecSvg: string;
    readonly aztecSize: number;
    readonly pdfByteLength: number;
    readonly pkpassByteLength: number;
    readonly pkpassEntryNames: ReadonlyArray<string>;
    readonly pkpassPassJson: Rsps3030PassJson;
  };
}

export interface IssuedTicketResponse {
  readonly ok: true;
  readonly mode: "test-unaccredited";
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly crsRoute: string;
  readonly farePence: Pence;
  readonly fareDisplay: string;
  readonly bookingFeePence: Pence;
  readonly bookingFeeDisplay: string;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly reconcileKey: string;
  readonly tocAllocations: ReadonlyArray<{ readonly tocCode: string; readonly pence: number }>;
  readonly rars2HoldId: string | null;
  readonly todCtr: string | null;
  readonly gatewayAttestation: string;
  readonly mandate: VerifiedMandate;
  readonly eticket: FulfilledEticketResponse;
  /** Separate `RET:` eTicket coupon sharing the same UTN with origin and destination swapped on open returns. */
  readonly returnEticket?: FulfilledEticketResponse;
  readonly delayRepay: BookingDelayRepayStatus;
  readonly tisService: string;
}

export interface BookTicketOptions {
  /** Told of the order just before it is sent, so that a caller with no clear answer can ask about it and collect its ticket. */
  readonly onOrder?: (order: CollectOrderRequest) => void;
  /** Runs after Mandate verification and before `tis.issue`, so a caller can bind the order key durably. */
  readonly recordOrder?: (reconcileKey: string) => Effect.Effect<unknown, HeraError>;
  readonly httpRequest?: Request;
  readonly rawBody?: Uint8Array;
  readonly replayStore?: ReplayStore;
  readonly expectedRpId?: string;
  readonly expectedOrigin?: string;
  readonly expectedRequestOrigin?: string;
  readonly now?: number;
}

export const tisUnavailable = (): HeraError =>
  new HeraError({
    code: "tis_unavailable",
    httpStatus: 503,
    publicMessage: "Ticket Issuing System binding is not configured",
  });

export function deriveSequence9(seed: string): Effect.Effect<string, HeraError> {
  return Effect.tryPromise({
    try: async () => {
      const bytes = new TextEncoder().encode(seed);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      let sequence9 = "";
      for (let i = 0; i < 9; i++) {
        const byte = digest[i] ?? 0;
        sequence9 += ALPHANUM[byte % ALPHANUM.length]!;
      }
      return sequence9;
    },
    catch: () => HeraError.serviceUnavailable("Failed to derive deterministic RSPS3001 UTN sequence"),
  });
}

const LONDON = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" });

/** The day and time on a British clock. A ticket's day is one of these, and a UTC date is not for half the year. */
export const londonAt = (epochMs: number): { readonly date: string; readonly time: string } => {
  const [date = "", time = ""] = LONDON.format(epochMs).split(" ");
  return { date, time };
};

const BAND_RULES: readonly TicketBand[] = ["advance", "offPeak", "anytime"];

export const FareCodes = HeraError.codes("open_gbr", {
  no_such_fare: { status: 404, publicMessage: "No train at that time sells that fare" },
});

/** What everyone travelling pays for a train's split. Priced for one adult alone when the train has no party price. */
const partySplitPence = (
  { splitTicket, groupPricing }: PricedTrain,
  sale: { readonly people: number; readonly adults?: number; readonly children?: number },
): number | null => {
  if (sale.adults === 0 && (sale.children ?? 0) > 0) {
    return groupPricing?.childUnitPence === undefined ? null : groupPricing.childUnitPence * sale.children!;
  }
  return groupPricing?.totalPence ?? (sale.people === 1 ? splitTicket.splitPence : null);
};

/**
 * The fare a sale is for, with whose refund and change rules it follows, or `undefined` when this train sells no such
 * fare to that many people at that price.
 *
 * The caller may name the ticket code and the price, so neither is taken alone: an Advance price under an Anytime code
 * is no fare. A split is standard singles, sold under the code of one of its parts. Where several fares fit, the
 * strictest wins.
 */
export function soldFare(
  train: PricedTrain,
  sale: {
    /** What everyone travelling pays together. */
    readonly farePence: number;
    readonly people: number;
    readonly adults?: number;
    readonly children?: number;
    readonly kind: TicketOption["kind"];
    readonly ticketCode?: string;
    readonly travelClass?: TicketOption["travelClass"];
  },
):
  | {
      readonly band: TicketBand;
      readonly ticketCode: string;
      readonly travelClass: "standard" | "first";
      readonly description: string;
      readonly routeDescription: string;
      readonly restrictionCode?: string;
      readonly isSplit: boolean;
    }
  | undefined {
  const { ticketOptions = [], splitTicket } = train;
  const childOnly = sale.adults === 0 && (sale.children ?? 0) > 0;
  const options = ticketOptions.filter((option) => {
    const expectedPence = childOnly ? option.childUnitPence * sale.children! : option.partyTotalPence;
    return (
      option.validForDeparture &&
      expectedPence === sale.farePence &&
      option.kind === sale.kind &&
      (sale.ticketCode === undefined || option.ticketCode === sale.ticketCode) &&
      (sale.travelClass === undefined || option.travelClass === sale.travelClass)
    );
  });
  const isSplit =
    sale.kind === "single" &&
    sale.travelClass !== "first" &&
    partySplitPence(train, sale) === sale.farePence &&
    splitTicket.legs.some(({ ticket }) => sale.ticketCode === undefined || ticket.code === sale.ticketCode);
  const parts = isSplit ? splitTicket.legs : [];
  const standardOptions = options.filter((option) => option.travelClass === "standard");
  const preferStandard = sale.travelClass === undefined && (isSplit || standardOptions.length > 0);
  const classOptions = preferStandard ? standardOptions : options;
  const bands = new Set([...classOptions.map(({ band }) => band), ...parts.map(({ ticket }) => ticketBand(ticket))]);
  const band = BAND_RULES.find((rule) => bands.has(rule));
  const matchedOption = classOptions.find((option) => option.band === band) ?? classOptions[0];
  const matchedPart = parts[0];
  const ticketCode =
    sale.ticketCode ??
    (isSplit && parts.length > 1
      ? (matchedPart?.ticket.code ?? matchedOption?.ticketCode)
      : (matchedOption?.ticketCode ?? matchedPart?.ticket.code));
  if (band === undefined || ticketCode === undefined) return undefined;
  const travelClass = sale.travelClass ?? (preferStandard ? "standard" : (matchedOption?.travelClass ?? "standard"));
  const rawDescription = matchedOption?.description ?? matchedPart?.ticket.description ?? ticketCode;
  const description =
    isSplit && parts.length > 1
      ? `${formatRsps3030TicketName(matchedPart?.ticket.description ?? ticketCode, travelClass)} (Condition 14 Split)`
      : rawDescription;
  const routeDescription =
    isSplit && parts.length > 1
      ? (matchedPart?.route?.description ?? "Any Permitted")
      : (matchedOption?.routeDescription ?? matchedPart?.route?.description ?? "Any Permitted");
  const restrictionCode = matchedOption?.restrictionCode ?? undefined;
  return {
    band,
    ticketCode,
    travelClass,
    description,
    routeDescription,
    ...(restrictionCode === undefined ? {} : { restrictionCode }),
    isSplit,
  };
}

/** Has the ticketing Worker check the signature. With no binding to it, the barcode is refused. */
export const openBarcodeWithTis =
  ({ tis }: Pick<GatewayClients, "tis">): RailReadPorts["openBarcode"] =>
  (barcode233) =>
    tis === undefined ? Effect.fail(tisUnavailable()) : tis.verifyEticket(barcode233);

export const verifyEticketWithTis = (
  { clients }: { readonly clients: Pick<GatewayClients, "tis"> },
  input: { readonly barcode233: string },
) => openEticket({ openBarcode: openBarcodeWithTis(clients) }, input);

const assessCorridorDelayRepay = Hera.fn("Gateway.assessCorridorDelayRepay")(function* (
  darwin: GatewayClients["darwin"],
  input: {
    readonly from: CrsCode;
    readonly to: CrsCode;
    readonly farePence: Pence;
    readonly couponType: CouponType;
    readonly scheme: DelayRepayScheme;
  },
) {
  const zero = yield* mintPence(0).pipe(Effect.orDie);
  if (darwin === undefined) {
    return {
      status: "unavailable",
      scheme: input.scheme,
      matchingServices: 0,
      eligibleServices: 0,
      maxRefundPence: zero,
      maxRefundDisplay: formatGbp(zero),
    } satisfies BookingDelayRepayStatus;
  }

  const boardResult = yield* HeraSchema.decode(BoardQuery, {
    crs: input.from,
    to: input.to,
    rows: 10,
  }).pipe(
    Effect.flatMap((query) => darwin.board(query)),
    Effect.map((board) => ({ ok: true as const, board })),
    Effect.catch(() => Effect.succeed({ ok: false as const })),
  );

  if (!boardResult.ok) {
    return {
      status: "unavailable",
      scheme: input.scheme,
      matchingServices: 0,
      eligibleServices: 0,
      maxRefundPence: zero,
      maxRefundDisplay: formatGbp(zero),
    } satisfies BookingDelayRepayStatus;
  }

  const isReturnTicket = input.couponType === "return";
  const singleLegPence = isReturnTicket
    ? yield* mintPence(Math.floor((input.farePence + 1) / 2)).pipe(Effect.orDie)
    : input.farePence;
  const ticket = {
    singleLegPence,
    isReturnTicket,
    scheme: input.scheme,
  } as const;

  let eligibleServices = 0;
  let maxRefundPence = zero;
  let sampleServiceId: string | undefined;
  let sampleAssessment: DelayRepayResult | null | undefined;

  for (const svc of boardResult.board.services) {
    const assessment = svc.delay === null ? null : assessDelayRepay(svc.delay, ticket);
    if (sampleServiceId === undefined) {
      sampleServiceId = svc.serviceId;
      sampleAssessment = assessment;
    }
    if (assessment?.eligible) {
      eligibleServices += 1;
      if (assessment.refundPence > maxRefundPence) {
        maxRefundPence = assessment.refundPence;
        sampleServiceId = svc.serviceId;
        sampleAssessment = assessment;
      }
    }
  }

  return {
    status: "live_assessed",
    scheme: input.scheme,
    boardSource: boardResult.board.source,
    matchingServices: boardResult.board.services.length,
    eligibleServices,
    maxRefundPence,
    maxRefundDisplay: formatGbp(maxRefundPence),
    ...(sampleServiceId === undefined ? {} : { sampleServiceId }),
    ...(sampleAssessment === undefined ? {} : { sampleAssessment }),
  } satisfies BookingDelayRepayStatus;
});

/** One ticket at a settled price, with the legs that add up to it. */
export interface QuotedTicket {
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly travelDate: string;
  readonly farePence: Pence;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly couponType: CouponType;
  readonly scheme: DelayRepayScheme;
  readonly departureTime?: string;
  readonly names?: { readonly originName: string; readonly destinationName: string };
  readonly travelClass?: "standard" | "first";
  readonly ticketCode?: string;
  readonly ticketName?: string;
  readonly routeDescription?: string;
  readonly restrictionCode?: string;
  readonly itineraryLegs?: ReadonlyArray<Rsps3030ItineraryLeg>;
  readonly ticketBand?: TicketBand;
  readonly passengerIndex?: number;
  readonly party: TicketParty;
}

/**
 * Verifies a passkey-signed `@sibylline-labs/mandate` proof, mints `srn:obj:tis/mandate#verified` and
 * invokes `TisEntrypoint.issue()` over Cloudflare `WorkerEntrypoint` RPC (`rpcBoundary`), writing into
 * the `TisLedger` SQLite DO. The ticket exists from then on, and the reply holds its `RSPS3001` Type 06
 * barcode. The ledger keeps one sale per proof, so the same call again returns the same ticket.
 *
 * Fail-closed guarantee: any cryptographic, expiry, attenuation, route, or spend-cap failure
 * returns HTTP 403 (`MandateVerificationError`) BEFORE the `tis` client is ever built.
 */
export const sellQuoted = Hera.fn("Gateway.sellQuoted")(function* (
  door: BookingDoor,
  quote: QuotedTicket,
  presented: PresentedMandate,
  options: BookTicketOptions = {},
) {
  const { from, to, travelDate, farePence, legs, couponType, scheme, departureTime, travelClass, ticketCode, passengerIndex, party } = quote;
  const band = quote.ticketBand;
  const crsRoute = formatCrsRoute(from, to);
  // Fail-closed cryptographic gate: executes BEFORE any access to the `tis` client.
  // Clock (`now`) and RP/origin pins come strictly from server-side options, never the request body.
  const verified = yield* verifyMandate({
    proof: presented,
    crsRoute,
    farePence,
    ...(options.httpRequest === undefined ? {} : { httpRequest: options.httpRequest }),
    ...(options.rawBody === undefined ? {} : { rawBody: options.rawBody }),
    ...(options.replayStore === undefined ? {} : { replayStore: options.replayStore }),
    ...(options.expectedRpId === undefined ? {} : { expectedRpId: options.expectedRpId }),
    ...(options.expectedOrigin === undefined ? {} : { expectedOrigin: options.expectedOrigin }),
    ...(options.expectedRequestOrigin === undefined
      ? {}
      : { expectedRequestOrigin: options.expectedRequestOrigin }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const attestation = yield* signGatewayAttestation(door.env.SESSION_SIGNING_KEY, verified);

  const { tis } = door.clients;
  if (tis === undefined) return yield* tisUnavailable();

  const seed = `${verified.chainDigest}:${crsRoute}:${farePence}:${couponType}:${travelDate}${passengerIndex === undefined ? "" : `:${passengerIndex}`}`;
  const sequence9 = yield* deriveSequence9(seed);
  const reconcileKey = saleReconcileKey({
    chainDigest: verified.chainDigest,
    crsRoute,
    farePence,
    couponType,
    ...(passengerIndex === undefined ? {} : { passengerIndex }),
  });

  const tisLegs: readonly SplitTicketLegInput[] = legs.map((leg) => ({
    originCrs: leg.from,
    destinationCrs: leg.to,
    farePence: leg.farePence,
    ticketType: leg.ticketType,
    tocShares: [{ tocCode: normalizeTocCode(leg.tocCode), weight: 1 }],
  }));

  const primaryToc = tisLegs[0]?.tocShares[0]?.tocCode ?? "GW";
  const seatReservation = {
    holdId: `rars2:${sequence9}`,
    trainKey: `${primaryToc}:${travelDate}:${departureTime ?? "00:00"}:${crsRoute}`,
    seats: party.adults + party.children,
  };

  const signatures = yield* presentedSignatures(presented, options.httpRequest);
  const pickupSecret = yield* Effect.promise(() => orderPickupSecret(signatures, reconcileKey));
  const pickupHash = yield* Effect.promise(() => orderPickupHash(pickupSecret));
  const issueRequest = yield* attestTicketRequest(door.env.TIS_ATTESTATION_KEY, "issue", OPEN_GBR_DEFAULT_ORG_ID, {
    quote: {
      reconcileKey,
      pickupHash,
      sequence9,
      couponType,
      validDate: travelDate,
      fulfilmentMethod: "eticket",
      retailerId: "open-gbr-gateway",
      isReturnTicket: couponType === "return",
      delayRepayScheme: scheme,
      ...(travelClass === undefined ? {} : { travelClass }),
      ...(ticketCode === undefined ? {} : { ticketCode }),
      ...(band === undefined ? {} : { ticketBand: band }),
      ...(departureTime === undefined ? {} : { departureTime }),
      party,
      legs: tisLegs,
      seatReservation,
    },
    mandate: {
      mandateId: verified.mandateId,
      maxPence: verified.maxPence,
      allowedOriginCrs: from,
      allowedDestinationCrs: to,
    },
  });
  if (options.recordOrder !== undefined) yield* options.recordOrder(reconcileKey);
  options.onOrder?.({ reconcileKey, pickupSecret });
  const issued = yield* tis.issue(OPEN_GBR_DEFAULT_ORG_ID, issueRequest);

  return { verified, attestation, crsRoute, issued, tis };
});

/** Maps one fulfilled RSPS3030 bundle and signed barcode into the gateway API response shape. */
function toFulfilledEticketResponse(input: {
  readonly fulfilled: Awaited<ReturnType<NonNullable<GatewayClients["tis"]>["fulfilEticket"]>> extends Effect.Effect<infer B, any, any> ? B : never;
  readonly barcode: { readonly issuingSystemId: string; readonly keyId: string; readonly signatureHex: string };
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly couponType: CouponType;
  readonly totalPence: Pence;
}): FulfilledEticketResponse {
  const { fulfilled, barcode, from, to, couponType, totalPence } = input;
  return {
    barcodeType: "06",
    utn: fulfilled.utn,
    ubi: fulfilled.ubi,
    issuingSystemId: barcode.issuingSystemId,
    couponType,
    unaccreditedTestWatermark: TEST_UNACCREDITED_WATERMARK_SHORT,
    watermarkBanner: fulfilled.watermark,
    crsRoute: formatCrsRoute(from, to),
    from,
    to,
    totalPence,
    totalDisplay: formatGbp(totalPence),
    barcode233: fulfilled.barcode233,
    payload: fulfilled.barcode233,
    validForRailTravel: false,
    barrierAccepted: false,
    rsps3001: {
      specVersion: RSPS3001_SPEC_VERSION,
      barcodeLength: fulfilled.barcode233.length,
      originNlc: fulfilled.decoded.payload.originNlc,
      destinationNlc: fulfilled.decoded.payload.destinationNlc,
      startDateIso: fulfilled.decoded.startDateIso,
      keyId: barcode.keyId,
      signatureHex: barcode.signatureHex,
    },
    rsps3030: {
      aztecSvg: fulfilled.aztecSvg.svg,
      aztecSize: fulfilled.aztecSvg.symbol.size,
      pdfByteLength: fulfilled.pdf.byteLength,
      pkpassByteLength: fulfilled.pkpass.byteLength,
      pkpassEntryNames: fulfilled.pkpass.entryNames,
      pkpassPassJson: fulfilled.pkpass.passJson,
    },
  };
}

/** Sells a ticket and draws it: `RSPS3030` fulfilment metadata alongside live Delay Repay status. */
const issueQuoted = Hera.fn("Gateway.issueQuoted")(function* (
  door: BookingDoor,
  quote: QuotedTicket,
  presented: PresentedMandate,
  options: BookTicketOptions,
) {
  const {
    from,
    to,
    legs,
    couponType,
    scheme,
    departureTime,
    names,
    travelClass,
    ticketCode,
    ticketName,
    routeDescription,
    restrictionCode,
    itineraryLegs,
    party,
  } = quote;
  const { verified, attestation, crsRoute, issued, tis } = yield* sellQuoted(door, quote, presented, options);

  const primaryTicketType = ticketCode ?? legs[0]?.ticketType ?? "SVR";
  const resolvedTicketName =
    ticketName ?? (legs.length > 1 ? `${primaryTicketType} (Condition 14 Split)` : primaryTicketType);
  const normalizedCard = party.railcard === null ? null : normalizeRailcardCode(party.railcard);
  const railcardLabel = normalizedCard === null ? undefined : RAILCARD_RULES[normalizedCard].name;
  const outwardCouponType: CouponType = issued.returnBarcode !== undefined ? "outward" : couponType;
  const sharedFulfil = {
    ticketTypeCode: primaryTicketType,
    ticketTypeName: resolvedTicketName,
    ...(routeDescription === undefined ? {} : { routeDescription }),
    ...(travelClass === undefined ? {} : { travelClass }),
    ...(restrictionCode === undefined ? {} : { restrictionCode }),
    ...(railcardLabel === undefined ? {} : { railcardLabel }),
  };

  const fulfilled = yield* tis.fulfilEticket({
    barcode233: issued.barcode.payload,
    originCrs: from,
    destinationCrs: to,
    couponType: outwardCouponType,
    ...names,
    ...sharedFulfil,
    ...(departureTime === undefined ? {} : { departureTime }),
    ...(itineraryLegs !== undefined && itineraryLegs.length > 0 ? { itineraryLegs } : {}),
  });

  const returnFulfilled =
    issued.returnBarcode === undefined
      ? undefined
      : yield* tis.fulfilEticket({
          barcode233: issued.returnBarcode.payload,
          originCrs: to,
          destinationCrs: from,
          ...(names === undefined ? {} : { originName: names.destinationName, destinationName: names.originName }),
          couponType: "return",
          ...sharedFulfil,
        });

  const delayRepay = yield* assessCorridorDelayRepay(door.clients.darwin, {
    from,
    to,
    farePence: issued.totalPence,
    couponType,
    scheme,
  });

  const bookingFeePence = yield* mintPence(0);

  return {
    ok: true,
    mode: "test-unaccredited",
    from,
    to,
    crsRoute,
    farePence: issued.totalPence,
    fareDisplay: formatGbp(issued.totalPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    legs,
    reconcileKey: issued.reconcileKey,
    tocAllocations: issued.tocAllocations,
    rars2HoldId: issued.rars2HoldId,
    todCtr: issued.todCtr,
    gatewayAttestation: attestation,
    mandate: verified,
    eticket: toFulfilledEticketResponse({
      fulfilled,
      barcode: issued.barcode,
      from,
      to,
      couponType: outwardCouponType,
      totalPence: issued.totalPence,
    }),
    ...(returnFulfilled === undefined || issued.returnBarcode === undefined
      ? {}
      : {
          returnEticket: toFulfilledEticketResponse({
            fulfilled: returnFulfilled,
            barcode: issued.returnBarcode,
            from: to,
            to: from,
            couponType: "return",
            totalPence: issued.totalPence,
          }),
        }),
    delayRepay,
    tisService: "open-gbr-tis",
  } satisfies IssuedTicketResponse;
});

/** Ride legs (trains and rail-replacement buses) from a planned train, in RSPS3030 itinerary format. */
function toItineraryLegs(train: PricedTrain): readonly Rsps3030ItineraryLeg[] {
  const out: Rsps3030ItineraryLeg[] = [];
  for (const leg of train.legs) {
    if (leg.toc === null) continue;
    out.push({
      departureTime: leg.departure?.time ?? train.departure.time,
      arrivalTime: leg.arrival?.time ?? train.arrival.time,
      tocName: leg.mode === "BUS" ? `${operatorName(leg.toc)}${RAIL_REPLACEMENT}` : operatorName(leg.toc),
      fromName: leg.from.name,
      toName: leg.to.name,
      fromCrs: leg.from.crs,
      toCrs: leg.to.crs,
    });
  }
  return out;
}

/**
 * The train and the fare a caller asks to buy, always at a price the journey service gives. With `departAfter`, the
 * first train from that time; without it, the cheapest split when no price is named, or the first train found that
 * sells the named price. Fails with `no_such_fare` when none sells it.
 */
const findFare = Hera.fn("Gateway.findFare")(function* (clients: BookingDoor["clients"], asked: IssueTicketRequest) {
  const { from, to, date = DEFAULT_TRAVEL_DATE, departAfter, railcard, adults = 1, children = 0, couponType } = asked;
  if (adults + children < 1) {
    return yield* HeraError.badRequest("At least one passenger is required");
  }
  // No train sells a season ticket, and a single's price does not buy one.
  if (couponType === "season") return yield* FareCodes.make("no_such_fare");
  const people = adults + children;
  const childOnly = adults === 0 && children > 0;
  const query = {
    from,
    to,
    date,
    adults: Math.max(1, adults),
    children,
    ...(departAfter === undefined ? {} : { departAfter, limit: 1 }),
    ...(railcard === undefined ? {} : { railcard }),
  };
  const { names, trains, price } =
    asked.farePence === undefined
      ? yield* Effect.map(lookUpCorridor(clients, query), ({ train, split }) => ({
          names: { originName: split.fromName, destinationName: split.toName },
          trains: [train],
          price: childOnly
            ? partySplitPence(train, { people, adults, children })
            : people === 1
              ? split.totalPence
              : partySplitPence(train, { people, adults, children }),
        }))
      : // A fare quoted for a departure time belongs to that train, not to a cheaper one after it.
        yield* Effect.map(searchTrains(clients, query), (found) => ({
          names: { originName: found.from.name, destinationName: found.to.name },
          trains: found.journeys,
          price: asked.farePence ?? null,
        }));
  if (price === null) return yield* FareCodes.make("no_such_fare");
  const sale = {
    farePence: price,
    people,
    adults,
    children,
    kind: couponType === "return" ? "return" : "single",
    ...(asked.ticketCode === undefined ? {} : { ticketCode: asked.ticketCode }),
    ...(asked.travelClass === undefined ? {} : { travelClass: asked.travelClass }),
  } as const;
  for (const train of trains) {
    const fare = soldFare(train, sale);
    if (fare === undefined) continue;
    const farePence = yield* mintPence(price);
    // The parts of a split are priced for one adult, so a party's or child's is sold as one ticket at its matched price.
    const legs: readonly SplitLegSummary[] =
      fare.isSplit && adults === 1 && children === 0
        ? yield* splitLegsOf(train)
        : [{ from, to, farePence, fareDisplay: formatGbp(farePence), ticketType: fare.ticketCode, tocCode: operatorOf(train) }];
    return {
      names,
      train,
      farePence,
      legs,
      band: fare.band,
      ticketCode: fare.ticketCode,
      travelClass: fare.travelClass,
      ticketName: fare.description,
      routeDescription: fare.routeDescription,
      ...(fare.restrictionCode === undefined ? {} : { restrictionCode: fare.restrictionCode }),
      itineraryLegs: toItineraryLegs(train),
    };
  }
  return yield* FareCodes.make("no_such_fare");
});

/** Prices one ticket and issues it. A fare that no train sells is refused before the Mandate is looked at, let alone spent. */
export const bookTicketWithMandate = Hera.fn("Gateway.bookTicketWithMandate")(function* (
  door: BookingDoor,
  rawInput: IssueTicketRequest,
  options: BookTicketOptions = {},
) {
  const {
    names,
    train,
    farePence,
    legs,
    band,
    ticketCode,
    travelClass,
    ticketName,
    routeDescription,
    restrictionCode,
    itineraryLegs,
  } = yield* findFare(door.clients, rawInput);
  return yield* issueQuoted(
    door,
    {
      from: rawInput.from,
      to: rawInput.to,
      travelDate: rawInput.date ?? DEFAULT_TRAVEL_DATE,
      farePence,
      legs,
      couponType: rawInput.couponType ?? "single",
      scheme: rawInput.scheme ?? "dr15",
      departureTime: train.departure.time,
      names,
      travelClass: rawInput.travelClass ?? travelClass,
      ticketCode: rawInput.ticketCode ?? ticketCode,
      ticketName,
      routeDescription,
      ...(restrictionCode === undefined ? {} : { restrictionCode }),
      itineraryLegs,
      ticketBand: band,
      ...(rawInput.passengerIndex === undefined ? {} : { passengerIndex: rawInput.passengerIndex }),
      party: { adults: rawInput.adults ?? 1, children: rawInput.children ?? 0, railcard: rawInput.railcard ?? null },
    },
    rawInput.mandate,
    options,
  );
});

/**
 * Resolves the Darwin board origin and destination for a claim, refusing any boarding or alighting
 * station that is neither the sold station nor joined to it by a fixed cross-terminal transfer link.
 */
export function boardRouteOf(
  claim: Pick<DelayRepayClaim, "from" | "to" | "boardAt" | "alightAt">,
): Effect.Effect<{ readonly from: CrsCode; readonly to: CrsCode }, HeraError> {
  const from = claim.boardAt ?? claim.from;
  const to = claim.alightAt ?? claim.to;
  if (
    from === to ||
    (from !== claim.from && !areLinkedTerminals(claim.from, from)) ||
    (to !== claim.to && !areLinkedTerminals(claim.to, to))
  ) {
    return ClaimCodes.make("station_not_linked");
  }
  return Effect.succeed({ from, to });
}

/** The train a passenger names, as today's board shows it, if their ticket could be for it. */
export const trainOnBoard = Hera.fn("Gateway.trainOnBoard")(function* (
  darwin: NonNullable<GatewayClients["darwin"]>,
  claim: Omit<DelayRepayClaim, "barcode233" | "mandate">,
  ticket: Pick<InspectedEticket, "startDateIso">,
) {
  const route = yield* boardRouteOf(claim);
  const board = yield* darwin.board({ crs: route.from, to: route.to, rows: CLAIM_BOARD_ROWS });
  // Real boards (live or published timetable) show today only. Fixture boards are invented, so any test ticket can try one.
  const generatedMs = Date.parse(board.generatedAt);
  if (Number.isNaN(generatedMs)) return yield* HeraError.serviceUnavailable("The departure board does not say when it is from");
  const today = londonAt(generatedMs).date;
  const travelsToday =
    claim.leg === "outward" ? ticket.startDateIso === today : ticket.startDateIso <= today;
  if (board.source !== "fixture" && !travelsToday) {
    return yield* new WrongTravelDayError({ validFrom: ticket.startDateIso });
  }
  const service = board.services.find(({ serviceId }) => serviceId === claim.serviceId);
  if (service === undefined) {
    return yield* HeraError.notFound("That train is not on the departure board for this route");
  }
  return { board, service };
});

/** The train a claim is for, and how late Darwin says it is. */
export const lateService = Hera.fn("Gateway.lateService")(function* (...asked: Parameters<typeof trainOnBoard>) {
  const [, claim] = asked;
  const { board, service } = yield* trainOnBoard(...asked);
  const { delay } = service;
  if (delay === null) return yield* new DelayUnknownError({ serviceId: claim.serviceId });
  return { board, service, delay };
});

/**
 * Settles one passenger's Delay Repay claim through `TisEntrypoint.delayRepay()`.
 *
 * The signed barcode proves which ticket it is, the Mandate proves who is claiming, and Darwin says
 * how late the train is. When trains were diverted to a linked terminal, `boardAt` and `alightAt`
 * name the board stations while the ledger continues checking the sold `from` and `to` route.
 */
export const claimDelayRepay = Hera.fn("Gateway.claimDelayRepay")(function* (
  door: BookingDoor,
  claim: DelayRepayClaim,
  options: BookTicketOptions = {},
) {
  const { darwin, tis } = door.clients;
  if (tis === undefined || darwin === undefined) {
    return yield* HeraError.serviceUnavailable("Delay Repay claims are not configured");
  }
  // Refuse an unlinked boarding/alighting station before touching Darwin or the ticketing ledger.
  yield* boardRouteOf(claim);
  const ticket = yield* verifyEticketWithTis(door, { barcode233: claim.barcode233 });
  if (ticket.totalPence === undefined) {
    return yield* HeraError.badRequest("That ticket carries no fare to refund");
  }

  const verified = yield* verifyMandate({
    ...options,
    proof: claim.mandate,
    onTicket: { action: "delay_repay", utn: ticket.utn },
    crsRoute: formatCrsRoute(claim.from, claim.to),
    farePence: ticket.totalPence,
  });

  const { board, service, delay } = yield* lateService(darwin, claim, ticket);

  const legIndex = claim.leg === "return" ? 1 : 0;
  const claimRequest = yield* attestTicketRequest(door.env.TIS_ATTESTATION_KEY, "delayRepay", OPEN_GBR_DEFAULT_ORG_ID, {
    claimReconcileKey: `claim:${ticket.utn}:${legIndex}:${claim.serviceId}:${delay.minutes}`,
    utn: ticket.utn,
    legIndex,
    delayMinutes: delay.minutes,
    delayedToc: normalizeTocCode(service.operatorCode ?? undefined),
    mandate: {
      mandateId: verified.mandateId,
      maxPence: verified.maxPence,
      allowedOriginCrs: claim.from,
      allowedDestinationCrs: claim.to,
    },
  });
  const receipt = yield* tis.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, claimRequest);

  return {
    ok: true as const,
    mode: "test-unaccredited" as const,
    boardSource: board.source,
    service: {
      serviceId: service.serviceId,
      scheduledDeparture: service.scheduledDeparture,
      delayMinutes: delay.minutes,
    },
    ...receipt,
    refundDisplay: formatGbp(receipt.deltaPence),
    cumulativePaidDisplay: formatGbp(receipt.cumulativePaidPence),
  };
});

function readBoundedBody(request: Request, maxBytes: number): Effect.Effect<Uint8Array, HeraError> {
  return Effect.gen(function* () {
    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return yield* HeraError.payloadTooLarge();
      }
    }
    const bytes = yield* Effect.tryPromise({
      try: async () => new Uint8Array(await request.arrayBuffer()),
      catch: () => HeraError.badRequest("Unable to read request body"),
    });
    if (bytes.byteLength > maxBytes) {
      return yield* HeraError.payloadTooLarge();
    }
    return bytes;
  });
}

export const readJsonBody = Hera.fn("Gateway.readJsonBody")(function* (request: Request) {
  const rawBody = yield* readBoundedBody(request, MAX_ISSUE_BODY_BYTES);
  const parsed = yield* Effect.try({
    try: (): unknown => JSON.parse(new TextDecoder().decode(rawBody)),
    catch: () =>
      new HeraError({
        code: "invalid_json",
        httpStatus: 400,
        publicMessage: "Malformed JSON request body",
      }),
  });
  return { rawBody, parsed };
});

/** Served by `aftercare.ts`. */
export const AFTERCARE_PATHS = [
  "/v1/tickets/refund/quote",
  "/v1/tickets/refund",
  "/v1/tickets/change/quote",
  "/v1/tickets/change",
] as const;

export const TICKET_PATHS = ["/v1/tickets/issue", "/v1/tickets/delay-repay", ...AFTERCARE_PATHS] as const;

const TICKET_PATH_SET: ReadonlySet<string> = new Set(TICKET_PATHS);

export function isTicketPath(pathname: string): boolean {
  return TICKET_PATH_SET.has(pathname);
}

/** Public checkout and claim routes, each gated by a `@sibylline-labs/mandate` proof. */
export function makeBookingRoutes(
  door: BookingDoor,
  options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {},
) {
  const issueTicket = Hera.publicRoute({
    name: "Gateway.issueTicket",
    method: "POST",
    path: "/v1/tickets/issue",
    service: "open-gbr-gateway",
    handler: ({ request }) =>
      Effect.gen(function* () {
        const { rawBody, parsed } = yield* readJsonBody(request);
        const decoded = yield* HeraSchema.decode(IssueTicketRequest, parsed);
        return yield* bookTicketWithMandate(door, decoded, { ...options, httpRequest: request, rawBody });
      }),
  });

  const claimRepay = Hera.publicRoute({
    name: "Gateway.claimDelayRepay",
    method: "POST",
    path: "/v1/tickets/delay-repay",
    service: "open-gbr-gateway",
    handler: ({ request }) =>
      Effect.gen(function* () {
        const { rawBody, parsed } = yield* readJsonBody(request);
        const decoded = yield* HeraSchema.decode(DelayRepayClaim, parsed);
        return yield* claimDelayRepay(door, decoded, { ...options, httpRequest: request, rawBody });
      }),
  });

  const router = Hera.router([issueTicket, claimRepay]);
  return serveAtEdge(router);
}

export { RSPS3001_BARCODE_LENGTH };
