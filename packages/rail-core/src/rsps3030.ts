/**
 * Pure zero-Node FOIA `RSPS3030` (v05-02) eTickets: the display model every ticket is drawn from,
 * the PDF 1.4 vector renderer, and the Apple Wallet `.pkpass` ZIP bundle generator & verifier.
 *
 * Every unaccredited test artifact carries RSPS3030 Appendix B non-live pink/magenta styling
 * (`#FFC0CB` / `#FC3AE5`), PDF `SPECIMEN` header overlay clear of the barcode (RSPS3030 §2.2),
 * and the prominent `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermark.
 */

import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { aztecRuns, encodeAztecMatrix, type AztecSymbol } from "./aztec.ts";
import { formatGbp, type Minted, type Pence } from "./money.ts";
import {
  bytesToHexUpper,
  formatRsps3001Ubi,
  RSPS3001_BARCODE_LENGTH,
  Rsps3001Error,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  type CouponType,
  type Rsps3001PassengerType,
  type Rsps3001TravelClass,
} from "./rsps3001.ts";
import { ticketBand } from "./ticket-options.ts";

// ---------------------------------------------------------------------------
// Shared RSPS3030 Fulfilment Input & Output Contracts
// ---------------------------------------------------------------------------

export interface Rsps3030ItineraryLeg {
  readonly departureTime: string;
  readonly tocName: string;
  readonly fromName: string;
  readonly toName: string;
  readonly coach?: string;
  readonly seat?: string;
}

export interface Rsps3030RenderInput {
  /** 233+ char RSPS3001 v03-00 Type 06 barcode string. */
  readonly barcode: string;
  /** 11-char UTN (must start with `ZZ` when unaccredited). */
  readonly utn: string;
  /** Optional 12-char UBI (`UTN + S|N|O|R`); derived from `utn` + `couponType` if omitted. */
  readonly ubi?: string;
  /** 2-char IssuingSystemID (must be `ZZ` when unaccredited). */
  readonly issuingSystemId: string;
  /** Defaults to `false` (unaccredited reference mode). */
  readonly isAccredited?: boolean;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly originName: string;
  readonly destinationName: string;
  readonly originNlc: string;
  readonly destinationNlc: string;
  readonly ticketTypeCode: string;
  readonly ticketTypeName: string;
  readonly routeDescription: string;
  readonly travelClass: Rsps3001TravelClass;
  readonly passengerType: Rsps3001PassengerType;
  readonly couponType: CouponType;
  readonly validFromDate: string;
  readonly validUntilDate: string;
  readonly departureTime?: string;
  /** Exact integer fare in minor units (`Minted<Pence>`). */
  readonly farePence: Minted<Pence>;
  readonly restrictionCode?: string;
  readonly railcardLabel?: string;
  readonly purchaseReference?: string;
  /** ISO date of the sale. Defaults to the first day of validity. */
  readonly purchaseDate?: string;
  /** Shown only on a ticket with a reservation. Defaults to `purchaseReference`. */
  readonly nrsBookingReference?: string;
  /** Defaults to `OPEN_GBR_TEST_RETAILER`. */
  readonly retailer?: Rsps3030Retailer;
  /** The trains, without any walk or transfer between them. */
  readonly itineraryLegs?: readonly Rsps3030ItineraryLeg[];
}

export interface Rsps3030PdfArtifact {
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly utn: string;
  readonly ubi: string;
  readonly aztecSymbol: AztecSymbol;
  readonly watermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly fareDisplay: string;
}

export interface PkpassField {
  readonly key: string;
  readonly label?: string;
  readonly value: string;
  /** The value with links, shown in its place on the back of the pass. */
  readonly attributedValue?: string;
}

export interface Rsps3030PassJson {
  readonly formatVersion: 1;
  readonly passTypeIdentifier: string;
  readonly serialNumber: string;
  readonly teamIdentifier: string;
  readonly organizationName: string;
  readonly description: string;
  readonly logoText: string;
  readonly backgroundColor: string;
  readonly foregroundColor: string;
  readonly labelColor: string;
  readonly barcode: {
    readonly format: "PKBarcodeFormatAztec";
    readonly message: string;
    readonly messageEncoding: "iso-8859-1";
    readonly altText: string;
  };
  readonly barcodes: readonly [
    {
      readonly format: "PKBarcodeFormatAztec";
      readonly message: string;
      readonly messageEncoding: "iso-8859-1";
      readonly altText: string;
    },
  ];
  readonly boardingPass: {
    readonly transitType: "PKTransitTypeTrain";
    readonly headerFields: readonly PkpassField[];
    readonly primaryFields: readonly PkpassField[];
    readonly secondaryFields: readonly PkpassField[];
    readonly auxiliaryFields: readonly PkpassField[];
    readonly backFields: readonly PkpassField[];
  };
}

export interface Rsps3030PkpassArtifact {
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly utn: string;
  readonly ubi: string;
  readonly passJson: Rsps3030PassJson;
  readonly manifest: Readonly<Record<string, string>>;
  readonly entryNames: readonly string[];
  readonly watermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
}

export interface InspectedPkpassArchive {
  readonly entries: Readonly<Record<string, Uint8Array>>;
  readonly passJson: Rsps3030PassJson;
  readonly manifest: Readonly<Record<string, string>>;
  readonly manifestValid: boolean;
  readonly crcValid: boolean;
  readonly signatureText: string;
}

// ---------------------------------------------------------------------------
// RSPS3030 Display Model: the one source of every field, literal and colour
// ---------------------------------------------------------------------------

/** D01 Walk Up, D10 Advance with one reserved leg, D11 Advance with two or more. */
export type Rsps3030Format = "D01" | "D10" | "D11";

export type Rsps3030ReservationKind = "mandatory" | "optional" | "suggested";

/** Appendix B colour values, as `#RRGGBB`. */
export interface Rsps3030Colours {
  readonly background: string;
  readonly border: string;
  readonly specimen: string;
  readonly text: string;
  readonly barcode: string;
  readonly barcodeBackground: string;
  readonly link: string;
}

export interface Rsps3030Caption {
  readonly label: string;
  readonly value: string;
}

export interface Rsps3030TextSpan {
  readonly text: string;
  readonly href?: string;
}

export interface Rsps3030ItineraryEntry {
  readonly departureTime: string;
  readonly tocName: string;
  readonly fromName: string;
  readonly toName: string;
  /** Field E0014. */
  readonly seat: string;
}

/** Field E0022: the retailer's name, with contact details online and by phone. */
export interface Rsps3030Retailer {
  readonly name: string;
  readonly phone: string;
  readonly website: string;
}

