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
  type CouponType,
  CrsCode,
  type DelayRepayResult,
  type DelayRepayScheme,
  formatGbp,
  isStationGroupId,
  mintPence,
  type Pence,
  RailcardQuerySchema,
  RSPS3001_BARCODE_LENGTH,
  RSPS3001_SPEC_VERSION,
  type Rsps3030PassJson,
  type StationGroupId,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
  ticketBand,
  type TicketBand,
  type TicketOption,
} from "@open-gbr/rail-core";
import {
  OPEN_GBR_DEFAULT_ORG_ID,
  type SplitTicketLegInput,
  type TicketParty,
} from "../../tis/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import { journeyUnavailable } from "./journey.ts";
import {
  formatCrsRoute,
  type PresentedMandate,
  signGatewayAttestation,
  type VerifiedMandate,
  verifyMandate,
} from "./mandate.ts";

const MAX_ISSUE_BODY_BYTES = 65_536;
/** The most trains a board returns, so a claim finds its service on a busy one. */
const CLAIM_BOARD_ROWS = 20;
const ALPHANUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const TOC_CODE_RE = /^[A-Z0-9]{2}$/;

/** Default weekday travel date inside the built-in RSPS5046 seed timetable window when omitted. */
export const DEFAULT_TRAVEL_DATE = "2027-01-12" as const;

export const TravelDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
export const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/u));

/** Maps 3-character RSPS5045 fare-setter codes to 2-character ATOC TOC codes for LENNON journals. */
const FARE_SETTER_TO_ATOC_TOC: Readonly<Record<string, string>> = {
  GWR: "GW",
  IEC: "GR",
  XCC: "XC",
  IWC: "VT",
  LBR: "LN",
};

/** What booking needs of the gateway's `api` door. */
export interface BookingDoor {
  readonly env: { readonly SESSION_SIGNING_KEY: string };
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
  /** Everyone `farePence` is for. One adult without them. */
  adults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }))),
  children: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))),
  mandate: Schema.optionalKey(Schema.Unknown),
});
export type IssueTicketRequest = typeof IssueTicketRequest.Type;

/** The delay is never part of the request: the gateway reads it from Darwin. */
export const DelayRepayClaim = Schema.Struct({
  barcode233: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{233}$/u)),
  /** The leg travelled, in the direction travelled. */
  from: CrsCode,
  to: CrsCode,
  leg: Schema.Literals(["outward", "return"]),
  serviceId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_+/=-]{1,64}$/u)),
  mandate: Schema.optionalKey(Schema.Unknown),
});
export type DelayRepayClaim = typeof DelayRepayClaim.Type;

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

export interface SplitLegSummary {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly fareDisplay: string;
  readonly ticketType: string;
  readonly tocCode: string;
}

interface StationPlace {
  readonly crs: string;
  readonly name: string;
}

export interface SplitSearchResult {
  readonly source: "open-gbr-journey";
  readonly from: CrsCode;
  readonly fromName: string;
  readonly to: CrsCode;
  readonly toName: string;
  readonly date: string;
  readonly crsRoute: string;
  readonly departureTime: string | null;
  readonly arrivalTime: string | null;
  readonly operatorCode: string;
  /** Where the first train leaves from and the last one arrives. Not `from` or `to` when trains use another terminal. */
  readonly boardAt: StationPlace;
  readonly alightAt: StationPlace;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly isSplit: boolean;
  readonly splitStations: ReadonlyArray<string>;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  readonly throughPence: Pence | null;
  readonly throughDisplay: string | null;
  readonly savingsPence: Pence;
  readonly savingsDisplay: string;
  readonly bookingFeePence: Pence;
  readonly bookingFeeDisplay: string;
  readonly routeing: {
    readonly permitted: boolean;
    readonly reason: string;
    readonly matchedMaps: ReadonlyArray<string>;
  } | null;
  readonly journeysCount: number;
  /** As in the reply to `GET /v1/journeys/search`. */
  readonly advisories?: ReadonlyArray<Record<string, unknown>>;
}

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

