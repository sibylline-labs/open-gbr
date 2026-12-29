/**
 * Pure zero-Node FOIA RSPS3001 v03-00 Type 06 eTicket bitfield packer, decoder,
 * tamper verifier, and deterministic Aztec-style 2D bullseye matrix renderer.
 *
 * Strictly watermarked `TEST / UNACCREDITED ISSUER` (`ZZ` issuing system ID).
 * NEVER valid at National Rail station barriers.
 */

import {
  buildTestRsps3001Header,
  formatGbp,
  TEST_ISSUING_SYSTEM_ID,
  type CouponType,
  type Pence,
} from "@open-gbr/rail-core";

export type TravelClass = "standard" | "first";

export interface Rsps3001TicketInput {
  readonly sequence9: string;
  readonly originNlc: string;
  readonly destinationNlc: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly travelClass: TravelClass;
  readonly couponType: CouponType;
  readonly farePence: Pence;
  readonly validDaysSinceEpoch: number;
}

export interface DecodedBitfieldRow {
  readonly bitRange: string;
  readonly field: string;
  readonly rawHex: string;
  readonly decoded: string;
  readonly specRef: string;
  readonly tampered: boolean;
}

export interface EncodedRsps3001Ticket {
  readonly utn: string;
  readonly issuingSystemId: string;
  readonly watermark: string;
  readonly payloadHex: string;
  readonly macHex: string;
  readonly expectedMacHex: string;
  readonly valid: boolean;
  readonly rejectionReasons: readonly string[];
  readonly fields: readonly DecodedBitfieldRow[];
  readonly matrixSize: number;
  readonly matrix: readonly (readonly boolean[])[];
}

const LIVE_TOC_ISSUERS = new Set(["GW", "LN", "VT", "SW", "SE", "XC", "SR", "AW", "EM", "NT", "TP", "GR"]);

const COUPON_CODE: Readonly<Record<CouponType, number>> = {
  single: 0x01,
  season: 0x02,
  outward: 0x03,
  return: 0x04,
};

const COUPON_FROM_CODE: Readonly<Record<number, CouponType>> = {
  1: "single",
  2: "season",
  3: "outward",
  4: "return",
};