export interface Rsps3030DisplayModel {
  readonly format: Rsps3030Format;
  readonly colours: Rsps3030Colours;
  /** §2.2 overlay on test tickets, always drawn clear of the barcode. */
  readonly specimen: "SPECIMEN" | null;
  readonly notice: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  /** The Header Block never carries the price: it belongs to Ticket Details. */
  readonly header: {
    readonly startDate: string;
    readonly journeySummary: string;
    readonly origin: { readonly name: string; readonly crs: string };
    readonly destination: { readonly name: string; readonly crs: string };
    readonly ticketType: Rsps3030Caption;
    readonly route: Rsps3030Caption;
    /** ADULT or CHILD, over the discount scheme or an en dash. */
    readonly status: Rsps3030Caption;
    /** D01: VALID UNTIL. D10: DEPART, COACH, SEAT. D11: DEPART, RESERVATIONS. */
    readonly columns: readonly Rsps3030Caption[];
    readonly utn: string;
  };
  readonly itinerary: {
    readonly heading: string;
    readonly legs: readonly Rsps3030ItineraryEntry[];
  } | null;
  readonly ticketDetails: {
    readonly heading: string;
    /** Field E0016. Absent without a restriction code, and where reservations are mandatory. */
    readonly restriction: readonly Rsps3030TextSpan[] | null;
    /** Field E0017. */
    readonly compensation: readonly Rsps3030TextSpan[];
    /** Field E0018. */
    readonly conditions: readonly Rsps3030TextSpan[];
    /** Field E0019. */
    readonly refund: readonly Rsps3030TextSpan[];
    /** Ticket Number, Price, Purchased on, NRS Booking Reference. */
    readonly facts: readonly Rsps3030Caption[];
  };
  readonly contact: {
    readonly heading: string;
    readonly name: string;
    readonly lines: readonly (readonly Rsps3030TextSpan[])[];
  };
}

/** The number is from the range Ofcom reserves for fiction, so it reaches nobody. */
export const OPEN_GBR_TEST_RETAILER: Rsps3030Retailer = {
  name: "Open GBR (test retailer)",
  phone: "0808 157 0123",
  website: "https://opengbr.sibylline.group",
};

const NON_LIVE_COLOURS: Rsps3030Colours = {
  background: "#FFC0CB",
  border: "#8C8C8C",
  specimen: "#8C8C8C",
  text: "#000000",
  barcode: "#FC3AE5",
  barcodeBackground: "#FFFFFF",
  link: "#0000FF",
};

