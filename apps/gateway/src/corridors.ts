import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError } from "@sibylline-labs/hera";
import {
  buildTestRsps3001Header,
  type CouponType,
  type CrsCode,
  type FareQuoteEdge,
  findCheapestSplit,
  formatGbp,
  mintPence,
  type Pence,
  type Rsps3001Header,
  TEST_ISSUING_SYSTEM_ID,
} from "@open-gbr/rail-core";

export interface CorridorFareEdgeSpec {
  readonly from: string;
  readonly to: string;
  readonly farePence: number;
  readonly ticketType: string;
}

export interface CorridorSpec {
  readonly id: string;
  readonly name: string;
  readonly operator: string;
  readonly operatorCode: string;
  readonly callingPoints: ReadonlyArray<string>;
  readonly fares: ReadonlyArray<CorridorFareEdgeSpec>;
}

/**
 * Authentic UK national rail corridor seed pack priced in exact integer pence.
 * Covers Great Western, East Coast, and West Coast Main Line Condition 19 split opportunities.
 */
const CORRIDORS: ReadonlyArray<CorridorSpec> = [
  {
    id: "gwml-south-wales",
    name: "Great Western Main Line (London Paddington - Swansea)",
    operator: "Great Western Railway",
    operatorCode: "GW",
    callingPoints: ["PAD", "RDG", "SWI", "BPW", "CDF", "SWA"],
    fares: [
      { from: "PAD", to: "CDF", farePence: 9250, ticketType: "SVR" },
      { from: "PAD", to: "SWA", farePence: 11400, ticketType: "SVR" },
      { from: "PAD", to: "RDG", farePence: 2250, ticketType: "CDS" },
      { from: "PAD", to: "SWI", farePence: 3100, ticketType: "ADV" },
      { from: "RDG", to: "SWI", farePence: 1950, ticketType: "CDS" },
      { from: "SWI", to: "BPW", farePence: 1450, ticketType: "ADV" },
      { from: "SWI", to: "CDF", farePence: 2450, ticketType: "ADV" },
      { from: "BPW", to: "CDF", farePence: 1250, ticketType: "CDS" },
      { from: "CDF", to: "SWA", farePence: 1450, ticketType: "CDR" },
    ],
  },
  {
    id: "gwml-bristol",
    name: "Great Western Main Line (London Paddington - Bristol Temple Meads)",
    operator: "Great Western Railway",
    operatorCode: "GW",
    callingPoints: ["PAD", "RDG", "SWI", "BRI"],
    fares: [
      { from: "PAD", to: "BRI", farePence: 7600, ticketType: "SVR" },
      { from: "PAD", to: "RDG", farePence: 2250, ticketType: "CDS" },
      { from: "PAD", to: "SWI", farePence: 3100, ticketType: "ADV" },
      { from: "RDG", to: "BRI", farePence: 2850, ticketType: "ADV" },
      { from: "SWI", to: "BRI", farePence: 2350, ticketType: "ADV" },
    ],
  },
  {
    id: "gwml-oxford",
    name: "Thames Valley (London Paddington - Oxford)",
    operator: "Great Western Railway",
    operatorCode: "GW",
    callingPoints: ["PAD", "RDG", "OXF"],
    fares: [
      { from: "PAD", to: "OXF", farePence: 3450, ticketType: "CDR" },
      { from: "PAD", to: "RDG", farePence: 2250, ticketType: "CDS" },
      { from: "RDG", to: "OXF", farePence: 980, ticketType: "CDS" },
    ],
  },
  {
    id: "ecml-edinburgh",
    name: "East Coast Main Line (London King's Cross - Edinburgh Waverley)",
    operator: "LNER",
    operatorCode: "GR",
    callingPoints: ["KGX", "PBO", "YRK", "NCL", "EDB"],
    fares: [
      { from: "KGX", to: "EDB", farePence: 19500, ticketType: "SVR" },
      { from: "KGX", to: "YRK", farePence: 13200, ticketType: "SVR" },
      { from: "KGX", to: "PBO", farePence: 2100, ticketType: "ADV" },
      { from: "PBO", to: "YRK", farePence: 3400, ticketType: "ADV" },
      { from: "KGX", to: "YRK", farePence: 4800, ticketType: "ADV" },
      { from: "YRK", to: "NCL", farePence: 2250, ticketType: "ADV" },
      { from: "NCL", to: "EDB", farePence: 2100, ticketType: "ADV" },
      { from: "YRK", to: "EDB", farePence: 4150, ticketType: "ADV" },
    ],
  },
  {
    id: "wcml-manchester",
    name: "West Coast Main Line (London Euston - Manchester Piccadilly)",
    operator: "Avanti West Coast",
    operatorCode: "VT",
    callingPoints: ["EUS", "MKC", "BHM", "MAN"],
    fares: [
      { from: "EUS", to: "MAN", farePence: 11850, ticketType: "SVR" },
      { from: "EUS", to: "MKC", farePence: 1950, ticketType: "ADV" },
      { from: "MKC", to: "BHM", farePence: 1850, ticketType: "ADV" },
      { from: "BHM", to: "MAN", farePence: 2100, ticketType: "ADV" },
      { from: "MKC", to: "MAN", farePence: 3800, ticketType: "ADV" },
    ],
  },
];