/** Deterministic pure-JS 64-bit keyed FNV-1a test MAC (unaccredited reference signer). */
function computeTestMacHex(payloadBytes: readonly number[]): string {
  const key = "OPEN-GBR-UNACCREDITED-TEST-KEY-ZZ-V03";
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    h1 = Math.imul(h1 ^ key.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (key.charCodeAt(i) + i), 0x85ebca6b) >>> 0;
  }
  for (let i = 0; i < payloadBytes.length; i++) {
    const b = payloadBytes[i]!;
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((b + i * 17) & 0xff), 0xc2b2ae35) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`.toUpperCase();
}

function bytesToHex(bytes: readonly number[]): string {
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function asciiBytes(str: string, length: number): number[] {
  const padded = str.toUpperCase().slice(0, length).padEnd(length, "0");
  const out: number[] = [];
  for (let i = 0; i < length; i++) {
    out.push(padded.charCodeAt(i) & 0xff);
  }
  return out;
}

/**
 * Generates a deterministic 27×27 Aztec-style 2D bullseye matrix:
 * - Concentric square finder rings at the center (9×9)
 * - 4 corner orientation markers
 * - Deterministic bit-mapped payload + MAC cells around the bullseye
 */
export function buildAztecMatrix(payloadHex: string, macHex: string): readonly (readonly boolean[])[] {
  const size = 27;
  const center = 13;
  const grid: boolean[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => false));

  // Build bitstream from hex payload + mac
  const combined = `${payloadHex}${macHex}`;
  const bits: boolean[] = [];
  for (let i = 0; i < combined.length; i++) {
    const nibble = Number.parseInt(combined[i]!, 16) || 0;
    bits.push((nibble & 8) !== 0, (nibble & 4) !== 0, (nibble & 2) !== 0, (nibble & 1) !== 0);
  }

  let bitCursor = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const dr = Math.abs(r - center);
      const dc = Math.abs(c - center);
      const ring = Math.max(dr, dc);

      if (ring <= 4) {
        // Aztec concentric finder pattern (even rings dark, odd rings light)
        grid[r]![c] = ring % 2 === 0;
      } else if (ring === 5) {
        // Mode message & orientation corners
        const isTopLeft = r === center - 5 && c === center - 5;
        const isTopRight = r === center - 5 && c === center + 5;
        const isBottomRight = r === center + 5 && c === center + 5;
        grid[r]![c] = isTopLeft || isTopRight || isBottomRight || ((r + c) % 3 === 0);
      } else {
        const bit = bits[bitCursor % bits.length] ?? false;
        const mask = ((r * 3 + c * 5) & 1) === 0;
        grid[r]![c] = bit !== mask;
        bitCursor++;
      }
    }
  }
  return grid;
}

export interface TamperMutation {
  readonly escalateClassToFirst?: boolean;
  readonly forgeLiveTocIssuer?: string;
  readonly mutateDestinationNlc?: string;
}

export function encodeAndInspectRsps3001(
  input: Rsps3001TicketInput,
  tamper?: TamperMutation,
): EncodedRsps3001Ticket {
  const cleanSeq = input.sequence9.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(9, "0").slice(0, 9);
  const header = buildTestRsps3001Header({
    sequence9: cleanSeq,
    couponType: input.couponType,
  });

  const originNlc = input.originNlc.replace(/[^0-9A-Z]/gi, "").padEnd(4, "0").slice(0, 4).toUpperCase();
  const destNlc = input.destinationNlc.replace(/[^0-9A-Z]/gi, "").padEnd(4, "0").slice(0, 4).toUpperCase();
  const fareInt = Math.max(0, Math.min(0xffffff, Math.trunc(input.farePence)));
  const daysInt = Math.max(0, Math.min(0xffff, Math.trunc(input.validDaysSinceEpoch)));
  const classByte = input.travelClass === "first" ? 0x01 : 0x02;
  const couponByte = COUPON_CODE[input.couponType];
  const flagsByte = 0x80; // bit 7 = TEST / UNACCREDITED watermark flag

  // Pack deterministic 28-byte RSPS3001 Type 06 core payload
  const cleanBytes: number[] = [
    0x06, // [0] Barcode format 06
    0x03, // [1] Version 03-00
    ...asciiBytes(header.issuingSystemId, 2), // [2..3] IssuingSystemID ("ZZ")
    ...asciiBytes(cleanSeq, 9), // [4..12] 9-char UTN sequence
    ...asciiBytes(originNlc, 4), // [13..16] Origin NLC
    ...asciiBytes(destNlc, 4), // [17..20] Destination NLC
    classByte, // [21] Class (1=First, 2=Standard)
    couponByte, // [22] Coupon type
    (fareInt >> 16) & 0xff, // [23..25] 24-bit integer pence fare
    (fareInt >> 8) & 0xff,
    fareInt & 0xff,
    (daysInt >> 8) & 0xff, // [26..27] Validity days since 1997-01-01
    daysInt & 0xff,
    flagsByte, // [28] Watermark / test flag
  ];

  const originalMacHex = computeTestMacHex(cleanBytes);

  // Apply optional post-signing tampering directly to raw bytes (leaving MAC untouched!)
  const wireBytes = [...cleanBytes];
  let issuerTampered = false;
  let classTampered = false;
  let destTampered = false;

  if (tamper?.forgeLiveTocIssuer) {
    const forged = asciiBytes(tamper.forgeLiveTocIssuer, 2);
    wireBytes[2] = forged[0]!;
    wireBytes[3] = forged[1]!;
    wireBytes[28] = 0x00; // Attacker strips TEST watermark bit
    issuerTampered = true;
  }
  if (tamper?.escalateClassToFirst) {
    wireBytes[21] = 0x01;
    classTampered = true;
  }
  if (tamper?.mutateDestinationNlc) {
    const forgedDest = asciiBytes(tamper.mutateDestinationNlc, 4);
    wireBytes[17] = forgedDest[0]!;
    wireBytes[18] = forgedDest[1]!;
    wireBytes[19] = forgedDest[2]!;
    wireBytes[20] = forgedDest[3]!;
    destTampered = true;
  }

  // Decode wire bytes back independently (barrier verifier side)
  const decodedIssuer = String.fromCharCode(wireBytes[2]!, wireBytes[3]!);
  const decodedSeq = String.fromCharCode(...wireBytes.slice(4, 13));
  const decodedOriginNlc = String.fromCharCode(...wireBytes.slice(13, 17));
  const decodedDestNlc = String.fromCharCode(...wireBytes.slice(17, 21));
  const decodedClass = wireBytes[21] === 0x01 ? "First (1)" : "Standard (2)";
  const decodedCoupon = COUPON_FROM_CODE[wireBytes[22]!] ?? "single";
  const decodedFarePence = (((wireBytes[23]! << 16) | (wireBytes[24]! << 8) | wireBytes[25]!) >>> 0) as Pence;
  const decodedDays = ((wireBytes[26]! << 8) | wireBytes[27]!) >>> 0;
  const watermarkBitSet = (wireBytes[28]! & 0x80) !== 0;

  const expectedMacHex = computeTestMacHex(wireBytes);
  const rejectionReasons: string[] = [];

  if (expectedMacHex !== originalMacHex) {
    rejectionReasons.push("rsps3001_mac_mismatch: payload bytes modified after signing");
  }
  if (decodedIssuer !== TEST_ISSUING_SYSTEM_ID || LIVE_TOC_ISSUERS.has(decodedIssuer)) {
    rejectionReasons.push(
      `rsps3001_live_toc_impersonation: IssuingSystemID "${decodedIssuer}" forbidden (test issuer must be "ZZ")`,
    );
  }
  if (!watermarkBitSet) {
    rejectionReasons.push("rsps3001_watermark_stripped: bit 224 TEST / UNACCREDITED flag missing");
  }

  const fields: DecodedBitfieldRow[] = [
    {
      bitRange: "0..15",
      field: "Format & Spec Version",
      rawHex: bytesToHex(wireBytes.slice(0, 2)),
      decoded: "Type 06 · RSPS3001 v03-00",
      specRef: "§4.2 Header",
      tampered: false,
    },
    {
      bitRange: "16..31",
      field: "IssuingSystemID",
      rawHex: bytesToHex(wireBytes.slice(2, 4)),
      decoded: `${decodedIssuer} (${decodedIssuer === "ZZ" ? "TEST / UNACCREDITED" : "FORGED LIVE TOC"})`,
      specRef: "§4.3 UTN Prefix",
      tampered: issuerTampered,
    },
    {
      bitRange: "32..103",
      field: "UTN Sequence (9-char)",
      rawHex: bytesToHex(wireBytes.slice(4, 13)),
      decoded: `${decodedIssuer}${decodedSeq}`,
      specRef: "§4.3 11-char UTN",
      tampered: false,
    },
    {
      bitRange: "104..135",
      field: "Origin NLC",
      rawHex: bytesToHex(wireBytes.slice(13, 17)),
      decoded: `${decodedOriginNlc} (${input.originCrs})`,
      specRef: "§5.1 Location",
      tampered: false,
    },
    {
      bitRange: "136..167",
      field: "Destination NLC",
      rawHex: bytesToHex(wireBytes.slice(17, 21)),
      decoded: `${decodedDestNlc} (${destTampered ? "MUTATED" : input.destinationCrs})`,
      specRef: "§5.2 Location",
      tampered: destTampered,
    },
    {
      bitRange: "168..175",
      field: "Travel Class",
      rawHex: bytesToHex(wireBytes.slice(21, 22)),
      decoded: decodedClass,
      specRef: "§5.4 Class Bit",
      tampered: classTampered,
    },
    {
      bitRange: "176..183",
      field: "Coupon Type",
      rawHex: bytesToHex(wireBytes.slice(22, 23)),
      decoded: decodedCoupon,
      specRef: "§5.5 Coupon",
      tampered: false,
    },
    {
      bitRange: "184..207",
      field: "Fare (Minted<Pence>)",
      rawHex: bytesToHex(wireBytes.slice(23, 26)),
      decoded: `${formatGbp(decodedFarePence)} (${decodedFarePence}p)`,
      specRef: "§5.8 Integer Minor Units",
      tampered: false,
    },
    {
      bitRange: "208..223",
      field: "Validity Days (Epoch 1997)",
      rawHex: bytesToHex(wireBytes.slice(26, 28)),
      decoded: `Day +${decodedDays}`,
      specRef: "§5.9 Validity",
      tampered: false,
    },
    {
      bitRange: "224..231",
      field: "Unaccredited Watermark Flag",
      rawHex: bytesToHex(wireBytes.slice(28, 29)),
      decoded: watermarkBitSet ? header.unaccreditedTestWatermark : "MISSING (INVALID)",
      specRef: "Open GBR Safety Bit",
      tampered: !watermarkBitSet,
    },
    {
      bitRange: "232..295",
      field: "Test Signature Trailer (64-bit MAC)",
      rawHex: originalMacHex,
      decoded:
        expectedMacHex === originalMacHex
          ? "Verified (test key)"
          : `MISMATCH (expected ${expectedMacHex.slice(0, 8)}...)`,
      specRef: "§6 Signature",
      tampered: expectedMacHex !== originalMacHex,
    },
  ];

  const payloadHex = bytesToHex(wireBytes);
  const matrix = buildAztecMatrix(payloadHex, originalMacHex);

  return {
    utn: `${decodedIssuer}${decodedSeq}`,
    issuingSystemId: decodedIssuer,
    watermark: watermarkBitSet ? header.unaccreditedTestWatermark : "STRIPPED",
    payloadHex,
    macHex: originalMacHex,
    expectedMacHex,
    valid: rejectionReasons.length === 0,
    rejectionReasons,
    fields,
    matrixSize: matrix.length,
    matrix,
  };
}