const LIVE_COLOURS: Rsps3030Colours = {
  ...NON_LIVE_COLOURS,
  background: "#FFF8F2",
  specimen: "#000000",
  barcode: "#000000",
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

function dateParts(isoDate: string): { readonly day: string; readonly month: string; readonly year: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? { day: match[3]!, month, year: match[1]! } : null;
}

/** `DD Mmm YYYY`, with the Appendix C abbreviations. Text that is not an ISO date comes back unchanged. */
export function formatRsps3030HeaderDate(isoDate: string): string {
  const parts = dateParts(isoDate);
  return parts ? `${parts.day} ${parts.month.slice(0, 3)} ${parts.year}` : isoDate;
}

/** `DD Month YYYY`. */
export function formatRsps3030LongDate(isoDate: string): string {
  const parts = dateParts(isoDate);
  return parts ? `${parts.day} ${parts.month} ${parts.year}` : isoDate;
}

const JOURNEY_DIRECTION: Readonly<Record<CouponType, string>> = {
  outward: "OUT: ",
  return: "RET: ",
  single: "",
  season: "",
};

/** Field E0001: the direction where there is one, then the fare origin and destination. */
export function formatRsps3030JourneySummary(couponType: CouponType, originCrs: string, destinationCrs: string): string {
  return `${JOURNEY_DIRECTION[couponType]}${originCrs.toUpperCase()} \u2013 ${destinationCrs.toUpperCase()}`;
}

/** The class is part of the ticket type text (`Anytime Day Single 1ST`), never a field of its own. */
function ticketTypeText(name: string, travelClass: Rsps3001TravelClass): string {
  return travelClass === "first" && !/\b(1ST|FIRST)\b/i.test(name) ? `${name} 1ST` : name;
}

const ITINERARY_KIND: Readonly<Record<Rsps3030ReservationKind, string>> = {
  mandatory: "Mandatory Reservations",
  optional: "Optional Reservations",
  suggested: "Suggested",
};

/**
 * Turns a ticket into the blocks, fields and colours of RSPS3030 v05-02. The web ticket, the PDF
 * and the Apple Wallet pass are all drawn from this, so they cannot disagree.
 */
export function buildRsps3030DisplayModel(input: Rsps3030RenderInput): Rsps3030DisplayModel {
  const isAccredited = input.isAccredited ?? false;
  const isAdvance = ticketBand({ code: input.ticketTypeCode, description: input.ticketTypeName }) === "advance";
  const given = input.itineraryLegs ?? [];
  // An Advance ticket always has a reserved train, even when the caller only knows when it leaves.
  const legs: readonly Rsps3030ItineraryLeg[] =
    isAdvance && given.length === 0
      ? [{ departureTime: input.departureTime ?? "", tocName: "", fromName: input.originName, toName: input.destinationName }]
      : given;
  const format: Rsps3030Format = !isAdvance ? "D01" : legs.length > 1 ? "D11" : "D10";
  const seated = legs.some((leg) => leg.coach || leg.seat);
  const reservations: Rsps3030ReservationKind = isAdvance ? "mandatory" : seated ? "optional" : "suggested";

  const first = legs[0];
  const depart = { label: "DEPART", value: first?.departureTime || "\u2013" };
  const columns: Readonly<Record<Rsps3030Format, readonly Rsps3030Caption[]>> = {
    D01: [{ label: "VALID UNTIL", value: formatRsps3030HeaderDate(input.validUntilDate) }],
    D10: [
      depart,
      // Fields E0025 and E0043 print asterisks for a reservation without a place.
      { label: "COACH", value: first?.coach ?? "*" },
      { label: "SEAT", value: first?.seat ?? "***" },
    ],
    D11: [depart, { label: "RESERVATIONS", value: "See itinerary" }],
  };

  const retailer = input.retailer ?? OPEN_GBR_TEST_RETAILER;
  const hasReservation = reservations !== "suggested";
  const utn = input.utn.toUpperCase();

  return {
    format,
    colours: isAccredited ? LIVE_COLOURS : NON_LIVE_COLOURS,
    specimen: isAccredited ? null : "SPECIMEN",
    notice: isAccredited ? null : TEST_UNACCREDITED_WATERMARK_BANNER,
    header: {
      startDate: formatRsps3030HeaderDate(input.validFromDate),
      journeySummary: formatRsps3030JourneySummary(input.couponType, input.originCrs, input.destinationCrs),
      origin: { name: input.originName.toUpperCase(), crs: input.originCrs.toUpperCase() },
      destination: { name: input.destinationName.toUpperCase(), crs: input.destinationCrs.toUpperCase() },
      ticketType: { label: "TICKET TYPE", value: ticketTypeText(input.ticketTypeName, input.travelClass) },
      // The route's text alone: its five-digit code is not part of field E0039.
      route: { label: "ROUTE", value: input.routeDescription.replace(/\s*\(\d{5}\)$/, "") },
      status: { label: input.passengerType === "child" ? "CHILD" : "ADULT", value: input.railcardLabel ?? "\u2013" },
      columns: columns[format],
      utn,
    },
    itinerary:
      legs.length === 0
        ? null
        : {
            heading: `Itinerary - ${ITINERARY_KIND[reservations]} ${formatRsps3030LongDate(input.validFromDate).replace(/ \d{4}$/, "")}:`,
            legs: legs.map((leg) => ({
              departureTime: leg.departureTime,
              tocName: leg.tocName,
              fromName: leg.fromName,
              toName: leg.toName,
              seat: leg.coach || leg.seat ? `Coach ${leg.coach ?? "*"} Seat ${leg.seat ?? "***"}` : "No specific seat",
            })),
          },
    ticketDetails: {
      heading: "Ticket Details:",
      restriction:
        input.restrictionCode && reservations !== "mandatory"
          ? [
              { text: "This ticket can only be used at certain times, for details ask staff or go to " },
              { text: `nre.co.uk/${input.restrictionCode}`, href: `https://nre.co.uk/${encodeURIComponent(input.restrictionCode)}` },
            ]
          : null,
      compensation: [
        { text: "Information relating to compensation in the event of disruption can be found " },
        { text: "here", href: "https://www.nationalrail.co.uk/moneyback" },
      ],
      conditions: [
        { text: "Issued subject to the " },
        { text: "National Rail Conditions of Travel", href: "https://www.nationalrail.co.uk/NRCOT" },
        { text: " and CIV" },
      ],
      refund: [{ text: "For refund information contact the retailer of your ticket" }],
      facts: [
        { label: "Ticket Number", value: utn },
        { label: "Price", value: formatGbp(input.farePence) },
        { label: "Purchased on", value: formatRsps3030LongDate(input.purchaseDate ?? input.validFromDate) },
        {
          label: "NRS Booking Reference",
          value: (hasReservation && (input.nrsBookingReference ?? input.purchaseReference)) || "N/A",
        },
      ],
    },
    contact: {
      heading: "Retailer Information",
      name: retailer.name,
      lines: [
        [{ text: "Contact us by phone " }, { text: retailer.phone }],
        [{ text: "Contact us online " }, { text: retailer.website.replace(/^https:\/\//, ""), href: retailer.website }],
      ],
    },
  };
}

/** Open GBR's own mark, as lines on a 36-unit square. The National Rail symbol is a trademark, so test tickets do not carry it. */
export const OPEN_GBR_MARK: readonly (readonly (readonly [number, number])[])[] = [
  [[7, 14], [29, 14]],
  [[7, 22], [29, 22]],
  [[13, 9], [22, 14], [13, 19]],
  [[23, 17], [14, 22], [23, 27]],
];
const MARK_STROKE = 2.4;

// ---------------------------------------------------------------------------
// Shared Validation & Binary Utilities (Pure ES2023 + WebCrypto)
// ---------------------------------------------------------------------------

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

function validateRenderInput(input: Rsps3030RenderInput): Effect.Effect<
  {
    readonly isAccredited: boolean;
    readonly utn: string;
    readonly ubi: string;
    readonly issuer: string;
  },
  Rsps3001Error
> {
  const isAccredited = input.isAccredited ?? false;
  const issuer = input.issuingSystemId.toUpperCase();
  const utn = input.utn.toUpperCase();
  if (input.barcode.length < RSPS3001_BARCODE_LENGTH || !input.barcode.startsWith("06")) {
    return Effect.fail(
      new Rsps3001Error({
        reasonCode: "invalid_barcode_length",
        detail: `RSPS3030 artefact requires a valid RSPS3001 Type 06 barcode (>=${RSPS3001_BARCODE_LENGTH} chars)`,
      }),
    );
  }
  if (!isAccredited && (issuer !== TEST_ISSUING_SYSTEM_ID || !utn.startsWith(TEST_ISSUING_SYSTEM_ID))) {
    return Effect.fail(
      new Rsps3001Error({
        reasonCode: "unaccredited_issuer_forbidden",
        detail: `Unaccredited RSPS3030 renderer refuses IssuingSystemID "${issuer}"; only "${TEST_ISSUING_SYSTEM_ID}" is permitted`,
      }),
    );
  }
  const ubi = (input.ubi ?? formatRsps3001Ubi(utn, input.couponType)).toUpperCase();
  return Effect.succeed({ isAccredited, utn, ubi, issuer });
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

// IEEE 802.3 CRC-32 table (shared by ZIP and PNG)
const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32Be(value: number): Uint8Array {
  const buf = new Uint8Array(4);
  buf[0] = (value >>> 24) & 0xff;
  buf[1] = (value >>> 16) & 0xff;
  buf[2] = (value >>> 8) & 0xff;
  buf[3] = value & 0xff;
  return buf;
}

function writeU16Le(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32Le(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function readU16Le(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readU32Le(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
  const typeBytes = UTF8_ENCODER.encode(type);
  const typeAndData = concatBytes([typeBytes, payload]);
  return concatBytes([writeU32Be(payload.length), typeAndData, writeU32Be(crc32(typeAndData))]);
}

type Rgb = readonly [number, number, number];

const hexChannels = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/** How much of the pixel at a point of the 36-unit mark is ink, from 0 to 1. */
function markCoverage(x: number, y: number, pixelsPerUnit: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const line of OPEN_GBR_MARK) {
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1]!;
      const [bx, by] = line[i]!;
      const [dx, dy] = [bx - ax, by - ay];
      const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      nearest = Math.min(nearest, Math.hypot(x - ax - along * dx, y - ay - along * dy));
    }
  }
  return Math.max(0, Math.min(1, (MARK_STROKE / 2 - nearest) * pixelsPerUnit + 0.5));
}

/**
 * Synthesizes a valid deterministic RGB PNG of the Open GBR mark (stored zlib blocks, genuine
 * CRC-32 & Adler-32) with zero Node dependencies for Apple Wallet `.pkpass` icon/logo assets.
 */
function buildMarkPng(size: number, background: Rgb, ink: Rgb): Uint8Array {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  ihdr.set(writeU32Be(size), 0);
  ihdr.set(writeU32Be(size), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Raw scanlines (filter byte 0 + size * 3 RGB bytes per row)
  const rowStride = 1 + size * 3;
  const raw = new Uint8Array(rowStride * size);
  for (let y = 0; y < size; y++) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 3;
      const cover = markCoverage(((x + 0.5) * 36) / size, ((y + 0.5) * 36) / size, size / 36);
      for (let channel = 0; channel < 3; channel++) {
        raw[px + channel] = Math.round(background[channel]! + (ink[channel]! - background[channel]!) * cover);
      }
    }
  }

  // Wrap in valid uncompressed zlib stream (RFC 1950 + RFC 1951 BTYPE=00)
  const chunks: Uint8Array[] = [new Uint8Array([0x78, 0x01])]; // CMF=8/32K, FLG=1 (check bits valid)
  let pos = 0;
  while (pos < raw.length) {
    const remaining = raw.length - pos;
    const blockLen = Math.min(remaining, 65535);
    const isFinal = pos + blockLen >= raw.length ? 1 : 0;
    const header = new Uint8Array(5);
    header[0] = isFinal;
    writeU16Le(header, 1, blockLen);
    writeU16Le(header, 3, ~blockLen & 0xffff);
    chunks.push(header, raw.subarray(pos, pos + blockLen));
    pos += blockLen;
  }
  chunks.push(writeU32Be(adler32(raw)));
  const idatPayload = concatBytes(chunks);

  return concatBytes([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idatPayload),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

// ---------------------------------------------------------------------------
// 1. RSPS3030 v05-02 §6 PDF 1.4 Renderer (for display on screen)
// ---------------------------------------------------------------------------

const PT_PER_MM = 72 / 25.4;
const PAGE_MARGIN_MM = 5;
const BLOCK_WIDTH_MM = 60;
const BLOCK_GAP_MM = 3;
/** §6.1: from this many legs the Ticket Details Block starts a second page. */
const SECOND_PAGE_LEGS = 6;

const WIN_ANSI: Readonly<Record<string, number>> = { "\u2013": 0x96, "\u2014": 0x97, "\u2018": 0x91, "\u2019": 0x92 };

/** The character's WinAnsi code, or a space for one the encoding does not have. */
function winAnsiCode(ch: string): number {
  const code = ch.charCodeAt(0);
  return WIN_ANSI[ch] ?? ((code >= 32 && code <= 126) || (code >= 160 && code <= 255) ? code : 32);
}

function escapePdfWinAnsi(text: string): string {
  return Array.from(text, (ch) => {
    const code = winAnsiCode(ch);
    if (ch === "\\" || ch === "(" || ch === ")") return `\\${ch}`;
    return code > 126 ? `\\${code.toString(8)}` : String.fromCharCode(code);
  }).join("");
}

type PdfFont = "F1" | "F2";

/** Adobe's advance widths for characters 32 to 126, in thousandths of the font size. */
const GLYPH_WIDTHS: Readonly<Record<PdfFont, readonly number[]>> = {
  F1: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
    556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ],
  F2: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
    611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  ],
};

function textWidthPt(font: PdfFont, size: number, text: string): number {
  let units = 0;
  for (const ch of text) {
    const code = winAnsiCode(ch);
    units += code === 0x97 ? 1000 : (GLYPH_WIDTHS[font][code - 32] ?? 556);
  }
  return (units * size) / 1000;
}

const pdfColour = (hex: string): string => hexChannels(hex).map((channel) => (channel / 255).toFixed(3)).join(" ");

/** A field's box in the specification's tables: millimetres from the top left of its block. */
type FieldBox = readonly [x: number, y: number, height: number, width: number];

interface TextStyle {
  readonly size: number;
  readonly font?: PdfFont;
  readonly align?: "left" | "centre" | "right";
}

interface PdfLink {
  readonly rect: readonly [number, number, number, number];
  readonly href: string;
}

/** One page, drawn in millimetres from its top left corner. */
class PdfPage {
  readonly ops: string[] = [];
  readonly links: PdfLink[] = [];
  #blockTop = 0;

  constructor(
    readonly heightMm: number,
    readonly colours: Rsps3030Colours,
  ) {}

  static readonly widthMm = BLOCK_WIDTH_MM + PAGE_MARGIN_MM * 2;

  #x = (mm: number): number => (PAGE_MARGIN_MM + mm) * PT_PER_MM;
  #y = (mm: number): number => (this.heightMm - this.#blockTop - mm) * PT_PER_MM;

  /** Starts a block. Everything drawn next is measured from its corner. */
  block(topMm: number): this {
    this.#blockTop = topMm;
    return this;
  }

  rect([x, y, height, width]: FieldBox, paint: { readonly fill?: string; readonly stroke?: string }): void {
    const box = `${this.#x(x).toFixed(2)} ${this.#y(y + height).toFixed(2)} ${(width * PT_PER_MM).toFixed(2)} ${(height * PT_PER_MM).toFixed(2)} re`;
    if (paint.fill) this.ops.push(`${pdfColour(paint.fill)} rg ${box} f`);
    if (paint.stroke) this.ops.push(`${pdfColour(paint.stroke)} RG 1 w ${box} S`);
  }

  /** A run of dark barcode modules, in the fill colour already set. */
  moduleRun([x, y, height, width]: FieldBox): void {
    this.ops.push(
      `${this.#x(x).toFixed(3)} ${this.#y(y + height).toFixed(3)} ${(width * PT_PER_MM).toFixed(3)} ${(height * PT_PER_MM).toFixed(3)} re f`,
    );
  }

  polyline(points: readonly (readonly [number, number])[], widthMm: number): void {
    const path = points.map(([x, y], at) => `${this.#x(x).toFixed(2)} ${this.#y(y).toFixed(2)} ${at === 0 ? "m" : "l"}`);
    this.ops.push(`${pdfColour(this.colours.text)} RG ${(widthMm * PT_PER_MM).toFixed(2)} w ${path.join(" ")} S`);
  }

  /** One line of text, made smaller when it would leave its box. */
  text([x, y, height, width]: FieldBox, value: string, { size, font = "F1", align = "left" }: TextStyle): void {
    const room = width * PT_PER_MM;
    const natural = textWidthPt(font, size, value);
    const fitted = natural > room ? (size * room) / natural : size;
    const slack = room - Math.min(natural, room);
    const left = this.#x(x) + (align === "left" ? 0 : align === "right" ? slack : slack / 2);
    const baseline = this.#y(y + height / 2) - fitted * 0.35;
    this.#show(font, fitted, left, baseline, value, this.colours.text);
  }

  /** Text running up the page, centred on a point. */
  verticalText(xMm: number, yMm: number, size: number, value: string, colour: string): void {
    const x = this.#x(xMm) + size * 0.36;
    const y = this.#y(yMm) - textWidthPt("F2", size, value) / 2;
    this.ops.push(`${pdfColour(colour)} rg BT /F2 ${size} Tf 0 1 -1 0 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfWinAnsi(value)}) Tj ET`);
  }

  /** Wrapped text with working links, made smaller until its lines fit the height of the box. */
  paragraph([x, y, height, width]: FieldBox, spans: readonly Rsps3030TextSpan[], size: number): void {
    const lineHeight = size * 1.2;
    const maxLines = Math.max(1, Math.floor((height * PT_PER_MM + 0.5) / lineHeight));
    let fitted = size;
    let lines = wrapSpans(spans, fitted, width * PT_PER_MM);
    while (lines.length > maxLines && fitted > 4) {
      fitted -= 0.25;
      lines = wrapSpans(spans, fitted, width * PT_PER_MM);
    }
    lines.forEach((line, at) => {
      let left = this.#x(x);
      const baseline = this.#y(y) - fitted - at * lineHeight;
      for (const { text, href } of line) {
        const right = left + textWidthPt("F1", fitted, text);
        this.#show("F1", fitted, left, baseline, text, href ? this.colours.link : this.colours.text);
        if (href) this.links.push({ rect: [left, baseline - fitted * 0.25, right, baseline + fitted * 0.8], href });
        left = right;
      }
    });
  }

  #show(font: PdfFont, size: number, x: number, y: number, value: string, colour: string): void {
    this.ops.push(`${pdfColour(colour)} rg BT /${font} ${size.toFixed(2)} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdfWinAnsi(value)}) Tj ET`);
  }
}

function wrapSpans(spans: readonly Rsps3030TextSpan[], size: number, room: number): Rsps3030TextSpan[][] {
  const lines: Rsps3030TextSpan[][] = [[]];
  let used = 0;
  for (const { text, href } of spans) {
    for (const word of text.match(/\s*\S+|\s+$/g) ?? []) {
      let shown = word;
      if (used > 0 && used + textWidthPt("F1", size, word.trimEnd()) > room) {
        lines.push([]);
        used = 0;
        shown = word.trimStart();
      }
      const line = lines.at(-1)!;
      const last = line.at(-1);
      if (last && last.href === href) line[line.length - 1] = { ...last, text: last.text + shown };
      else line.push({ text: shown, ...(href ? { href } : {}) });
      used += textWidthPt("F1", size, shown);
    }
  }
  return lines;
}

/** Where the tables of §6.2.1, §6.6.1 and §6.7.1 put the columns to the right of the passenger. */
const COLUMN_BOXES: Readonly<Record<Rsps3030Format, readonly { readonly x: number; readonly width: number; readonly align: "centre" | "right" }[]>> = {
  D01: [{ x: 42, width: 15, align: "right" }],
  D10: [
    { x: 31, width: 10, align: "centre" },
    { x: 42, width: 8, align: "centre" },
    { x: 50, width: 7, align: "right" },
  ],
  D11: [
    { x: 31, width: 10, align: "centre" },
    { x: 41, width: 16, align: "right" },
  ],
};

const HEADER_HEIGHT_MM = 80;
const TICKET_DETAILS_HEIGHT_MM = 55;
const CONTACT_HEIGHT_MM = 20;

function drawHeaderBlock(page: PdfPage, { format, header, colours, specimen }: Rsps3030DisplayModel, symbol: AztecSymbol): void {
  page.rect([0, 0, HEADER_HEIGHT_MM, BLOCK_WIDTH_MM], { fill: colours.background, stroke: colours.border });
  if (specimen) {
    // Either side of the barcode, where it covers neither the symbol nor a field.
    for (const x of [6.5, 53.5]) page.verticalText(x, 19.5, 18, specimen, colours.specimen);
  }

  page.rect([13, 2, 35, 34], { fill: colours.barcodeBackground, stroke: colours.border });
  const module = 28 / symbol.size;
  page.ops.push(`${pdfColour(colours.barcode)} rg`);
  for (const { row, from, to } of aztecRuns(symbol)) {
    page.moduleRun([16 + from * module, 3 + row * module, module, (to - from) * module]);
  }
  page.text([13, 32, 5, 34], header.utn, { size: 10, align: "centre" });

  const scale = 7 / 36;
  for (const line of OPEN_GBR_MARK) {
    page.polyline(line.map(([x, y]) => [3 + x * scale, 40 + y * scale] as const), MARK_STROKE * scale);
  }
  page.text([15, 40, 5, 19], header.startDate, { size: 9.5, font: "F2" });
  page.text([35, 40, 5, 22], header.journeySummary, { size: 9.5, align: "right" });

  page.text([3, 48, 3, 25], header.origin.name, { size: 6, font: "F2" });
  page.text([32, 48, 3, 25], header.destination.name, { size: 6, font: "F2", align: "right" });
  page.text([3, 51, 9, 22], header.origin.crs, { size: 21, font: "F2" });
  page.text([35, 51, 9, 22], header.destination.crs, { size: 21, font: "F2", align: "right" });
  page.polyline([[26.5, 55.5], [33.3, 55.5]], 0.7);
  page.polyline([[30.9, 53], [33.5, 55.5], [30.9, 58]], 0.7);

  page.text([3, 62, 3, 15], header.ticketType.label, { size: 6, font: "F2" });
  page.text([50, 62, 3, 7], header.route.label, { size: 6, font: "F2", align: "right" });
  page.text([3, 65, 3, 30], header.ticketType.value, { size: 7 });
  page.text([35, 65, 3, 22], header.route.value, { size: 7, align: "right" });

  page.text([3, 70, 3, 28], header.status.label, { size: 6, font: "F2" });
  page.text([3, 73, 3, 28], header.status.value, { size: 7 });
  COLUMN_BOXES[format].forEach(({ x, width, align }, at) => {
    const column = header.columns[at]!;
    page.text([x, 70, 3, width], column.label, { size: 6, font: "F2", align });
    page.text([x, 73, 3, width], column.value, { size: 7, align });
  });
}

const itineraryHeightMm = (legs: number): number => 30 + 15 * (legs - 1);

function drawItineraryBlock(page: PdfPage, { heading, legs }: NonNullable<Rsps3030DisplayModel["itinerary"]>): void {
  page.rect([0, 0, itineraryHeightMm(legs.length), BLOCK_WIDTH_MM], { stroke: page.colours.border });
  page.text([3, 2, 3, 54], heading, { size: 7, font: "F2" });
  legs.forEach((leg, at) => {
    const top = 15 * at;
    page.text([3, 6 + top, 3, 7], leg.departureTime, { size: 7 });
    page.text([10, 6 + top, 3, 44], leg.tocName, { size: 7 });
    // One line each: Helvetica's "From" is wider than the box the table gives it in Calibri.
    page.text([3, 9 + top, 3, 54], `From ${leg.fromName}`, { size: 7 });
    page.text([3, 12 + top, 3, 54], `To ${leg.toName}`, { size: 7 });
    page.text([3, 15 + top, 3, 54], leg.seat, { size: 7 });
  });
}

function drawTicketDetailsBlock(page: PdfPage, { ticketDetails }: Rsps3030DisplayModel): void {
  page.rect([0, 0, TICKET_DETAILS_HEIGHT_MM, BLOCK_WIDTH_MM], { stroke: page.colours.border });
  page.text([3, 2, 3, 54], ticketDetails.heading, { size: 7, font: "F2" });
  if (ticketDetails.restriction) page.paragraph([3, 6, 7, 54], ticketDetails.restriction, 7);
  page.paragraph([3, 14, 7, 54], ticketDetails.compensation, 7);
  page.paragraph([3, 22, 7, 54], ticketDetails.conditions, 7);
  page.paragraph([3, 30, 10, 54], ticketDetails.refund, 7);
  ticketDetails.facts.forEach(({ label, value }, at) => {
    page.text([3, 40 + 4 * at - (at === 3 ? 0.5 : 0), 3, 54], `${label} ${value}`, { size: 7 });
  });
}

function drawContactBlock(page: PdfPage, { contact, notice }: Rsps3030DisplayModel): void {
  page.rect([0, 0, CONTACT_HEIGHT_MM, BLOCK_WIDTH_MM], { stroke: page.colours.border });
  page.text([3, 2, 3, 54], contact.name, { size: 7, font: "F2" });
  contact.lines.forEach((line, at) => page.paragraph([3, 6 + 4 * at, 3, 54], line, 7));
  if (notice) page.paragraph([3, 14, 5, 54], [{ text: "Signed with a ZZ test key. It will not open ticket barriers." }], 6);
}

/**
 * Generates a PDF 1.4 eTicket to RSPS3030 v05-02 §6: Header, Itinerary, Ticket Details and Contact
 * Information Blocks, 60 mm wide, at the positions and sizes its tables give for D01, D10 and D11.
 * Helvetica stands in for the licensed ATOC Rail Alphabet and Calibri fonts.
 */
export const renderRsps3030Pdf = heraFn("Rsps3030.renderPdf")(function* (
  input: Rsps3030RenderInput,
) {
  const { utn, ubi } = yield* validateRenderInput(input);
  const aztecSymbol = yield* encodeAztecMatrix(input.barcode, { minEcPercent: 23 });
  const model = buildRsps3030DisplayModel({ ...input, utn });
  const { notice: watermark, itinerary } = model;

  const bannerHeight = watermark ? 9 : 0;
  const headerTop = PAGE_MARGIN_MM + (watermark ? bannerHeight + BLOCK_GAP_MM : 0);
  const itineraryTop = headerTop + HEADER_HEIGHT_MM + BLOCK_GAP_MM;
  const firstPartEnd = itinerary ? itineraryTop + itineraryHeightMm(itinerary.legs.length) + BLOCK_GAP_MM : itineraryTop;
  const twoPages = (itinerary?.legs.length ?? 0) >= SECOND_PAGE_LEGS;
  const detailsTop = twoPages ? PAGE_MARGIN_MM : firstPartEnd;
  const contactTop = detailsTop + TICKET_DETAILS_HEIGHT_MM + BLOCK_GAP_MM;
  const end = contactTop + CONTACT_HEIGHT_MM + PAGE_MARGIN_MM;

  const front = new PdfPage(twoPages ? firstPartEnd + PAGE_MARGIN_MM - BLOCK_GAP_MM : end, model.colours);
  const back = twoPages ? new PdfPage(end, model.colours) : front;
  if (watermark) {
    front.block(PAGE_MARGIN_MM).rect([0, 0, bannerHeight, BLOCK_WIDTH_MM], { stroke: model.colours.text });
    watermark.split(" \u2014 ").forEach((line, at) => {
      front.text([2, 1 + 3.5 * at, 3.5, 56], line, { size: 8, font: "F2", align: "centre" });
    });
  }
  drawHeaderBlock(front.block(headerTop), model, aztecSymbol);
  if (itinerary) drawItineraryBlock(front.block(itineraryTop), itinerary);
  drawTicketDetailsBlock(back.block(detailsTop), model);
  drawContactBlock(back.block(contactTop), model);

  const bytes = assemblePdf(twoPages ? [front, back] : [front], {
    comment: `${watermark ?? "RSPS3030 eTicket"} (${utn})`,
    title: `RSPS3030 eTicket ${utn}`,
    subject: watermark ?? "National Rail eTicket",
  });
  return {
    bytes,
    byteLength: bytes.length,
    utn,
    ubi,
    aztecSymbol,
    watermark,
    fareDisplay: formatGbp(input.farePence),
  } satisfies Rsps3030PdfArtifact;
});

/** Writes the pages as a deterministic PDF 1.4 file with an exact byte-offset xref table. */
function assemblePdf(
  pages: readonly PdfPage[],
  info: { readonly comment: string; readonly title: string; readonly subject: string },
): Uint8Array {
  const bodies: (string | Uint8Array)[] = [];
  const add = (body: string | Uint8Array): number => bodies.push(body);
  const catalog = add("<< /Type /Catalog /Pages 2 0 R >>");
  const tree = add("");
  const [regular, bold] = ["Helvetica", "Helvetica-Bold"].map((name) =>
    add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`),
  );
  const documentInfo = add(
    `<< /Title (${escapePdfWinAnsi(info.title)}) /Subject (${escapePdfWinAnsi(info.subject)}) /Creator (Open GBR RSPS3030 Renderer) >>`,
  );
  const kids = pages.map((page) => {
    const stream = UTF8_ENCODER.encode(`${page.ops.join("\n")}\n`);
    const contents = add(
      concatBytes([UTF8_ENCODER.encode(`<< /Length ${stream.length} >>\nstream\n`), stream, UTF8_ENCODER.encode("endstream")]),
    );
    const annotations = page.links.map(({ rect, href }) =>
      add(
        `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${rect.map((n) => n.toFixed(2)).join(" ")}] /A << /S /URI /URI (${escapePdfWinAnsi(href)}) >> >>`,
      ),
    );
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${(PdfPage.widthMm * PT_PER_MM).toFixed(2)} ${(page.heightMm * PT_PER_MM).toFixed(2)}] ` +
        `/Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${contents} 0 R /Annots [${annotations.map((id) => `${id} 0 R`).join(" ")}] >>`,
    );
  });
  bodies[tree - 1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  const chunks: Uint8Array[] = [UTF8_ENCODER.encode(`%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n% ${info.comment}\n`)];
  let cursor = chunks[0]!.length;
  const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`];
  bodies.forEach((body, at) => {
    xref.push(`${String(cursor).padStart(10, "0")} 00000 n \n`);
    const object = concatBytes([
      UTF8_ENCODER.encode(`${at + 1} 0 obj\n`),
      typeof body === "string" ? UTF8_ENCODER.encode(body) : body,
      UTF8_ENCODER.encode("\nendobj\n"),
    ]);
    chunks.push(object);
    cursor += object.length;
  });
  chunks.push(
    UTF8_ENCODER.encode(
      `${xref.join("")}trailer\n<< /Size ${bodies.length + 1} /Root ${catalog} 0 R /Info ${documentInfo} 0 R >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

// ---------------------------------------------------------------------------
// 2. Apple Wallet `.pkpass` ZIP Builder & Verifier (RSPS3030 §4)
// ---------------------------------------------------------------------------

interface ZipFileSpec {
  readonly name: string;
  readonly data: Uint8Array;
}

/** Packs entries into a standard uncompressed (STORE) ZIP archive with IEEE CRC-32 checksums. */
function buildZipArchive(files: readonly ZipFileSpec[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = UTF8_ENCODER.encode(file.name);
    const checksum = crc32(file.data);

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    writeU32Le(lfh, 0, 0x04034b50); // signature
    writeU16Le(lfh, 4, 20); // version needed 2.0
    writeU16Le(lfh, 6, 0x0800); // UTF-8 filename flag
    writeU16Le(lfh, 8, 0); // method: STORE
    writeU16Le(lfh, 10, 0); // mod time
    writeU16Le(lfh, 12, 0x5d9d); // fixed deterministic DOS date (2026-12-29)
    writeU32Le(lfh, 14, checksum);
    writeU32Le(lfh, 18, file.data.length);
    writeU32Le(lfh, 22, file.data.length);
    writeU16Le(lfh, 26, nameBytes.length);
    writeU16Le(lfh, 28, 0);
    lfh.set(nameBytes, 30);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    writeU32Le(cdh, 0, 0x02014b50);
    writeU16Le(cdh, 4, 20); // version made by
    writeU16Le(cdh, 6, 20); // version needed
    writeU16Le(cdh, 8, 0x0800); // UTF-8 flag
    writeU16Le(cdh, 10, 0); // STORE
    writeU16Le(cdh, 12, 0);
    writeU16Le(cdh, 14, 0x5d9d);
    writeU32Le(cdh, 16, checksum);
    writeU32Le(cdh, 20, file.data.length);
    writeU32Le(cdh, 24, file.data.length);
    writeU16Le(cdh, 28, nameBytes.length);
    writeU16Le(cdh, 30, 0);
    writeU16Le(cdh, 32, 0);
    writeU16Le(cdh, 34, 0);
    writeU16Le(cdh, 36, 0);
    writeU32Le(cdh, 38, 0);
    writeU32Le(cdh, 42, offset);
    cdh.set(nameBytes, 46);

    localParts.push(lfh, file.data);
    centralParts.push(cdh);
    offset += lfh.length + file.data.length;
  }

  const centralDir = concatBytes(centralParts);
  const eocd = new Uint8Array(22);
  writeU32Le(eocd, 0, 0x06054b50);
  writeU16Le(eocd, 4, 0);
  writeU16Le(eocd, 6, 0);
  writeU16Le(eocd, 8, files.length);
  writeU16Le(eocd, 10, files.length);
  writeU32Le(eocd, 12, centralDir.length);
  writeU32Le(eocd, 16, offset);
  writeU16Le(eocd, 20, 0);

  return concatBytes([...localParts, centralDir, eocd]);
}

async function sha1HexLower(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", copy));
  return bytesToHexUpper(digest).toLowerCase();
}

async function sha256HexUpper(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  return bytesToHexUpper(digest);
}

/** A pass colour, which Apple writes as `rgb(r, g, b)`. */
const passColour = (hex: string): string => `rgb(${hexChannels(hex).join(", ")})`;

const plainText = (spans: readonly Rsps3030TextSpan[]): string => spans.map(({ text }) => text).join("");

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&#39;");

/** Links as Apple's `attributedValue` takes them. */
const linkedText = (spans: readonly Rsps3030TextSpan[]): string =>
  spans.map(({ text, href }) => (href ? `<a href='${escapeHtml(href)}'>${escapeHtml(text)}</a>` : escapeHtml(text))).join("");

const linkedField = (key: string, label: string, lines: readonly (readonly Rsps3030TextSpan[])[]): PkpassField => ({
  key,
  label,
  value: lines.map(plainText).join("\n"),
  attributedValue: lines.map(linkedText).join("\n"),
});

/** The back of the pass, in the order of the §4.2 examples: itinerary, Ticket Details, retailer. */
function passBackFields({ itinerary, ticketDetails, contact, notice }: Rsps3030DisplayModel): PkpassField[] {
  const { restriction, compensation, conditions, refund, facts } = ticketDetails;
  return [
    ...(itinerary
      ? [
          {
            key: "itinerary",
            label: itinerary.heading,
            value: itinerary.legs
              .map((leg) => `${`${leg.departureTime} ${leg.tocName}`.trim()}\nFrom ${leg.fromName}\nTo ${leg.toName}\n${leg.seat}`)
              .join("\n\n"),
          },
        ]
      : []),
    linkedField("ticketDetails", ticketDetails.heading, [
      ...(restriction ? [restriction, []] : []),
      compensation,
      [],
      conditions,
      refund,
      [],
      ...facts.map(({ label, value }) => [{ text: `${label} ${value}` }]),
    ]),
    linkedField("retailer", contact.heading, [[{ text: contact.name }], ...contact.lines]),
    ...(notice
      ? [{ key: "testNotice", label: "Test ticket", value: `${notice}. Signed with a ZZ test key. It will not open ticket barriers.` }]
      : []),
  ];
}

/**
 * Builds a standards-structured Apple Wallet `.pkpass` ZIP archive per RSPS3030 §4
 * (`boardingPass` / `PKTransitTypeTrain`, `PKBarcodeFormatAztec` with 233-char RSPS3001
 * message, deterministic PNG assets, WebCrypto SHA-1 `manifest.json`, unaccredited test
 * `signature` marker, and prominent `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`
 * watermarks on every unaccredited pass).
 */
export const buildRsps3030Pkpass = heraFn("Rsps3030.buildPkpass")(function* (
  input: Rsps3030RenderInput,
) {
  const { isAccredited, utn, ubi } = yield* validateRenderInput(input);
  const model = buildRsps3030DisplayModel({ ...input, utn });
  const { header, colours, notice: watermark } = model;

  const barcodeEntry = {
    format: "PKBarcodeFormatAztec" as const,
    message: input.barcode,
    messageEncoding: "iso-8859-1" as const,
    altText: utn,
  };
  const journey = `UK Rail eTicket ${header.origin.crs} to ${header.destination.crs}`;

  const passJson: Rsps3030PassJson = {
    formatVersion: 1,
    passTypeIdentifier: isAccredited
      ? "pass.uk.co.nationalrail.eticket"
      : "pass.org.open-gbr.test-unaccredited",
    serialNumber: utn,
    teamIdentifier: isAccredited ? "ACCREDITED" : "TEST000000",
    organizationName: isAccredited ? "Open GBR" : "Open GBR (TEST / UNACCREDITED ISSUER)",
    description: watermark ? `${watermark} · ${journey}` : journey,
    logoText: header.startDate,
    backgroundColor: passColour(colours.background),
    foregroundColor: passColour(colours.text),
    labelColor: passColour(colours.text),
    barcode: barcodeEntry,
    barcodes: [barcodeEntry],
    boardingPass: {
      transitType: "PKTransitTypeTrain",
      headerFields: [{ key: "journey", value: header.journeySummary }],
      primaryFields: [
        { key: "origin", label: header.origin.name, value: header.origin.crs },
        { key: "destination", label: header.destination.name, value: header.destination.crs },
      ],
      secondaryFields: [
        { key: "ticketType", ...header.ticketType },
        { key: "route", ...header.route },
      ],
      auxiliaryFields: [
        { key: "passenger", ...header.status },
        ...header.columns.map((column) => ({ key: column.label.toLowerCase().replaceAll(" ", "-"), ...column })),
      ],
      backFields: passBackFields(model),
    },
  };

  const passJsonBytes = UTF8_ENCODER.encode(`${JSON.stringify(passJson, null, 2)}\n`);
  const [assetPaper, assetInk] = [hexChannels(colours.background), hexChannels(colours.text)];
  const iconPng = buildMarkPng(29, assetPaper, assetInk);
  const icon2xPng = buildMarkPng(58, assetPaper, assetInk);
  const logoPng = buildMarkPng(29, assetPaper, assetInk);

  const hashedAssets: readonly ZipFileSpec[] = [
    { name: "pass.json", data: passJsonBytes },
    { name: "icon.png", data: iconPng },
    { name: "icon@2x.png", data: icon2xPng },
    { name: "logo.png", data: logoPng },
  ];

  const manifestObj = yield* Effect.tryPromise({
    try: async () => {
      const m: Record<string, string> = {};
      for (const asset of hashedAssets) {
        m[asset.name] = await sha1HexLower(asset.data);
      }
      return m;
    },
    catch: () =>
      new Rsps3001Error({
        reasonCode: "pkpass_hash_failed",
        detail: "Failed to compute WebCrypto SHA-1 hashes for .pkpass manifest.json",
      }),
  });

  const manifestBytes = UTF8_ENCODER.encode(`${JSON.stringify(manifestObj, null, 2)}\n`);
  const manifestSha256 = yield* Effect.tryPromise({
    try: () => sha256HexUpper(manifestBytes),
    catch: () =>
      new Rsps3001Error({
        reasonCode: "pkpass_hash_failed",
        detail: "Failed to compute SHA-256 digest of .pkpass manifest.json",
      }),
  });

  const signaturePayload = JSON.stringify(
    {
      unaccreditedTestSignature: !isAccredited,
      watermark: watermark ?? "ACCREDITED",
      utn,
      manifestSha256,
      note: "Reference unaccredited .pkpass signature placeholder — requires Apple Pass Type ID certificate for iOS Wallet import.",
    },
    null,
    2,
  );
  const signatureBytes = UTF8_ENCODER.encode(`${signaturePayload}\n`);

  const allFiles: readonly ZipFileSpec[] = [
    ...hashedAssets,
    { name: "manifest.json", data: manifestBytes },
    { name: "signature", data: signatureBytes },
  ];
  const bytes = buildZipArchive(allFiles);

  return {
    bytes,
    byteLength: bytes.length,
    utn,
    ubi,
    passJson,
    manifest: manifestObj,
    entryNames: allFiles.map((f) => f.name),
    watermark,
  } satisfies Rsps3030PkpassArtifact;
});

/**
 * Parses and verifies a `.pkpass` ZIP archive: checks ZIP signatures, CRC-32 per entry,
 * JSON integrity of `pass.json` and `manifest.json`, and WebCrypto SHA-1 hash matching for
 * every asset listed in `manifest.json`.
 */
export const inspectRsps3030Pkpass = heraFn("Rsps3030.inspectPkpass")(function* (
  zipBytes: Uint8Array,
) {
  if (zipBytes.length < 22) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_pkpass_zip",
      detail: "Archive too short to be a valid ZIP / .pkpass bundle",
    });
  }

  const entries: Record<string, Uint8Array> = {};
  let cursor = 0;
  let crcValid = true;

  while (cursor + 4 <= zipBytes.length && readU32Le(zipBytes, cursor) === 0x04034b50) {
    if (cursor + 30 > zipBytes.length) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_pkpass_zip",
        detail: "Truncated ZIP local file header",
      });
    }
    const method = readU16Le(zipBytes, cursor + 8);
    if (method !== 0) {
      return yield* new Rsps3001Error({
        reasonCode: "unsupported_zip_method",
        detail: `Only STORE (0) ZIP entries are supported by pure inspector, got method ${method}`,
      });
    }
    const expectedCrc = readU32Le(zipBytes, cursor + 14);
    const compSize = readU32Le(zipBytes, cursor + 18);
    const nameLen = readU16Le(zipBytes, cursor + 26);
    const extraLen = readU16Le(zipBytes, cursor + 28);
    const nameStart = cursor + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBytes.length) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_pkpass_zip",
        detail: "ZIP entry data extends beyond archive bounds",
      });
    }
    const name = UTF8_DECODER.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const data = zipBytes.subarray(dataStart, dataEnd);
    if (crc32(data) !== expectedCrc) {
      crcValid = false;
    }
    entries[name] = data;
    cursor = dataEnd;
  }

  const passBytes = entries["pass.json"];
  const manifestBytes = entries["manifest.json"];
  const sigBytes = entries["signature"];
  if (!passBytes || !manifestBytes || !sigBytes) {
    return yield* new Rsps3001Error({
      reasonCode: "incomplete_pkpass",
      detail: ".pkpass bundle must contain pass.json, manifest.json, and signature",
    });
  }

  let passJson: Rsps3030PassJson;
  let manifest: Record<string, string>;
  try {
    passJson = JSON.parse(UTF8_DECODER.decode(passBytes)) as Rsps3030PassJson;
    manifest = JSON.parse(UTF8_DECODER.decode(manifestBytes)) as Record<string, string>;
  } catch {
    return yield* new Rsps3001Error({
      reasonCode: "corrupt_pkpass_json",
      detail: "Failed to parse pass.json or manifest.json inside .pkpass bundle",
    });
  }

  const manifestValid = yield* Effect.tryPromise({
    try: async () => {
      const keys = Object.keys(manifest);
      if (keys.length === 0) return false;
      for (const key of keys) {
        const fileData = entries[key];
        if (!fileData) return false;
        const computed = await sha1HexLower(fileData);
        if (computed !== manifest[key]) return false;
      }
      return true;
    },
    catch: () =>
      new Rsps3001Error({
        reasonCode: "pkpass_hash_failed",
        detail: "Failed to verify SHA-1 digests in .pkpass manifest.json",
      }),
  });

  return {
    entries,
    passJson,
    manifest,
    manifestValid,
    crcValid,
    signatureText: UTF8_DECODER.decode(sigBytes),
  } satisfies InspectedPkpassArchive;
});