export interface InspectedEticket {
  readonly validFormat: true;
  readonly barcodeType: "06";
  readonly utn: string;
  readonly ubi: string;
  readonly issuingSystemId: string;
  readonly sequence9: string;
  readonly isUnaccreditedTestKey: boolean;
  readonly unaccreditedTestWatermark: typeof TEST_UNACCREDITED_WATERMARK_SHORT | null;
  readonly watermarkBanner: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly validForRailTravel: false;
  readonly barrierAccepted: false;
  readonly originNlc: string;
  readonly destinationNlc: string;
  readonly startDateIso: string;
  readonly couponType: CouponType;
  readonly totalPence?: Pence;
  readonly totalDisplay?: string;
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
  readonly delayRepay: BookingDelayRepayStatus;
  readonly tisService: string;
}

export interface BookTicketOptions {
  readonly httpRequest?: Request;
  readonly rawBody?: Uint8Array;
  readonly replayStore?: ReplayStore;
  readonly expectedRpId?: string;
  readonly expectedOrigin?: string;
  readonly expectedRequestOrigin?: string;
  readonly now?: number;
}

interface JourneySearchWireLeg {
  readonly from: { readonly crs: string; readonly name: string };
  readonly to: { readonly crs: string; readonly name: string };
  readonly amountPence: number;
  readonly ticket: { readonly code: string; readonly description: string };
  readonly route?: { readonly code: string; readonly description: string };
  readonly toc: string;
}

/** One train, as the journey service prices it. */
export interface PricedTrain {
  readonly departure: { readonly time: string; readonly dayOffset: number };
  readonly arrival: { readonly time: string; readonly dayOffset: number };
  /** `toc` is null on the Tube or a walk, which can come first or last. */
  readonly legs: ReadonlyArray<{ readonly toc: string | null; readonly from: StationPlace; readonly to: StationPlace }>;
  readonly ticketOptions?: ReadonlyArray<TicketOption>;
  readonly groupPricing?: { readonly totalPence: number };
  readonly splitTicket: {
    readonly throughPence: number | null;
    readonly splitPence: number | null;
    readonly savingsPence: number;
    readonly bookingFeePence: number;
    readonly isSplit: boolean;
    readonly splitStations: ReadonlyArray<string>;
    readonly routeing: {
      readonly permitted: boolean;
      readonly reason: string;
      readonly matchedMaps: ReadonlyArray<string>;
    };
    readonly legs: ReadonlyArray<JourneySearchWireLeg>;
  };
}

interface JourneySearchWireResponse {
  readonly from: { readonly crs: string; readonly name: string };
  readonly to: { readonly crs: string; readonly name: string };
  readonly date: string;
  readonly journeys: ReadonlyArray<PricedTrain>;
  readonly advisories?: ReadonlyArray<Record<string, unknown>>;
}