export class CorridorNotFoundError extends HeraError.define("CorridorNotFoundError", {
  code: "not_found",
  status: 404,
  publicMessage: "No corridor timetable found for that station pair",
  fields: {
    from: Schema.String,
    to: Schema.String,
  },
}) {}

export class InvalidEticketError extends HeraError.define("InvalidEticketError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Invalid RSPS3001 Type 06 eTicket UTN or payload",
  fields: {
    reason: Schema.String,
  },
}) {}

export interface SplitLegSummary {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly fareDisplay: string;
  readonly ticketType: string;
}

export interface SplitSearchResult {
  readonly corridorId: string;
  readonly corridorName: string;
  readonly operator: string;
  readonly operatorCode: string;
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly crsRoute: string;
  readonly callingPoints: ReadonlyArray<string>;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly isSplit: boolean;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  readonly throughPence: Pence | null;
  readonly throughDisplay: string | null;
  readonly savingsPence: Pence;
  readonly savingsDisplay: string;
  readonly bookingFeePence: Pence;
  readonly bookingFeeDisplay: string;
}

export interface TestEticket extends Rsps3001Header {
  readonly crsRoute: string;
  readonly from: string;
  readonly to: string;
  readonly totalPence: Pence;
  readonly totalDisplay: string;
  readonly payload: string;
  readonly validForRailTravel: false;
  readonly barrierAccepted: false;
}

export interface InspectedEticket {
  readonly validFormat: true;
  readonly barcodeType: "06";
  readonly utn: string;
  readonly issuingSystemId: string;
  readonly sequence9: string;
  readonly isUnaccreditedTestKey: boolean;
  readonly unaccreditedTestWatermark: "TEST / UNACCREDITED ISSUER" | null;
  readonly validForRailTravel: false;
  readonly barrierAccepted: false;
  readonly crsRoute?: string;
  readonly couponType?: CouponType;
  readonly totalPence?: Pence;
  readonly totalDisplay?: string;
}

/**
 * Searches the corridor seed pack for a station pair and computes the minimum-cost
 * Condition 19 (NRCoT) £0-fee split itinerary using `@open-gbr/rail-core`'s DP solver.
 */
export const searchSplitTickets = Hera.fn("Gateway.searchSplitTickets")(function* (input: {
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly throughOnly?: boolean;
}) {
  if (input.from === input.to) {
    return yield* new CorridorNotFoundError({ from: input.from, to: input.to });
  }

  for (const corridor of CORRIDORS) {
    const startIdx = corridor.callingPoints.indexOf(input.from);
    const endIdx = corridor.callingPoints.indexOf(input.to);
    if (startIdx === -1 || endIdx === -1 || startIdx >= endIdx) continue;

    const slice = corridor.callingPoints.slice(startIdx, endIdx + 1);
    const mintedEdges: FareQuoteEdge[] = [];
    for (const edge of corridor.fares) {
      if (input.throughOnly && (edge.from !== input.from || edge.to !== input.to)) continue;
      mintedEdges.push({
        from: edge.from,
        to: edge.to,
        farePence: yield* mintPence(edge.farePence),
        ticketType: edge.ticketType,
      });
    }

    const itinerary = findCheapestSplit(slice, mintedEdges);
    if (!itinerary) continue;

    const bookingFeePence = yield* mintPence(0);
    return {
      corridorId: corridor.id,
      corridorName: corridor.name,
      operator: corridor.operator,
      operatorCode: corridor.operatorCode,
      from: input.from,
      to: input.to,
      crsRoute: `${input.from}-${input.to}`,
      callingPoints: slice,
      legs: itinerary.legs.map((leg) => ({
        from: leg.from,
        to: leg.to,
        farePence: leg.farePence,
        fareDisplay: formatGbp(leg.farePence),
        ticketType: leg.ticketType,
      })),
      isSplit: itinerary.legs.length > 1,
      totalPence: itinerary.totalPence,
      totalDisplay: formatGbp(itinerary.totalPence),
      throughPence: itinerary.throughPence,
      throughDisplay: itinerary.throughPence === null ? null : formatGbp(itinerary.throughPence),
      savingsPence: itinerary.savingsPence,
      savingsDisplay: formatGbp(itinerary.savingsPence),
      bookingFeePence,
      bookingFeeDisplay: formatGbp(bookingFeePence),
    } satisfies SplitSearchResult;
  }

  return yield* new CorridorNotFoundError({ from: input.from, to: input.to });
});

const ALPHANUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Builds a deterministic, test-watermarked RSPS3001 Type 06 eTicket header and compact payload. */
export const buildTestEticket = Hera.fn("Gateway.buildTestEticket")(function* (input: {
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly totalPence: Pence;
  readonly couponType: CouponType;
  readonly seed: string;
}) {
  const totalPence = yield* mintPence(input.totalPence);
  const digest = yield* Effect.tryPromise({
    try: async () => {
      const bytes = new TextEncoder().encode(input.seed);
      return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    },
    catch: () => HeraError.serviceUnavailable("Failed to derive eTicket sequence"),
  });

  let sequence9 = "";
  for (let i = 0; i < 9; i++) {
    const byte = digest[i] ?? 0;
    sequence9 += ALPHANUM[byte % ALPHANUM.length]!;
  }

  const header = buildTestRsps3001Header({
    sequence9,
    couponType: input.couponType,
  });
  const crsRoute = `${input.from}-${input.to}`;
  const payload = `ET06|${header.utn}|${crsRoute}|${totalPence}|${input.couponType}|TEST-UNACCREDITED`;

  return {
    ...header,
    crsRoute,
    from: input.from,
    to: input.to,
    totalPence,
    totalDisplay: formatGbp(totalPence),
    payload,
    validForRailTravel: false,
    barrierAccepted: false,
  } satisfies TestEticket;
});

const UTN_RE = /^[A-Z0-9]{11}$/;
const CRS_ROUTE_RE = /^[A-Z]{3}-[A-Z]{3}$/;
const COUPON_TYPES: ReadonlySet<string> = new Set(["single", "season", "outward", "return"]);

/** Parses and validates an RSPS3001 Type 06 eTicket UTN and optional test payload. */
export const inspectTestEticket = Hera.fn("Gateway.inspectTestEticket")(function* (input: {
  readonly utn: string;
  readonly payload?: string;
}) {
  const utn = input.utn.trim().toUpperCase();
  if (!UTN_RE.test(utn)) {
    return yield* new InvalidEticketError({ reason: "invalid_utn_format" });
  }

  const issuingSystemId = utn.slice(0, 2);
  const sequence9 = utn.slice(2);
  const isUnaccreditedTestKey = issuingSystemId === TEST_ISSUING_SYSTEM_ID;

  let crsRoute: string | undefined;
  let couponType: CouponType | undefined;
  let totalPence: Pence | undefined;

  if (input.payload !== undefined) {
    const parts = input.payload.trim().split("|");
    if (parts.length !== 6 || parts[0] !== "ET06" || parts[5] !== "TEST-UNACCREDITED") {
      return yield* new InvalidEticketError({ reason: "invalid_payload_format" });
    }
    if (parts[1] !== utn) {
      return yield* new InvalidEticketError({ reason: "utn_payload_mismatch" });
    }
    const route = parts[2]!;
    if (!CRS_ROUTE_RE.test(route)) {
      return yield* new InvalidEticketError({ reason: "invalid_payload_route" });
    }
    const penceRaw = Number(parts[3]);
    if (!/^\d{1,9}$/.test(parts[3]!)) {
      return yield* new InvalidEticketError({ reason: "invalid_payload_pence" });
    }
    totalPence = yield* mintPence(penceRaw).pipe(
      Effect.catch(() => Effect.fail(new InvalidEticketError({ reason: "invalid_payload_pence" }))),
    );
    const coupon = parts[4]!;
    if (!COUPON_TYPES.has(coupon)) {
      return yield* new InvalidEticketError({ reason: "invalid_payload_coupon" });
    }
    crsRoute = route;
    couponType = coupon as CouponType;
  }

  return {
    validFormat: true,
    barcodeType: "06",
    utn,
    issuingSystemId,
    sequence9,
    isUnaccreditedTestKey,
    unaccreditedTestWatermark: isUnaccreditedTestKey ? "TEST / UNACCREDITED ISSUER" : null,
    validForRailTravel: false,
    barrierAccepted: false,
    ...(crsRoute === undefined ? {} : { crsRoute }),
    ...(couponType === undefined ? {} : { couponType }),
    ...(totalPence === undefined ? {} : { totalPence, totalDisplay: formatGbp(totalPence) }),
  } satisfies InspectedEticket;
});
