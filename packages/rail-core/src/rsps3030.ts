/**
 * Pure zero-Node FOIA `RSPS3030` (v05-02) eTicket PDF 1.4 vector renderer and Apple Wallet
 * `.pkpass` ZIP bundle generator & verifier.
 *
 * Every unaccredited test artifact carries RSPS3030 Appendix B non-live pink/magenta styling
 * (`#FFC0CB` / `#FC3AE5`), PDF `SPECIMEN` header overlay clear of the barcode (RSPS3030 §2.2),
 * and the prominent `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermark.
 */

import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { encodeAztecMatrix, type AztecSymbol } from "./aztec.ts";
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
  readonly label: string;
  readonly value: string;
}

export interface Rsps3030PassJson {
  readonly formatVersion: 1;
  readonly passTypeIdentifier: string;
  readonly serialNumber: string;
  readonly teamIdentifier: string;
  readonly organizationName: string;
  readonly description: string;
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

/**
 * Synthesizes a valid deterministic RGB PNG (stored zlib blocks, genuine CRC-32 & Adler-32)
 * with zero Node dependencies for Apple Wallet `.pkpass` icon/logo assets.
 */
function buildSolidPng(width: number, height: number, rgb: readonly [number, number, number]): Uint8Array {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  ihdr.set(writeU32Be(width), 0);
  ihdr.set(writeU32Be(height), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Raw scanlines (filter byte 0 + width * 3 RGB bytes per row)
  const rowStride = 1 + width * 3;
  const raw = new Uint8Array(rowStride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowOff + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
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
// 1. RSPS3030 v05-02 PDF 1.4 Vector Renderer
// ---------------------------------------------------------------------------

/** Escapes text for a WinAnsi PDF string literal (mapping £ -> \243 and — -> \227). */
function escapePdfWinAnsi(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") out += "\\\\";
    else if (ch === "(") out += "\\(";
    else if (ch === ")") out += "\\)";
    else if (ch === "£") out += "\\243";
    else if (ch === "—") out += "\\227";
    else if (ch === "·") out += "\\267";
    else if (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126) out += ch;
    else out += " ";
  }
  return out;
}

function pdfText(font: string, size: number, x: number, y: number, text: string): string {
  return `BT ${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdfWinAnsi(text)}) Tj ET`;
}

/**
 * Generates a valid PDF 1.4 document (`Uint8Array`) formatted to the FOIA `RSPS3030` v05-02
 * §6 eTicket layout (Header Block with crisp vector ISO/IEC 24778 Aztec barcode, UTN, CRS
 * origin/destination, ticket type, route, class, fare in `formatGbp(Minted<Pence>)`, optional
 * Itinerary Block, Ticket Details Block, RSPS3030 §2.2 `SPECIMEN` overlay clear of barcode,
 * Appendix B `#FFC0CB` / `#FC3AE5` non-live colours, and prominent unaccredited watermark).
 */
export const renderRsps3030Pdf = heraFn("Rsps3030.renderPdf")(function* (
  input: Rsps3030RenderInput,
) {
  const { isAccredited, utn, ubi } = yield* validateRenderInput(input);
  const aztecSymbol = yield* encodeAztecMatrix(input.barcode, { minEcPercent: 23 });
  const fareDisplay = formatGbp(input.farePence);
  const watermark = isAccredited ? null : TEST_UNACCREDITED_WATERMARK_BANNER;

  // A4 page: 595 x 842 pt (origin bottom-left in PDF coordinate space)
  const pageW = 595;
  const pageH = 842;
  const cardX = 60;
  const cardW = 475;
  const headerTop = 780;
  const headerH = 340;
  const headerBottom = headerTop - headerH;

  const ops: string[] = [];

  // Top prominent unaccredited watermark banner (outside & clear of barcode)
  if (watermark) {
    ops.push("0.608 0.000 0.310 rg"); // deep magenta-crimson #9B004F
    ops.push(`${cardX} ${headerTop + 8} ${cardW} 28 re f`);
    ops.push("1 1 1 rg");
    ops.push(pdfText("/F2", 11, cardX + 58, headerTop + 18, watermark));
  }

  // RSPS3030 Header Block background (Appendix B: non-live #FFC0CB, live #FFF8F2)
  if (isAccredited) {
    ops.push("1.000 0.973 0.949 rg");
  } else {
    ops.push("1.000 0.753 0.796 rg"); // #FFC0CB
  }
  ops.push(`${cardX} ${headerBottom} ${cardW} ${headerH} re f`);

  // Header border (Appendix B: non-live #8C8C8C, live #000000)
  ops.push(isAccredited ? "0 0 0 RG" : "0.549 0.549 0.549 RG");
  ops.push("1.5 w");
  ops.push(`${cardX} ${headerBottom} ${cardW} ${headerH} re S`);

  // RSPS3030 §2.2 SPECIMEN overlay on Header Block (positioned clear of the Aztec barcode box)
  if (!isAccredited) {
    ops.push("0.549 0.549 0.549 rg");
    ops.push(pdfText("/F2", 20, cardX + 20, headerTop - 36, "SPECIMEN"));
    ops.push(pdfText("/F2", 20, cardX + cardW - 122, headerTop - 36, "SPECIMEN"));
  }

  // Barcode box (centred in upper Header Block, crisp white background)
  const quiet = 2;
  const modulePt = 2.6;
  const barcodeBoxSize = (aztecSymbol.size + quiet * 2) * modulePt;
  const barcodeBoxX = cardX + (cardW - barcodeBoxSize) / 2;
  const barcodeBoxY = headerTop - 22 - barcodeBoxSize;

  ops.push("1 1 1 rg");
  ops.push(`${barcodeBoxX.toFixed(2)} ${barcodeBoxY.toFixed(2)} ${barcodeBoxSize.toFixed(2)} ${barcodeBoxSize.toFixed(2)} re f`);
  ops.push(isAccredited ? "0 0 0 RG" : "0.549 0.549 0.549 RG");
  ops.push("1 w");
  ops.push(`${barcodeBoxX.toFixed(2)} ${barcodeBoxY.toFixed(2)} ${barcodeBoxSize.toFixed(2)} ${barcodeBoxSize.toFixed(2)} re S`);

  // Vector ISO/IEC 24778 Aztec dark modules (Appendix B footnote 6: #FC3AE5 magenta for test)
  ops.push(isAccredited ? "0 0 0 rg" : "0.988 0.227 0.898 rg");
  for (let r = 0; r < aztecSymbol.size; r++) {
    const row = aztecSymbol.matrix[r]!;
    const y = barcodeBoxY + barcodeBoxSize - (quiet + r + 1) * modulePt;
    for (let c = 0; c < aztecSymbol.size; c++) {
      if (row[c]) {
        const x = barcodeBoxX + (quiet + c) * modulePt;
        ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${modulePt.toFixed(2)} ${modulePt.toFixed(2)} re f`);
      }
    }
  }

  // Field E0020: UTN centred beneath barcode
  ops.push("0 0 0 rg");
  ops.push(pdfText("/F3", 12, cardX + cardW / 2 - 42, barcodeBoxY - 16, utn));

  // RSPS3030 Header Block journey & fare fields (E0040, E0001, E0002 -> E0003, ticket type, route, validity)
  const infoY = barcodeBoxY - 40;
  ops.push(pdfText("/F2", 10, cardX + 20, infoY, `VALID FROM: ${input.validFromDate}${input.departureTime ? ` ${input.departureTime}` : ""}`));
  ops.push(pdfText("/F2", 10, cardX + cardW - 150, infoY, `${input.originCrs.toUpperCase()} -> ${input.destinationCrs.toUpperCase()} (${input.couponType.toUpperCase()})`));

  ops.push(pdfText("/F1", 9, cardX + 20, infoY - 18, input.originName));
  ops.push(pdfText("/F1", 9, cardX + 260, infoY - 18, input.destinationName));

  ops.push(pdfText("/F2", 22, cardX + 20, infoY - 44, input.originCrs.toUpperCase()));
  ops.push(pdfText("/F2", 18, cardX + 210, infoY - 42, "-->"));
  ops.push(pdfText("/F2", 22, cardX + 260, infoY - 44, input.destinationCrs.toUpperCase()));

  ops.push(pdfText("/F1", 9, cardX + 20, infoY - 66, `TICKET TYPE: ${input.ticketTypeCode.toUpperCase()} - ${input.ticketTypeName}`));
  ops.push(pdfText("/F1", 9, cardX + 260, infoY - 66, `ROUTE: ${input.routeDescription}`));

  ops.push(
    pdfText(
      "/F2",
      10,
      cardX + 20,
      infoY - 84,
      `${input.passengerType.toUpperCase()} · ${input.travelClass.toUpperCase()} CLASS · ${fareDisplay}`,
    ),
  );
  ops.push(pdfText("/F1", 9, cardX + 260, infoY - 84, `VALID UNTIL: ${input.validUntilDate}`));

  // RSPS3030 Itinerary Block (if reservations/legs provided)
  let nextBlockTop = headerBottom - 16;
  const legs = input.itineraryLegs ?? [];
  if (legs.length > 0) {
    const itinH = 34 + legs.length * 24;
    const itinBottom = nextBlockTop - itinH;
    ops.push("1 1 1 rg");
    ops.push(`${cardX} ${itinBottom} ${cardW} ${itinH} re f`);
    ops.push("0.549 0.549 0.549 RG 1 w");
    ops.push(`${cardX} ${itinBottom} ${cardW} ${itinH} re S`);
    ops.push("0 0 0 rg");
    ops.push(pdfText("/F2", 10, cardX + 16, nextBlockTop - 18, "ITINERARY & SEAT RESERVATIONS"));
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]!;
      const ly = nextBlockTop - 36 - i * 22;
      const seatInfo = leg.coach || leg.seat ? ` · Coach ${leg.coach ?? "-"} Seat ${leg.seat ?? "-"}` : "";
      ops.push(
        pdfText(
          "/F1",
          9,
          cardX + 16,
          ly,
          `${leg.departureTime} ${leg.tocName}: ${leg.fromName} -> ${leg.toName}${seatInfo}`,
        ),
      );
    }
    nextBlockTop = itinBottom - 16;
  }

  // RSPS3030 Ticket Details Block
  const detailsH = 156;
  const detailsBottom = nextBlockTop - detailsH;
  ops.push("1 1 1 rg");
  ops.push(`${cardX} ${detailsBottom} ${cardW} ${detailsH} re f`);
  ops.push("0.549 0.549 0.549 RG 1 w");
  ops.push(`${cardX} ${detailsBottom} ${cardW} ${detailsH} re S`);
  ops.push("0 0 0 rg");
  ops.push(pdfText("/F2", 10, cardX + 16, nextBlockTop - 18, "TICKET DETAILS (RSPS3030 / RSPS3001 v03-00)"));
  ops.push(pdfText("/F1", 9, cardX + 16, nextBlockTop - 36, `Ticket Number (UTN): ${utn}   |   UBI: ${ubi}`));
  ops.push(pdfText("/F1", 9, cardX + 16, nextBlockTop - 52, `Origin NLC: ${input.originNlc}   |   Destination NLC: ${input.destinationNlc}   |   Fare Paid: ${fareDisplay}`));
  ops.push(
    pdfText(
      "/F1",
      9,
      cardX + 16,
      nextBlockTop - 68,
      `Restriction: ${input.restrictionCode ?? "None"}   |   Railcard: ${input.railcardLabel ?? "None"}   |   Purchase Ref: ${input.purchaseReference ?? "N/A"}`,
    ),
  );
  ops.push(
    pdfText(
      "/F1",
      8.5,
      cardX + 16,
      nextBlockTop - 86,
      `Aztec Symbol: ISO/IEC 24778 Full ${aztecSymbol.layers}L (${aztecSymbol.size}x${aztecSymbol.size}), ${aztecSymbol.ecPercent}% RS EC, ${input.barcode.length} chars`,
    ),
  );
  if (watermark) {
    ops.push("0.608 0.000 0.310 rg");
    ops.push(pdfText("/F2", 10, cardX + 16, nextBlockTop - 112, watermark));
    ops.push(
      pdfText(
        "/F1",
        8.5,
        cardX + 16,
        nextBlockTop - 128,
        "Issued with unaccredited ZZ test key. Will NOT open National Rail barriers.",
      ),
    );
  }

  const streamStr = `${ops.join("\n")}\n`;
  const streamBytes = UTF8_ENCODER.encode(streamStr);

  // Assemble deterministic PDF 1.4 binary with exact byte-offset xref table
  const headerComment = UTF8_ENCODER.encode(
    `%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n% ${watermark ?? "RSPS3030 eTicket"} (${utn})\n`,
  );

  const objects: Uint8Array[] = [
    UTF8_ENCODER.encode("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"),
    UTF8_ENCODER.encode("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
    UTF8_ENCODER.encode(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>\nendobj\n`,
    ),
    UTF8_ENCODER.encode(
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
    ),
    UTF8_ENCODER.encode(
      "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    ),
    UTF8_ENCODER.encode(
      "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    ),
    concatBytes([
      UTF8_ENCODER.encode(`7 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`),
      streamBytes,
      UTF8_ENCODER.encode("endstream\nendobj\n"),
    ]),
    UTF8_ENCODER.encode(
      `8 0 obj\n<< /Title (${escapePdfWinAnsi(`RSPS3030 eTicket ${utn}`)}) /Subject (${escapePdfWinAnsi(watermark ?? "National Rail eTicket")}) /Creator (Open GBR RSPS3030 Renderer) >>\nendobj\n`,
    ),
  ];

  const chunks: Uint8Array[] = [headerComment];
  const offsets: number[] = [0];
  let cursor = headerComment.length;
  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += obj.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`);
  }
  const trailer =
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 8 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(UTF8_ENCODER.encode(xrefLines.join("") + trailer));

  const bytes = concatBytes(chunks);
  return {
    bytes,
    byteLength: bytes.length,
    utn,
    ubi,
    aztecSymbol,
    watermark,
    fareDisplay,
  } satisfies Rsps3030PdfArtifact;
});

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
  const fareDisplay = formatGbp(input.farePence);
  const watermark = isAccredited ? null : TEST_UNACCREDITED_WATERMARK_BANNER;

  const barcodeEntry = {
    format: "PKBarcodeFormatAztec" as const,
    message: input.barcode,
    messageEncoding: "iso-8859-1" as const,
    altText: watermark ? `${utn} · ${watermark}` : utn,
  };

  const backFields: PkpassField[] = [
    ...(watermark
      ? [
          {
            key: "unaccreditedWarning",
            label: "ISSUER STATUS",
            value: `${watermark}. Signed with unaccredited ZZ test key; will NOT open National Rail barriers.`,
          },
        ]
      : []),
    { key: "utn", label: "Unique eTicket Number (UTN)", value: utn },
    { key: "ubi", label: "Unique Barcode ID (UBI)", value: ubi },
    { key: "nlcPair", label: "NLC Origin -> Destination", value: `${input.originNlc} -> ${input.destinationNlc}` },
    { key: "restriction", label: "Restriction Code", value: input.restrictionCode ?? "None" },
    { key: "railcard", label: "Railcard / Discount", value: input.railcardLabel ?? "None" },
    { key: "purchaseRef", label: "Purchase Reference", value: input.purchaseReference ?? "N/A" },
  ];

  const legs = input.itineraryLegs ?? [];
  if (legs.length > 0) {
    backFields.push({
      key: "reservations",
      label: "Seat Reservations",
      value: legs
        .map(
          (l) =>
            `${l.departureTime} ${l.tocName} ${l.fromName}->${l.toName}` +
            (l.coach || l.seat ? ` (Coach ${l.coach ?? "-"} Seat ${l.seat ?? "-"})` : ""),
        )
        .join("; "),
    });
  }

  const passJson: Rsps3030PassJson = {
    formatVersion: 1,
    passTypeIdentifier: isAccredited
      ? "pass.uk.co.nationalrail.eticket"
      : "pass.org.open-gbr.test-unaccredited",
    serialNumber: utn,
    teamIdentifier: isAccredited ? "ACCREDITED" : "TEST000000",
    organizationName: isAccredited ? "Open GBR" : "Open GBR (TEST / UNACCREDITED ISSUER)",
    description: watermark
      ? `${watermark} · UK Rail eTicket ${input.originCrs.toUpperCase()} to ${input.destinationCrs.toUpperCase()}`
      : `UK Rail eTicket ${input.originCrs.toUpperCase()} to ${input.destinationCrs.toUpperCase()}`,
    backgroundColor: isAccredited ? "rgb(255, 248, 242)" : "rgb(255, 192, 203)",
    foregroundColor: "rgb(0, 0, 0)",
    labelColor: isAccredited ? "rgb(0, 0, 0)" : "rgb(140, 140, 140)",
    barcode: barcodeEntry,
    barcodes: [barcodeEntry],
    boardingPass: {
      transitType: "PKTransitTypeTrain",
      headerFields: [
        ...(watermark
          ? [{ key: "specimen", label: "TEST PASS", value: "UNACCREDITED" }]
          : []),
        {
          key: "travelDate",
          label: "VALID FROM",
          value: `${input.validFromDate}${input.departureTime ? ` ${input.departureTime}` : ""}`,
        },
      ],
      primaryFields: [
        { key: "origin", label: input.originName, value: input.originCrs.toUpperCase() },
        { key: "destination", label: input.destinationName, value: input.destinationCrs.toUpperCase() },
      ],
      secondaryFields: [
        { key: "ticketType", label: "TICKET", value: `${input.ticketTypeCode.toUpperCase()} ${input.ticketTypeName}` },
        { key: "class", label: "CLASS", value: input.travelClass === "first" ? "FIRST" : "STANDARD" },
        { key: "fare", label: "PRICE", value: fareDisplay },
      ],
      auxiliaryFields: [
        ...(watermark
          ? [{ key: "watermark", label: "NOTICE", value: watermark }]
          : []),
        { key: "route", label: "ROUTE", value: input.routeDescription },
        { key: "validUntil", label: "VALID UNTIL", value: input.validUntilDate },
        { key: "passenger", label: "PASSENGER", value: input.passengerType.toUpperCase() },
      ],
      backFields,
    },
  };

  const passJsonBytes = UTF8_ENCODER.encode(`${JSON.stringify(passJson, null, 2)}\n`);
  const assetRgb: readonly [number, number, number] = isAccredited ? [255, 248, 242] : [255, 192, 203];
  const iconPng = buildSolidPng(29, 29, assetRgb);
  const icon2xPng = buildSolidPng(58, 58, assetRgb);
  const logoPng = buildSolidPng(60, 24, isAccredited ? [0, 0, 0] : [155, 0, 79]);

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