export function normalizeTocCode(raw: string | null | undefined, fallback?: string): string {
  const upper = (raw ?? "").trim().toUpperCase();
  if (TOC_CODE_RE.test(upper)) return upper;
  const mapped = FARE_SETTER_TO_ATOC_TOC[upper];
  if (mapped !== undefined) return mapped;
  const fb = (fallback ?? "").trim().toUpperCase();
  if (TOC_CODE_RE.test(fb)) return fb;
  return "ZZ";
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

/**
 * Whose refund and change rules a sale follows, or `undefined` when this train sells no such fare at that price.
 *
 * The caller names the ticket code and may name the price, so neither is taken alone: an Advance price under an Anytime
 * code is no fare, and has no band. A split is standard singles, sold under the code of one of its parts. Where several
 * fares fit, the strictest wins.
 */
export function bandOf(
  { ticketOptions = [], splitTicket, groupPricing }: PricedTrain,
  sale: {
    readonly farePence: number;
    readonly kind: TicketOption["kind"];
    readonly ticketCode?: string;
    readonly travelClass?: TicketOption["travelClass"];
  },
): TicketBand | undefined {
  const bands = new Set<TicketBand>();
  for (const option of ticketOptions) {
    if (option.partyTotalPence !== sale.farePence || option.kind !== sale.kind) continue;
    if (sale.ticketCode !== undefined && option.ticketCode !== sale.ticketCode) continue;
    if (sale.travelClass !== undefined && option.travelClass !== sale.travelClass) continue;
    bands.add(option.band);
  }
  const asSplit =
    sale.kind === "single" &&
    sale.travelClass !== "first" &&
    (sale.ticketCode === undefined || splitTicket.legs.some(({ ticket }) => ticket.code === sale.ticketCode));
  if (asSplit && (splitTicket.splitPence === sale.farePence || groupPricing?.totalPence === sale.farePence)) {
    for (const leg of splitTicket.legs) bands.add(ticketBand(leg.ticket));
  }
  return BAND_RULES.find((band) => bands.has(band));
}

const realStation = (place: StationPlace | undefined) =>
  HeraSchema.decode(CrsCode, place?.crs).pipe(
    Effect.map((crs) => ({ crs, name: place?.name ?? crs })),
    Effect.mapError(() => HeraError.badGateway("Journey service named no station for that journey")),
  );

/**
 * Queries the real `open-gbr-journey` Worker (`JourneyEntrypoint.handle`) over `Hera.httpRpcClient`
 * for RSPS5045/5046/5047 timetables, Routeing Guide validation, and £0-fee Condition 19 split tickets.
 * Fails closed (`503`) if `JOURNEY` is unbound.
 */
export const lookUpCorridor = Hera.fn("Gateway.lookUpCorridor")(function* (
  door: Pick<BookingDoor, "clients">,
  input: {
    readonly from: CrsCode | StationGroupId;
    readonly to: CrsCode | StationGroupId;
    readonly date?: string;
    readonly departAfter?: string;
    readonly limit?: number;
    readonly railcard?: string;
    readonly throughOnly?: boolean;
    readonly adults?: number;
    readonly children?: number;
    readonly railcards?: ReadonlyArray<string>;
    readonly ticketType?: "single" | "return" | "open_return";
    readonly returnDate?: string;
    readonly returnTime?: string;
  },
) {
  if (input.from === input.to) {
    return yield* HeraError.notFound("Origin and destination CRS codes must differ");
  }
  const { journey } = door.clients;
  if (journey === undefined) return yield* journeyUnavailable();

  const travelDate = input.date ?? DEFAULT_TRAVEL_DATE;
  const params = new URLSearchParams({
    from: input.from,
    to: input.to,
    date: travelDate,
  });
  if (input.departAfter !== undefined) params.set("departAfter", input.departAfter);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.railcard !== undefined) params.set("railcard", input.railcard);
  if (input.railcards !== undefined) params.set("railcards", input.railcards.join(","));
  if (input.adults !== undefined) params.set("adults", String(input.adults));
  if (input.children !== undefined) params.set("children", String(input.children));
  if (input.ticketType !== undefined) params.set("ticketType", input.ticketType);
  if (input.returnDate !== undefined) params.set("returnDate", input.returnDate);
  if (input.returnTime !== undefined) params.set("returnTime", input.returnTime);

  const response = yield* journey.fetch(
    new Request(`https://open-gbr-journey.internal/v1/journeys/search?${params.toString()}`, {
      method: "GET",
    }),
  );

  if (response.status === 404) {
    return yield* HeraError.notFound("No station or corridor timetable found for that station pair");
  }
  if (!response.ok) {
    return yield* new HeraError({
      code: response.status === 400 ? "invalid_request" : "journey_unavailable",
      httpStatus: response.status === 400 ? 400 : 503,
      publicMessage: "Journey planning service refused search request",
    });
  }

  const payload = yield* Effect.tryPromise({
    try: () => response.json() as Promise<JourneySearchWireResponse>,
    catch: () => HeraError.badGateway("Malformed JSON response from Journey service"),
  });

  if (!Array.isArray(payload.journeys) || payload.journeys.length === 0) {
    return yield* HeraError.notFound("No scheduled journeys found for that corridor and date");
  }

  let bestJourney: PricedTrain | undefined;
  let bestPrice = Number.POSITIVE_INFINITY;
  for (const candidate of payload.journeys) {
    const price = input.throughOnly
      ? candidate.splitTicket.throughPence
      : (candidate.splitTicket.splitPence ?? candidate.splitTicket.throughPence);
    if (price !== null && price < bestPrice) {
      bestPrice = price;
      bestJourney = candidate;
    }
  }

  if (bestJourney === undefined || !Number.isSafeInteger(bestPrice)) {
    return yield* HeraError.notFound("No priced fare found for that corridor and date");
  }

  // A ticket is for real stations, so a search for a city answers with the ones its cheapest journey runs between.
  const from = isStationGroupId(input.from) ? yield* realStation(bestJourney.legs[0]?.from) : { crs: input.from, name: payload.from.name };
  const to = isStationGroupId(input.to) ? yield* realStation(bestJourney.legs.at(-1)?.to) : { crs: input.to, name: payload.to.name };

  const trains = bestJourney.legs.filter(({ toc }) => toc !== null);
  const trainToc = normalizeTocCode(trains[0]?.toc);
  const split = bestJourney.splitTicket;
  const bookingFeePence = yield* mintPence(split.bookingFeePence);
  const throughPence = split.throughPence === null ? null : yield* mintPence(split.throughPence);
  const totalPence = yield* mintPence(bestPrice);
  const savingsPence = input.throughOnly ? yield* mintPence(0) : yield* mintPence(split.savingsPence);

  const legs: SplitLegSummary[] = [];
  if (input.throughOnly) {
    legs.push({
      from: from.crs,
      to: to.crs,
      farePence: totalPence,
      fareDisplay: formatGbp(totalPence),
      ticketType: split.legs[0]?.ticket.code ?? "SVR",
      tocCode: trainToc,
    });
  } else {
    for (const leg of split.legs) {
      const farePence = yield* mintPence(leg.amountPence);
      legs.push({
        from: leg.from.crs,
        to: leg.to.crs,
        farePence,
        fareDisplay: formatGbp(farePence),
        ticketType: leg.ticket.code,
        tocCode: normalizeTocCode(leg.toc, trainToc),
      });
    }
  }

  const summary: SplitSearchResult = {
    source: "open-gbr-journey",
    from: from.crs,
    fromName: from.name,
    to: to.crs,
    toName: to.name,
    date: payload.date,
    crsRoute: formatCrsRoute(from.crs, to.crs),
    departureTime: bestJourney.departure.time,
    arrivalTime: bestJourney.arrival.time,
    operatorCode: trainToc,
    boardAt: trains[0]?.from ?? from,
    alightAt: trains.at(-1)?.to ?? to,
    legs,
    isSplit: !input.throughOnly && split.isSplit,
    splitStations: input.throughOnly ? [] : split.splitStations,
    totalPence,
    totalDisplay: formatGbp(totalPence),
    throughPence,
    throughDisplay: throughPence === null ? null : formatGbp(throughPence),
    savingsPence,
    savingsDisplay: formatGbp(savingsPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    routeing: split.routeing,
    journeysCount: payload.journeys.length,
    ...(payload.advisories === undefined ? {} : { advisories: payload.advisories }),
  };
  return { split: summary, train: bestJourney };
});

/** The cheapest way to make the trip, as callers see it. */
export const queryCorridorSplit = (...asked: Parameters<typeof lookUpCorridor>) =>
  Effect.map(lookUpCorridor(...asked), ({ split }) => split);

/**
 * Verifies an RSPS3001 Type 06 barcode via `TisEntrypoint.verifyEticket()` over `rpcBoundary`.
 * Fails closed when `TIS` is unbound, when the signature/seal is tampered, or when a live TOC
 * `IssuingSystemID` is impersonated.
 */
export const verifyEticketWithTis = Hera.fn("Gateway.verifyEticketWithTis")(function* (
  door: Pick<BookingDoor, "clients">,
  input: { readonly barcode233: string; readonly utn?: string },
) {
  const { tis } = door.clients;
  if (tis === undefined) return yield* tisUnavailable();
  const decoded = yield* tis.verifyEticket(input.barcode233);
  if (input.utn !== undefined && decoded.utn.toUpperCase() !== input.utn.trim().toUpperCase()) {
    return yield* HeraError.badRequest("Provided UTN does not match signed RSPS3001 barcode UTN");
  }
  const price = decoded.payload.purchaseDetails?.purchasePricePence;
  const isUnaccredited = decoded.header.issuingSystemId === TEST_ISSUING_SYSTEM_ID;
  return {
    validFormat: true,
    barcodeType: "06",
    utn: decoded.utn,
    ubi: decoded.ubi,
    issuingSystemId: decoded.header.issuingSystemId,
    sequence9: decoded.header.utnSequence9,
    isUnaccreditedTestKey: isUnaccredited,
    unaccreditedTestWatermark: isUnaccredited ? TEST_UNACCREDITED_WATERMARK_SHORT : null,
    watermarkBanner: decoded.watermark,
    validForRailTravel: false,
    barrierAccepted: false,
    originNlc: decoded.payload.originNlc,
    destinationNlc: decoded.payload.destinationNlc,
    startDateIso: decoded.startDateIso,
    couponType: decoded.payload.couponType,
    ...(price === undefined ? {} : { totalPence: price, totalDisplay: formatGbp(price) }),
  } satisfies InspectedEticket;
});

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

  const ticket = {
    singleLegPence: input.farePence,
    isReturnTicket: input.couponType === "return",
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
  readonly ticketBand?: TicketBand;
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
  const { from, to, travelDate, farePence, legs, couponType, scheme, departureTime, travelClass, ticketCode, party } = quote;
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

  const seed = `${verified.chainDigest}:${crsRoute}:${farePence}:${couponType}:${travelDate}`;
  const sequence9 = yield* deriveSequence9(seed);
  const reconcileKey = `sale:${verified.chainDigest.slice(0, 24)}:${crsRoute}:${farePence}:${couponType}`;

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
    seats: 1,
  };

  const issued = yield* tis.issue(OPEN_GBR_DEFAULT_ORG_ID, {
    quote: {
      reconcileKey,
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

  return { verified, attestation, crsRoute, issued, tis };
});

/** Sells a ticket and draws it: `RSPS3030` fulfilment metadata alongside live Delay Repay status. */
const issueQuoted = Hera.fn("Gateway.issueQuoted")(function* (
  door: BookingDoor,
  quote: QuotedTicket,
  presented: PresentedMandate,
  options: BookTicketOptions,
) {
  const { from, to, legs, couponType, scheme, departureTime, names, travelClass } = quote;
  const { verified, attestation, crsRoute, issued, tis } = yield* sellQuoted(door, quote, presented, options);

  const primaryTicketType = legs[0]?.ticketType ?? "SVR";
  const fulfilled = yield* tis.fulfilEticket({
    barcode233: issued.barcode.payload,
    originCrs: from,
    destinationCrs: to,
    ticketTypeCode: primaryTicketType,
    ticketTypeName: legs.length > 1 ? `${primaryTicketType} (Condition 19 Split)` : primaryTicketType,
    couponType,
    ...names,
    ...(travelClass === undefined ? {} : { travelClass }),
    ...(departureTime === undefined ? {} : { departureTime }),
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
    eticket: {
      barcodeType: "06",
      utn: fulfilled.utn,
      ubi: fulfilled.ubi,
      issuingSystemId: issued.barcode.issuingSystemId,
      couponType,
      unaccreditedTestWatermark: TEST_UNACCREDITED_WATERMARK_SHORT,
      watermarkBanner: fulfilled.watermark,
      crsRoute,
      from,
      to,
      totalPence: issued.totalPence,
      totalDisplay: formatGbp(issued.totalPence),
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
        keyId: issued.barcode.keyId,
        signatureHex: issued.barcode.signatureHex,
      },
      rsps3030: {
        aztecSvg: fulfilled.aztecSvg.svg,
        aztecSize: fulfilled.aztecSvg.symbol.size,
        pdfByteLength: fulfilled.pdf.byteLength,
        pkpassByteLength: fulfilled.pkpass.byteLength,
        pkpassEntryNames: fulfilled.pkpass.entryNames,
        pkpassPassJson: fulfilled.pkpass.passJson,
      },
    },
    delayRepay,
    tisService: "open-gbr-tis",
  } satisfies IssuedTicketResponse;
});

/** Prices one ticket, unless the caller has a fare for it already, and issues it. */
export const bookTicketWithMandate = Hera.fn("Gateway.bookTicketWithMandate")(function* (
  door: BookingDoor,
  rawInput: IssueTicketRequest,
  options: BookTicketOptions = {},
) {
  const couponType: CouponType = rawInput.couponType ?? "single";
  const scheme: DelayRepayScheme = rawInput.scheme ?? "dr15";
  const travelDate = rawInput.date ?? DEFAULT_TRAVEL_DATE;

  const corridorLookup = yield* lookUpCorridor(door, {
    from: rawInput.from,
    to: rawInput.to,
    date: travelDate,
    ...(rawInput.departAfter === undefined ? {} : { departAfter: rawInput.departAfter }),
    ...(rawInput.railcard === undefined ? {} : { railcard: rawInput.railcard }),
    ...(rawInput.adults === undefined ? {} : { adults: rawInput.adults }),
    ...(rawInput.children === undefined ? {} : { children: rawInput.children }),
    // A fare quoted for a departure time belongs to that train, not to a cheaper one after it.
    ...(rawInput.farePence !== undefined && rawInput.departAfter !== undefined ? { limit: 1 } : {}),
  }).pipe(
    Effect.map((trip) => ({ found: true as const, ...trip })),
    Effect.catch((err) => Effect.succeed({ found: false as const, error: err })),
  );

  let farePence: Pence;
  let legs: ReadonlyArray<SplitLegSummary>;
  let departureTime: string | undefined;

  if (rawInput.farePence !== undefined) {
    farePence = yield* mintPence(rawInput.farePence);
    if (corridorLookup.found && corridorLookup.split.totalPence === farePence) {
      legs = corridorLookup.split.legs;
      departureTime = corridorLookup.split.departureTime ?? undefined;
    } else {
      const tocCode = corridorLookup.found ? corridorLookup.split.operatorCode : "GW";
      const ticketType =
        rawInput.ticketCode ??
        (corridorLookup.found ? (corridorLookup.split.legs[0]?.ticketType ?? "STD") : "STD");
      legs = [
        {
          from: rawInput.from,
          to: rawInput.to,
          farePence,
          fareDisplay: formatGbp(farePence),
          ticketType,
          tocCode,
        },
      ];
      departureTime = corridorLookup.found ? (corridorLookup.split.departureTime ?? undefined) : undefined;
    }
  } else if (corridorLookup.found) {
    farePence = corridorLookup.split.totalPence;
    legs = corridorLookup.split.legs;
    departureTime = corridorLookup.split.departureTime ?? undefined;
  } else {
    return yield* corridorLookup.error;
  }
  const band = corridorLookup.found
    ? bandOf(corridorLookup.train, {
        farePence,
        kind: couponType === "return" ? "return" : "single",
        ...(rawInput.ticketCode === undefined ? {} : { ticketCode: rawInput.ticketCode }),
        ...(rawInput.travelClass === undefined ? {} : { travelClass: rawInput.travelClass }),
      })
    : undefined;

  return yield* issueQuoted(
    door,
    {
      from: rawInput.from,
      to: rawInput.to,
      travelDate,
      farePence,
      legs,
      couponType,
      scheme,
      ...(departureTime === undefined ? {} : { departureTime }),
      ...(corridorLookup.found
        ? { names: { originName: corridorLookup.split.fromName, destinationName: corridorLookup.split.toName } }
        : {}),
      ...(rawInput.travelClass === undefined ? {} : { travelClass: rawInput.travelClass }),
      ...(rawInput.ticketCode === undefined ? {} : { ticketCode: rawInput.ticketCode }),
      ...(band === undefined ? {} : { ticketBand: band }),
      party: { adults: rawInput.adults ?? 1, children: rawInput.children ?? 0, railcard: rawInput.railcard ?? null },
    },
    rawInput.mandate,
    options,
  );
});

/** The train a passenger names, as today's board shows it, if their ticket could be for it. */
export const trainOnBoard = Hera.fn("Gateway.trainOnBoard")(function* (
  darwin: NonNullable<GatewayClients["darwin"]>,
  claim: Omit<DelayRepayClaim, "barcode233" | "mandate">,
  ticket: Pick<InspectedEticket, "startDateIso">,
) {
  const board = yield* darwin.board({ crs: claim.from, to: claim.to, rows: CLAIM_BOARD_ROWS });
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
 * how late the train is. The ledger then refuses a route that is not the ticket's.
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
  const receipt = yield* tis.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, {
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
