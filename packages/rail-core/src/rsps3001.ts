/**
 * FOIA RSPS3001 (v03-00, Jun 2026) Type 06 Aztec eTicket bit-packer, Appendix C UTN
 * calculator, Appendix D Base26 codec, Appendix E 6-bit codec, pluggable `RspSigningPort`,
 * `RspTestSigner` (mandatory `ZZ` IssuingSystemID), encoder, and verifier/decoder.
 *
 * Pure zero-Node ES2023 + WebCrypto implementation — identical in Bun, Cloudflare Workers,
 * and browsers. Unaccredited test barcodes are NEVER valid at National Rail barriers.
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { formatGbp, mintMintedPence, type Minted, type Pence } from "./money.ts";

// ---------------------------------------------------------------------------
// Backwards-Compatible Public Constants & Header Builder
// ---------------------------------------------------------------------------

export const TEST_ISSUING_SYSTEM_ID = "ZZ" as const;

export const TEST_UNACCREDITED_WATERMARK_SHORT = "TEST / UNACCREDITED ISSUER" as const;

export const TEST_UNACCREDITED_WATERMARK_BANNER =
  "TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL" as const;

export const RSPS3001_SPEC_VERSION = "03-00" as const;
export const RSPS3001_HEADER_LENGTH = 15 as const;
export const RSPS3001_BASE26_PAYLOAD_LENGTH = 218 as const;
export const RSPS3001_BARCODE_LENGTH = 233 as const;
export const RSPS3001_MAX_PRACTICAL_BARCODE_LENGTH = 300 as const;
export const RSPS3001_RAW_DATA_BYTES = 108 as const;
export const RSPS3001_SEAL_BYTES = 8 as const;
export const RSPS3001_CLEARTEXT_BYTES = 116 as const;
export const RSPS3001_RSA_BLOCK_BYTES = 128 as const;
export const RSPS3001_EPOCH_DATE = "1997-01-01" as const;

/**
 * Known live UK Train Operating Company & RSP IssuingSystemID codes.
 * Unaccredited test barcodes MUST use `TEST_ISSUING_SYSTEM_ID` (`"ZZ"`).
 */
export const LIVE_TOC_ISSUING_SYSTEM_IDS: ReadonlySet<string> = new Set([
  "AW",
  "CC",
  "CH",
  "EM",
  "GN",
  "GR",
  "GW",
  "GX",
  "HX",
  "IL",
  "LE",
  "LM",
  "LN",
  "LO",
  "ME",
  "MS",
  "NT",
  "SE",
  "SN",
  "SR",
  "SW",
  "TL",
  "TP",
  "VT",
  "XC",
  "XR",
]);

export type CouponType = "single" | "season" | "outward" | "return";

export interface Rsps3001Header {
  readonly barcodeType: "06";
  readonly utn: string;
  readonly issuingSystemId: string;
  readonly couponType: CouponType;
  readonly unaccreditedTestWatermark: "TEST / UNACCREDITED ISSUER";
}

const UTN_SEQ_RE = /^[A-Z0-9]{9}$/;
const ISSUER_ID_RE = /^[A-Z0-9]{2}$/;
const BASE26_RE = /^[A-Z]+$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HHMM_RE = /^(\d{2}):(\d{2})$/;
const NLC_RE = /^[A-Z0-9]{4}$/;
const TICKET_CODE_RE = /^[A-Z0-9 ]{1,3}$/;
const RSID_RE = /^([A-Z0-9]{2})(\d{4})$/;

const RSPS3001_EPOCH_UTC_MS = Date.UTC(1997, 0, 1);
const MS_PER_DAY = 86_400_000;

/** Preserved backwards-compatible helper for constructing a watermarked `ZZ` header. */
export function buildTestRsps3001Header(input: {
  readonly sequence9: string;
  readonly couponType: CouponType;
}): Rsps3001Header {
  const seq = input.sequence9.toUpperCase();
  if (!UTN_SEQ_RE.test(seq)) {
    throw new RangeError("RSPS3001 UTN sequence must be exactly 9 alphanumeric characters");
  }
  return {
    barcodeType: "06",
    utn: `${TEST_ISSUING_SYSTEM_ID}${seq}`,
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    couponType: input.couponType,
    unaccreditedTestWatermark: TEST_UNACCREDITED_WATERMARK_SHORT,
  };
}

// ---------------------------------------------------------------------------
// Typed RFC 7807 Error Contract
// ---------------------------------------------------------------------------

export class Rsps3001Error extends HeraError.define("Rsps3001Error", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Invalid RSPS3001 Type 06 barcode or signing operation",
  fields: {
    reasonCode: Schema.String,
    detail: Schema.String,
  },
}) {}

// ---------------------------------------------------------------------------
// RSPS3001 v03-00 Data Types
// ---------------------------------------------------------------------------

export type Rsps3001TravelClass = "first" | "standard";
export type Rsps3001PassengerType = "adult" | "child";
export type Rsps3001DepartTimeFlag = "none" | "on_or_after" | "specific" | "suggested";

export interface Rsps3001Reservation {
  /** 2-char TOC/service prefix + 4-digit service number (e.g. `GR1234`, `GW0415`). */
  readonly retailServiceId: string;
  /** Single 6-bit uppercase coach letter/digit (e.g. `C`, `*`). */
  readonly coach: string;
  /** Optional single 6-bit uppercase seat letter (e.g. `A`); blank when unallocated. */
  readonly seatLetter?: string;
  /** 7-bit seat number (`0..127`). */
  readonly seatNumber: number;
}

export interface Rsps3001PurchaseDetails {
  /** Days since 1997-01-01 (`0..16383`, 14 bits). */
  readonly purchaseDateDays: number;
  /** Minutes past midnight (`0..1439`, 11 bits). */
  readonly purchaseTimeMinutes: number;
  /** Exact integer fare in minor units (`Minted<Pence>`, 21 bits, max `2_097_151` = £20,971.51). */
  readonly purchasePricePence: Minted<Pence>;
  /** 1-bit DiscountedFlag (bit 436). */
  readonly discounted?: boolean;
  /** 2-char ValidityCode (bits 437..448, 6-bit). */
  readonly validityCode?: string;
  /** 8-char PurchaseReferenceCode (bits 449..496, 6-bit). */
  readonly purchaseReferenceCode?: string;
  /** 9-bit NumberOfDaysValid (`0..511`, bits 497..505). */
  readonly daysValid: number;
  /** 3-bit NumberOfAdditionalAdults (`0..7`, bits 506..508). */
  readonly additionalAdults?: number;
  /** 3-bit NumberOfAdditionalChildren (`0..7`, bits 509..511). */
  readonly additionalChildren?: number;
}

export interface Rsps3001Type06Payload {
  /** Bit 0: RSP Mandatory Manual Check. */
  readonly mandatoryManualCheck?: boolean;
  /** Bit 1: RSP Multiple Supplements Applies. */
  readonly multipleSupplements?: boolean;
  /** Bit 2: RSP On Paper or Screen (1 = electronic/screen & paper). */
  readonly onPaperOrScreen?: boolean;
  /** Bits 3..4: Static / Dynamic barcode indicator (`0..3`, default `1`). */
  readonly staticDynamicIndicator?: number;
  /** Bit 5: RSP NonRevenue / Unload Coupon. */
  readonly nonRevenue?: boolean;
  /** Bit 6: RSP RFU. */
  readonly rfuFlag?: boolean;
  /** Bit 7: RSP HasDiscountCardNumber. */
  readonly hasDiscountCardNumber?: boolean;
  /** Bits 8..61: 9-char IssuingSystemUniqueETicketNumber (6-bit). */
  readonly utnSequence9: string;
  /** Bits 62..67: 1-char Checksum / RFU (default `"0"`). */
  readonly checksum?: string;
  /** Bits 68..71: 4-bit VersionNumber (`0..15`, default `0`). */
  readonly versionNumber?: number;
  /** Bit 72: Class (`"first"` = 0, `"standard"` = 1). */
  readonly travelClass: Rsps3001TravelClass;
  /** Bits 73..90: 3-char LENNON Ticket Type (`LTOT`, 6-bit). */
  readonly lennonTicketType: string;
  /** Bits 91..108: 3-char Fare Ticket Type (`FTOT`, e.g. `SOR`, `SVR`, `ADV`, 6-bit). */
  readonly fareTicketType: string;
  /** Bits 109..132: 4-char Origin NLC (6-bit, e.g. `1072` Paddington). */
  readonly originNlc: string;
  /** Bits 133..156: 4-char Destination NLC (6-bit, e.g. `3087` Cardiff Central). */
  readonly destinationNlc: string;
  /** Bits 157..180: 4-char Selling NLC (6-bit). */
  readonly sellingNlc: string;
  /** Bit 181: AdultChildFlag (`"adult"` = 0, `"child"` = 1). */
  readonly passengerType: Rsps3001PassengerType;
  /** Bits 182..183: CouponType (`0=single, 1=season, 2=outward, 3=return`). */
  readonly couponType: CouponType;
  /** Bits 184..193: 10-bit DiscountStatusCode / Railcard status (`0..1023`, 0 = full fare). */
  readonly discountStatusCode: number;
  /** Bits 194..210: 17-bit RouteCode (`0..99999`, e.g. `0` = Any Permitted `00000`). */
  readonly routeCode: number;
  /** Bits 211..224: 14-bit StartDate (days since 1997-01-01, `0..16383`). */
  readonly startDateDays: number;
  /** Bits 225..235: 11-bit TimeValidFrom (minutes past midnight, `0..1439`). */
  readonly timeValidFromMinutes: number;
  /** Bits 236..237: 2-bit DepartTimeFlag. */
  readonly departTimeFlag: Rsps3001DepartTimeFlag;
  /** Bits 238..254: 17-bit PassengerID (`0..131071`, 0 = none). */
  readonly passengerId?: number;
  /** Bits 255..326: 12-char ParentTicketReference / Customer Name (6-bit). */
  readonly parentTicketReference?: string;
  /** Bits 327..328: 2-bit CustomerGender (`0..3`, 0 = unspecified). */
  readonly customerGender?: number;
  /** Bits 329..346: 3-char Restriction / Supplement Code (6-bit, e.g. `"B1 "` or `"   "`). */
  readonly restrictionCode?: string;
  /** Bit 347: ViaLondonFlag (1 = Maltese Cross / via London permitted). */
  readonly viaLondon?: boolean;
  /** Bits 348..371: 4-char OutOfStationInterchangeNLC (6-bit, blank when unused). */
  readonly osiNlc?: string;
  /** Bit 372: Bidirectional flag. */
  readonly bidirectional?: boolean;
  /** Bits 373..378: 6-bit CarnetCount (`0..63`). */
  readonly carnetCount?: number;
  /** Bits 379..382: 4-bit LimitedDuration code (`0..15`). */
  readonly limitedDurationCode?: number;
  /** Bit 383: NoIPEflag (1 = no ITSO IPE block; extends free text to bit 863). */
  readonly noIpeFlag?: boolean;
  /** Bit 384: optionalData flag (1 = PurchaseDetails present at bits 390..511). */
  readonly purchaseDetails?: Rsps3001PurchaseDetails;
  /** Bit 385: PrintRetailerFreeUse (1 = RetailerFreeUse text follows reservations). */
  readonly retailerFreeUse?: string;
  /** Bits 386..389 (4-bit count) + 45-bit reservation blocks starting at bit 512 (or 390). */
  readonly reservations?: readonly Rsps3001Reservation[];
}

export interface Rsps3001ParsedHeader {
  readonly barcodeType: "06";
  readonly utnSequence9: string;
  readonly checksum: string;
  readonly versionNumber: number;
  readonly issuingSystemId: string;
  readonly utn: string;
  readonly header15: string;
  readonly base26Payload: string;
}

export interface Rsps3001BitfieldEntry {
  readonly bitRange: string;
  readonly field: string;
  readonly raw: string;
  readonly decoded: string;
  readonly specRef: string;
}

export interface Rsps3001EncodedBarcode {
  readonly barcode: string;
  readonly header15: string;
  readonly base26Payload: string;
  readonly utn: string;
  readonly ubi: string;
  readonly issuingSystemId: string;
  readonly keyId: string;
  readonly isAccredited: boolean;
  readonly unaccreditedTestWatermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly rawBytes108: Uint8Array;
  readonly sha256SealHex: string;
  readonly ciphertext128: Uint8Array;
}

export interface Rsps3001DecodedBarcode {
  readonly barcode: string;
  readonly utn: string;
  readonly ubi: string;
  readonly header: Rsps3001ParsedHeader;
  readonly payload: Rsps3001Type06Payload;
  readonly startDateIso: string;
  readonly timeValidFromHhmm: string;
  readonly purchaseDateIso: string | null;
  readonly purchaseTimeHhmm: string | null;
  readonly rawBytes108Hex: string;
  readonly sha256SealHex: string;
  readonly additionalDataBlocksHex: string;
  readonly keyId: string;
  readonly isUnaccreditedTestTicket: boolean;
  readonly watermark: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly bitfieldInspection: readonly Rsps3001BitfieldEntry[];
}

// ---------------------------------------------------------------------------
// Date / Time, UBI, Appendix C UTN, Appendix D Base26 & Appendix E 6-Bit Codecs
// ---------------------------------------------------------------------------

const COUPON_TO_CODE: Readonly<Record<CouponType, number>> = {
  single: 0,
  season: 1,
  outward: 2,
  return: 3,
};

const CODE_TO_COUPON: readonly CouponType[] = ["single", "season", "outward", "return"];

const COUPON_TO_UBI_LETTER: Readonly<Record<CouponType, string>> = {
  single: "S",
  season: "N",
  outward: "O",
  return: "R",
};

const DEPART_FLAG_TO_CODE: Readonly<Record<Rsps3001DepartTimeFlag, number>> = {
  none: 0,
  on_or_after: 1,
  specific: 2,
  suggested: 3,
};

const CODE_TO_DEPART_FLAG: readonly Rsps3001DepartTimeFlag[] = [
  "none",
  "on_or_after",
  "specific",
  "suggested",
];

/** Formats the RSPS3001 §2.6.5–2.6.6 Unique Barcode ID (`UTN + S|N|O|R`). */
export function formatRsps3001Ubi(utn: string, couponType: CouponType): string {
  return `${utn.toUpperCase()}${COUPON_TO_UBI_LETTER[couponType]}`;
}

/** Converts an ISO date (`YYYY-MM-DD`) into RSPS3001 14-bit days since `1997-01-01`. */
export const isoDateToRsps3001Days = heraFn("Rsps3001.isoDateToDays")(function* (isoDate: string) {
  const m = ISO_DATE_RE.exec(isoDate);
  if (!m) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_date",
      detail: `Expected YYYY-MM-DD date, got "${isoDate}"`,
    });
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_date",
      detail: `Calendar date does not exist: "${isoDate}"`,
    });
  }
  const days = Math.floor((utc - RSPS3001_EPOCH_UTC_MS) / MS_PER_DAY);
  if (days < 0 || days > 0x3fff) {
    return yield* new Rsps3001Error({
      reasonCode: "date_out_of_range",
      detail: `RSPS3001 14-bit date must be within 0..16383 days from 1997-01-01, got ${days}`,
    });
  }
  return days;
});

/** Converts RSPS3001 14-bit days since `1997-01-01` back to `YYYY-MM-DD`. */
export function rsps3001DaysToIsoDate(days: number): string {
  const d = new Date(RSPS3001_EPOCH_UTC_MS + Math.trunc(days) * MS_PER_DAY);
  const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Converts `HH:MM` into RSPS3001 11-bit minutes since midnight (`0..1439`). */
export const hhmmToRsps3001Minutes = heraFn("Rsps3001.hhmmToMinutes")(function* (hhmm: string) {
  const m = HHMM_RE.exec(hhmm);
  if (!m) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_time",
      detail: `Expected HH:MM time, got "${hhmm}"`,
    });
  }
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 23 || minutes > 59) {
    return yield* new Rsps3001Error({
      reasonCode: "time_out_of_range",
      detail: `Invalid 24-hour time "${hhmm}"`,
    });
  }
  return hours * 60 + minutes;
});

/** Formats RSPS3001 minutes past midnight (`0..1439`) as `HH:MM`. */
export function rsps3001MinutesToHhmm(minutes: number): string {
  const clamped = Math.max(0, Math.trunc(minutes)) % 1440;
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

// Appendix C Base-30 Unique Mapping (omits 0, 1, A, I, O, U)
const APPENDIX_C_MAP = "BCDEFGHJKLMNPQRSTVWXYZ23456789";

/**
 * Calculates the 9-character `IssuingSystemUniqueETicketNumber` per RSPS3001 v03-00 Appendix C:
 * 11-bit `dayOf5YearCycle` || 14-bit `machineNumber` || 17-bit `transactionNumber` (42 bits)
 * encoded in Base-30 through the Appendix C character map.
 */
export const calculateRsps3001UtnSequence9 = heraFn("Rsps3001.calculateUtnSequence9")(function* (input: {
  readonly dayOf5YearCycle: number;
  readonly machineNumber: number;
  readonly transactionNumber: number;
}) {
  if (!Number.isSafeInteger(input.dayOf5YearCycle) || input.dayOf5YearCycle < 0 || input.dayOf5YearCycle > 0x7ff) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_input",
      detail: "dayOf5YearCycle must be an integer in 0..2047 (11 bits)",
    });
  }
  if (!Number.isSafeInteger(input.machineNumber) || input.machineNumber < 0 || input.machineNumber > 0x3fff) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_input",
      detail: "machineNumber must be an integer in 0..16383 (14 bits)",
    });
  }
  if (
    !Number.isSafeInteger(input.transactionNumber) ||
    input.transactionNumber < 0 ||
    input.transactionNumber > 0x1ffff
  ) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_input",
      detail: "transactionNumber must be an integer in 0..131071 (17 bits)",
    });
  }
  let v =
    (BigInt(input.dayOf5YearCycle) << 31n) |
    (BigInt(input.machineNumber) << 17n) |
    BigInt(input.transactionNumber);
  const chars = Array.from({ length: 9 }, () => "");
  for (let i = 8; i >= 0; i--) {
    chars[i] = APPENDIX_C_MAP[Number(v % 30n)]!;
    v /= 30n;
  }
  return chars.join("");
});

/** Reverses an RSPS3001 Appendix C 9-char sequence back to `(dayOf5YearCycle, machineNumber, transactionNumber)`. */
export const decodeRsps3001UtnSequence9 = heraFn("Rsps3001.decodeUtnSequence9")(function* (sequence9: string) {
  const upper = sequence9.toUpperCase();
  if (upper.length !== 9) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_sequence",
      detail: `Expected 9-char Appendix C UTN sequence, got length ${upper.length}`,
    });
  }
  let v = 0n;
  for (let i = 0; i < 9; i++) {
    const idx = APPENDIX_C_MAP.indexOf(upper[i]!);
    if (idx === -1) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_utn_sequence",
        detail: `Character "${upper[i]}" is outside RSPS3001 Appendix C Base-30 alphabet`,
      });
    }
    v = v * 30n + BigInt(idx);
  }
  if (v > 0x3ffffffffffn) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_sequence",
      detail: "Decoded Appendix C value exceeds 42 bits",
    });
  }
  return {
    dayOf5YearCycle: Number((v >> 31n) & 0x7ffn),
    machineNumber: Number((v >> 17n) & 0x3fffn),
    transactionNumber: Number(v & 0x1ffffn),
  };
});

/**
 * Encodes raw bytes to uppercase Base26 (`A`–`Z`) following RSPS3001 v03-00 Appendix D.2.
 * 128 RSA bytes always yield exactly 218 uppercase ASCII letters.
 */
export function encodeRsps3001Base26(input: Uint8Array): string {
  const bytes = Uint8Array.from(input);
  const inLen = bytes.length;
  if (inLen === 0) return "";
  const outLen = Math.floor((inLen * 851 + 500 - 1) / 500);
  let out = "";
  for (let x = 0; x < outLen; x++) {
    let acc = 0;
    for (let i = inLen - 1; i >= 0; i--) {
      const full = acc * 256 + bytes[i]!;
      const rem = full % 26;
      bytes[i] = (full - rem) / 26;
      acc = rem;
    }
    out += String.fromCharCode(65 + acc);
  }
  return out;
}

/**
 * Decodes an uppercase RSPS3001 Base26 string back to raw bytes per Appendix D.3 & §3.6.4.
 * Rejects any non-`A`–`Z` character and trims a trailing zero 129th byte when present.
 */
export const decodeRsps3001Base26 = heraFn("Rsps3001.decodeBase26")(function* (encoded: string) {
  if (encoded.length === 0 || !BASE26_RE.test(encoded)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_base26",
      detail: "RSPS3001 Base26 payload must contain only uppercase ASCII letters A-Z",
    });
  }
  const vals = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) {
    vals[i] = encoded.charCodeAt(i) - 65;
  }
  const outSize = Math.floor((encoded.length * 500 + 851 - 1) / 851);
  const out = new Uint8Array(outSize);
  for (let p = 0; p < outSize; p++) {
    let acc = 0;
    for (let i = vals.length - 1; i >= 0; i--) {
      const full = acc * 26 + vals[i]!;
      vals[i] = full >>> 8;
      acc = full & 0xff;
    }
    out[p] = acc;
  }
  if (out.length === 129 && out[128] === 0) {
    return out.subarray(0, 128);
  }
  return out;
});

/** Encodes uppercase ASCII 32..95 string into fixed-length DEC 6-bit codes (Appendix E). */
export const encodeRsps3001SixBit = heraFn("Rsps3001.encodeSixBit")(function* (
  text: string,
  fixedLength: number,
) {
  const upper = text.toUpperCase();
  if (upper.length > fixedLength) {
    return yield* new Rsps3001Error({
      reasonCode: "field_too_long",
      detail: `6-bit field exceeds fixed length ${fixedLength}: got ${upper.length}`,
    });
  }
  const padded = upper.padEnd(fixedLength, " ");
  const codes: number[] = [];
  for (let i = 0; i < fixedLength; i++) {
    const ascii = padded.charCodeAt(i);
    if (ascii < 32 || ascii > 95) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_sixbit_char",
        detail: `Character code ${ascii} is outside RSPS3001 Appendix E 6-bit range (32..95)`,
      });
    }
    codes.push(ascii - 32);
  }
  return codes as readonly number[];
});

/** Decodes DEC 6-bit values (0..63) back to ASCII characters (32..95). */
export function decodeRsps3001SixBit(codes: readonly number[]): string {
  let out = "";
  for (const code of codes) {
    out += String.fromCharCode((code & 0x3f) + 32);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 108-Byte MSB-First Type 06 Bit-Packer & Unpacker (RSPS3001 Appendix A / F.2)
// ---------------------------------------------------------------------------

function writeBitsMsb(buf: Uint8Array, startBit: number, bitLength: number, value: number): void {
  for (let i = 0; i < bitLength; i++) {
    const bit = (value >>> (bitLength - 1 - i)) & 1;
    if (bit === 1) {
      const idx = startBit + i;
      buf[idx >>> 3]! |= 1 << (7 - (idx & 7));
    }
  }
}

function readBitsMsb(buf: Uint8Array, startBit: number, bitLength: number): number {
  let val = 0;
  for (let i = 0; i < bitLength; i++) {
    const idx = startBit + i;
    const bit = (buf[idx >>> 3]! >>> (7 - (idx & 7))) & 1;
    val = val * 2 + bit;
  }
  return val;
}

function writeSixBitField(buf: Uint8Array, startBit: number, codes: readonly number[]): void {
  for (let i = 0; i < codes.length; i++) {
    writeBitsMsb(buf, startBit + i * 6, 6, codes[i]!);
  }
}

function readSixBitField(buf: Uint8Array, startBit: number, chars: number): string {
  const codes: number[] = [];
  for (let i = 0; i < chars; i++) {
    codes.push(readBitsMsb(buf, startBit + i * 6, 6));
  }
  return decodeRsps3001SixBit(codes);
}

function assertRange(
  name: string,
  value: number,
  min: number,
  max: number,
): Effect.Effect<number, Rsps3001Error> {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return Effect.fail(
      new Rsps3001Error({
        reasonCode: "field_out_of_range",
        detail: `${name} must be an integer in ${min}..${max}, got ${String(value)}`,
      }),
    );
  }
  return Effect.succeed(value);
}

/**
 * Packs a structured `Rsps3001Type06Payload` into the exact 108-byte (864-bit) MSB-first
 * binary structure specified by FOIA `RSPS3001` v03-00 (Appendix A & F.2).
 */
export const packRsps3001Type06Payload = heraFn("Rsps3001.packType06Payload")(function* (
  payload: Rsps3001Type06Payload,
) {
  const utnSeq = payload.utnSequence9.toUpperCase();
  if (!UTN_SEQ_RE.test(utnSeq)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_sequence",
      detail: "utnSequence9 must be exactly 9 uppercase alphanumeric characters",
    });
  }
  const checksum = (payload.checksum ?? "0").toUpperCase();
  if (checksum.length !== 1) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_checksum",
      detail: "checksum must be a single 6-bit character",
    });
  }
  const versionNumber = yield* assertRange("versionNumber", payload.versionNumber ?? 0, 0, 15);
  const staticDynamic = yield* assertRange("staticDynamicIndicator", payload.staticDynamicIndicator ?? 1, 0, 3);
  const ltot = payload.lennonTicketType.toUpperCase();
  const ftot = payload.fareTicketType.toUpperCase();
  if (!TICKET_CODE_RE.test(ltot) || !TICKET_CODE_RE.test(ftot)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_ticket_type",
      detail: "LTOT and FTOT must be 1..3 uppercase alphanumeric characters",
    });
  }
  const originNlc = payload.originNlc.toUpperCase();
  const destinationNlc = payload.destinationNlc.toUpperCase();
  const sellingNlc = payload.sellingNlc.toUpperCase();
  if (!NLC_RE.test(originNlc) || !NLC_RE.test(destinationNlc) || !NLC_RE.test(sellingNlc)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_nlc",
      detail: "OriginNLC, DestinationNLC, and SellingNLC must be 4-character alphanumeric NLC codes",
    });
  }

  const discountStatusCode = yield* assertRange("discountStatusCode", payload.discountStatusCode, 0, 0x3ff);
  const routeCode = yield* assertRange("routeCode", payload.routeCode, 0, 0x1ffff);
  const startDateDays = yield* assertRange("startDateDays", payload.startDateDays, 0, 0x3fff);
  const timeValidFromMinutes = yield* assertRange("timeValidFromMinutes", payload.timeValidFromMinutes, 0, 0x7ff);
  const passengerId = yield* assertRange("passengerId", payload.passengerId ?? 0, 0, 0x1ffff);
  const customerGender = yield* assertRange("customerGender", payload.customerGender ?? 0, 0, 3);
  const carnetCount = yield* assertRange("carnetCount", payload.carnetCount ?? 0, 0, 0x3f);
  const limitedDurationCode = yield* assertRange("limitedDurationCode", payload.limitedDurationCode ?? 0, 0, 0xf);

  const reservations = payload.reservations ?? [];
  if (reservations.length > 15) {
    return yield* new Rsps3001Error({
      reasonCode: "too_many_reservations",
      detail: `At most 15 reservation blocks fit in 4-bit NumberOfJourneyLegsUsed, got ${reservations.length}`,
    });
  }

  const hasOptionalData = payload.purchaseDetails !== undefined;
  const noIpeFlag = payload.noIpeFlag ?? true;
  const reservationsStart = hasOptionalData ? 512 : 390;
  const reservationsEnd = reservationsStart + reservations.length * 45;
  const freeTextEndLimit = noIpeFlag ? 864 : 784;
  if (reservationsEnd > freeTextEndLimit) {
    return yield* new Rsps3001Error({
      reasonCode: "payload_overflow",
      detail: `Reservations end at bit ${reservationsEnd}, exceeding limit ${freeTextEndLimit}`,
    });
  }

  const buf = new Uint8Array(RSPS3001_RAW_DATA_BYTES);

  // Byte 0 (bits 0..7): RSP header flags
  writeBitsMsb(buf, 0, 1, payload.mandatoryManualCheck ? 1 : 0);
  writeBitsMsb(buf, 1, 1, payload.multipleSupplements ? 1 : 0);
  writeBitsMsb(buf, 2, 1, payload.onPaperOrScreen === false ? 0 : 1);
  writeBitsMsb(buf, 3, 2, staticDynamic);
  writeBitsMsb(buf, 5, 1, payload.nonRevenue ? 1 : 0);
  writeBitsMsb(buf, 6, 1, payload.rfuFlag ? 1 : 0);
  writeBitsMsb(buf, 7, 1, payload.hasDiscountCardNumber ? 1 : 0);

  // Bits 8..71: UTN sequence (9x6), Checksum (6), Version (4)
  writeSixBitField(buf, 8, yield* encodeRsps3001SixBit(utnSeq, 9));
  writeSixBitField(buf, 62, yield* encodeRsps3001SixBit(checksum, 1));
  writeBitsMsb(buf, 68, 4, versionNumber);

  // Bit 72: Class (0 = First, 1 = Standard)
  writeBitsMsb(buf, 72, 1, payload.travelClass === "standard" ? 1 : 0);

  // Bits 73..180: LTOT (3x6), FTOT (3x6), Origin/Dest/Selling NLC (3 x 4x6)
  writeSixBitField(buf, 73, yield* encodeRsps3001SixBit(ltot, 3));
  writeSixBitField(buf, 91, yield* encodeRsps3001SixBit(ftot, 3));
  writeSixBitField(buf, 109, yield* encodeRsps3001SixBit(originNlc, 4));
  writeSixBitField(buf, 133, yield* encodeRsps3001SixBit(destinationNlc, 4));
  writeSixBitField(buf, 157, yield* encodeRsps3001SixBit(sellingNlc, 4));

  // Bits 181..237: Adult/Child, CouponType, DiscountStatusCode, RouteCode, StartDate, TimeValidFrom, DepartTimeFlag
  writeBitsMsb(buf, 181, 1, payload.passengerType === "child" ? 1 : 0);
  writeBitsMsb(buf, 182, 2, COUPON_TO_CODE[payload.couponType]);
  writeBitsMsb(buf, 184, 10, discountStatusCode);
  writeBitsMsb(buf, 194, 17, routeCode);
  writeBitsMsb(buf, 211, 14, startDateDays);
  writeBitsMsb(buf, 225, 11, timeValidFromMinutes);
  writeBitsMsb(buf, 236, 2, DEPART_FLAG_TO_CODE[payload.departTimeFlag]);

  // Bits 238..346: PassengerID, ParentTicketReference/Name (12x6), Gender (2), RestrictionCode (3x6)
  writeBitsMsb(buf, 238, 17, passengerId);
  writeSixBitField(buf, 255, yield* encodeRsps3001SixBit(payload.parentTicketReference ?? "", 12));
  writeBitsMsb(buf, 327, 2, customerGender);
  writeSixBitField(buf, 329, yield* encodeRsps3001SixBit(payload.restrictionCode ?? "", 3));

  // Bits 347..389: ViaLondon (1), OSI NLC (4x6), Bidirectional (1), Carnet (6), LimitedDuration (4),
  // NoIPEflag (1), optionalDataFlag (1), PrintRetailerFreeUse (1), NumberOfJourneyLegsUsed (4)
  writeBitsMsb(buf, 347, 1, payload.viaLondon ? 1 : 0);
  writeSixBitField(buf, 348, yield* encodeRsps3001SixBit(payload.osiNlc ?? "", 4));
  writeBitsMsb(buf, 372, 1, payload.bidirectional ? 1 : 0);
  writeBitsMsb(buf, 373, 6, carnetCount);
  writeBitsMsb(buf, 379, 4, limitedDurationCode);
  writeBitsMsb(buf, 383, 1, noIpeFlag ? 1 : 0);
  writeBitsMsb(buf, 384, 1, hasOptionalData ? 1 : 0);

  const freeText = (payload.retailerFreeUse ?? "").trim();
  const hasFreeText = freeText.length > 0;
  writeBitsMsb(buf, 385, 1, hasFreeText ? 1 : 0);
  writeBitsMsb(buf, 386, 4, reservations.length);

  // Bits 390..511: Optional Purchase Details block
  if (payload.purchaseDetails) {
    const pd = payload.purchaseDetails;
    const purchaseDateDays = yield* assertRange("purchaseDateDays", pd.purchaseDateDays, 0, 0x3fff);
    const purchaseTimeMinutes = yield* assertRange("purchaseTimeMinutes", pd.purchaseTimeMinutes, 0, 0x7ff);
    const purchasePricePence = yield* assertRange("purchasePricePence", pd.purchasePricePence, 0, 0x1fffff);
    const daysValid = yield* assertRange("daysValid", pd.daysValid, 0, 0x1ff);
    const additionalAdults = yield* assertRange("additionalAdults", pd.additionalAdults ?? 0, 0, 7);
    const additionalChildren = yield* assertRange("additionalChildren", pd.additionalChildren ?? 0, 0, 7);

    writeBitsMsb(buf, 390, 14, purchaseDateDays);
    writeBitsMsb(buf, 404, 11, purchaseTimeMinutes);
    writeBitsMsb(buf, 415, 21, purchasePricePence);
    writeBitsMsb(buf, 436, 1, pd.discounted ? 1 : 0);
    writeSixBitField(buf, 437, yield* encodeRsps3001SixBit(pd.validityCode ?? "", 2));
    writeSixBitField(buf, 449, yield* encodeRsps3001SixBit(pd.purchaseReferenceCode ?? "", 8));
    writeBitsMsb(buf, 497, 9, daysValid);
    writeBitsMsb(buf, 506, 3, additionalAdults);
    writeBitsMsb(buf, 509, 3, additionalChildren);
  }

  // Reservations (45 bits each: 2x6 RSID prefix, 14-bit RSID num, 6-bit coach, 6-bit seat letter, 7-bit seat number)
  for (let i = 0; i < reservations.length; i++) {
    const res = reservations[i]!;
    const match = RSID_RE.exec(res.retailServiceId.toUpperCase());
    if (!match) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_reservation",
        detail: `retailServiceId must match ^[A-Z0-9]{2}\\d{4}$, got "${res.retailServiceId}"`,
      });
    }
    const rsidPrefix = match[1]!;
    const rsidNum = Number(match[2]!);
    if (rsidNum > 9999) {
      return yield* new Rsps3001Error({
        reasonCode: "invalid_reservation",
        detail: `RSID numeric suffix out of range: ${rsidNum}`,
      });
    }
    const seatNumber = yield* assertRange("seatNumber", res.seatNumber, 0, 0x7f);
    const offset = reservationsStart + i * 45;
    writeSixBitField(buf, offset, yield* encodeRsps3001SixBit(rsidPrefix, 2));
    writeBitsMsb(buf, offset + 12, 14, rsidNum);
    writeSixBitField(buf, offset + 26, yield* encodeRsps3001SixBit(res.coach.slice(0, 1), 1));
    writeSixBitField(buf, offset + 32, yield* encodeRsps3001SixBit((res.seatLetter ?? " ").slice(0, 1), 1));
    writeBitsMsb(buf, offset + 38, 7, seatNumber);
  }

  // RetailerFreeUse 6-bit text
  if (hasFreeText) {
    const maxChars = Math.floor((freeTextEndLimit - reservationsEnd) / 6);
    if (freeText.length > maxChars) {
      return yield* new Rsps3001Error({
        reasonCode: "free_text_overflow",
        detail: `retailerFreeUse length ${freeText.length} exceeds available ${maxChars} 6-bit chars`,
      });
    }
    writeSixBitField(buf, reservationsEnd, yield* encodeRsps3001SixBit(freeText, maxChars));
  }

  return buf;
});

/** Unpacks an exact 108-byte RSPS3001 v03-00 Type 06 payload into structured domain fields. */
export const unpackRsps3001Type06Payload = heraFn("Rsps3001.unpackType06Payload")(function* (
  bytes108: Uint8Array,
) {
  if (bytes108.length !== RSPS3001_RAW_DATA_BYTES) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_payload_length",
      detail: `Expected ${RSPS3001_RAW_DATA_BYTES} payload bytes, got ${bytes108.length}`,
    });
  }

  const mandatoryManualCheck = readBitsMsb(bytes108, 0, 1) === 1;
  const multipleSupplements = readBitsMsb(bytes108, 1, 1) === 1;
  const onPaperOrScreen = readBitsMsb(bytes108, 2, 1) === 1;
  const staticDynamicIndicator = readBitsMsb(bytes108, 3, 2);
  const nonRevenue = readBitsMsb(bytes108, 5, 1) === 1;
  const rfuFlag = readBitsMsb(bytes108, 6, 1) === 1;
  const hasDiscountCardNumber = readBitsMsb(bytes108, 7, 1) === 1;

  const utnSequence9 = readSixBitField(bytes108, 8, 9);
  const checksum = readSixBitField(bytes108, 62, 1);
  const versionNumber = readBitsMsb(bytes108, 68, 4);
  const travelClass: Rsps3001TravelClass = readBitsMsb(bytes108, 72, 1) === 1 ? "standard" : "first";

  const lennonTicketType = readSixBitField(bytes108, 73, 3).trim();
  const fareTicketType = readSixBitField(bytes108, 91, 3).trim();
  const originNlc = readSixBitField(bytes108, 109, 4).trim();
  const destinationNlc = readSixBitField(bytes108, 133, 4).trim();
  const sellingNlc = readSixBitField(bytes108, 157, 4).trim();

  const passengerType: Rsps3001PassengerType = readBitsMsb(bytes108, 181, 1) === 1 ? "child" : "adult";
  const couponCode = readBitsMsb(bytes108, 182, 2);
  const couponType = CODE_TO_COUPON[couponCode]!;
  const discountStatusCode = readBitsMsb(bytes108, 184, 10);
  const routeCode = readBitsMsb(bytes108, 194, 17);
  const startDateDays = readBitsMsb(bytes108, 211, 14);
  const timeValidFromMinutes = readBitsMsb(bytes108, 225, 11);
  const departTimeFlag = CODE_TO_DEPART_FLAG[readBitsMsb(bytes108, 236, 2)]!;

  const passengerId = readBitsMsb(bytes108, 238, 17);
  const parentTicketReference = readSixBitField(bytes108, 255, 12).trim();
  const customerGender = readBitsMsb(bytes108, 327, 2);
  const restrictionCode = readSixBitField(bytes108, 329, 3).trim();
  const viaLondon = readBitsMsb(bytes108, 347, 1) === 1;
  const osiNlc = readSixBitField(bytes108, 348, 4).trim();
  const bidirectional = readBitsMsb(bytes108, 372, 1) === 1;
  const carnetCount = readBitsMsb(bytes108, 373, 6);
  const limitedDurationCode = readBitsMsb(bytes108, 379, 4);
  const noIpeFlag = readBitsMsb(bytes108, 383, 1) === 1;
  const hasOptionalData = readBitsMsb(bytes108, 384, 1) === 1;
  const hasFreeText = readBitsMsb(bytes108, 385, 1) === 1;
  const reservationsCount = readBitsMsb(bytes108, 386, 4);

  let purchaseDetails: Rsps3001PurchaseDetails | undefined;
  if (hasOptionalData) {
    const purchaseDateDays = readBitsMsb(bytes108, 390, 14);
    const purchaseTimeMinutes = readBitsMsb(bytes108, 404, 11);
    const rawPricePence = readBitsMsb(bytes108, 415, 21);
    const purchasePricePence = yield* mintMintedPence(rawPricePence).pipe(
      Effect.mapError(
        () =>
          new Rsps3001Error({
            reasonCode: "invalid_price_pence",
            detail: `Decoded PurchasePrice failed Minted<Pence> validation: ${rawPricePence}`,
          }),
      ),
    );
    const discounted = readBitsMsb(bytes108, 436, 1) === 1;
    const validityCode = readSixBitField(bytes108, 437, 2).trim();
    const purchaseReferenceCode = readSixBitField(bytes108, 449, 8).trim();
    const daysValid = readBitsMsb(bytes108, 497, 9);
    const additionalAdults = readBitsMsb(bytes108, 506, 3);
    const additionalChildren = readBitsMsb(bytes108, 509, 3);
    purchaseDetails = {
      purchaseDateDays,
      purchaseTimeMinutes,
      purchasePricePence,
      discounted,
      ...(validityCode ? { validityCode } : {}),
      ...(purchaseReferenceCode ? { purchaseReferenceCode } : {}),
      daysValid,
      additionalAdults,
      additionalChildren,
    };
  }

  const reservationsStart = hasOptionalData ? 512 : 390;
  const freeTextEndLimit = noIpeFlag ? 864 : 784;
  const reservationsEnd = reservationsStart + reservationsCount * 45;
  if (reservationsEnd > freeTextEndLimit) {
    return yield* new Rsps3001Error({
      reasonCode: "payload_corrupt",
      detail: `Decoded reservation count ${reservationsCount} overflows 108-byte payload`,
    });
  }

  const reservations: Rsps3001Reservation[] = [];
  for (let i = 0; i < reservationsCount; i++) {
    const offset = reservationsStart + i * 45;
    const rsidPrefix = readSixBitField(bytes108, offset, 2);
    const rsidNum = readBitsMsb(bytes108, offset + 12, 14);
    const coach = readSixBitField(bytes108, offset + 26, 1);
    const rawSeatLetter = readSixBitField(bytes108, offset + 32, 1);
    const seatNumber = readBitsMsb(bytes108, offset + 38, 7);
    reservations.push({
      retailServiceId: `${rsidPrefix}${String(rsidNum).padStart(4, "0")}`,
      coach,
      ...(rawSeatLetter !== " " ? { seatLetter: rawSeatLetter } : {}),
      seatNumber,
    });
  }

  let retailerFreeUse: string | undefined;
  if (hasFreeText) {
    const charCount = Math.floor((freeTextEndLimit - reservationsEnd) / 6);
    const decodedText = readSixBitField(bytes108, reservationsEnd, charCount).trim();
    if (decodedText.length > 0) {
      retailerFreeUse = decodedText;
    }
  }

  return {
    mandatoryManualCheck,
    multipleSupplements,
    onPaperOrScreen,
    staticDynamicIndicator,
    nonRevenue,
    rfuFlag,
    hasDiscountCardNumber,
    utnSequence9,
    checksum,
    versionNumber,
    travelClass,
    lennonTicketType,
    fareTicketType,
    originNlc,
    destinationNlc,
    sellingNlc,
    passengerType,
    couponType,
    discountStatusCode,
    routeCode,
    startDateDays,
    timeValidFromMinutes,
    departTimeFlag,
    passengerId,
    ...(parentTicketReference ? { parentTicketReference } : {}),
    customerGender,
    ...(restrictionCode ? { restrictionCode } : {}),
    viaLondon,
    ...(osiNlc ? { osiNlc } : {}),
    bidirectional,
    carnetCount,
    limitedDurationCode,
    noIpeFlag,
    ...(purchaseDetails !== undefined ? { purchaseDetails } : {}),
    ...(retailerFreeUse !== undefined ? { retailerFreeUse } : {}),
    ...(reservations.length > 0 ? { reservations } : {}),
  } satisfies Rsps3001Type06Payload;
});

/** Computes the MSB 8 bytes of SHA-256 over the 108-byte Type 06 payload (RSPS3001 §3.3.3). */
export const computeRsps3001Sha256Seal = heraFn("Rsps3001.computeSha256Seal")(function* (
  bytes108: Uint8Array,
) {
  if (bytes108.length !== RSPS3001_RAW_DATA_BYTES) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_payload_length",
      detail: `SHA-256 seal requires exactly ${RSPS3001_RAW_DATA_BYTES} payload bytes`,
    });
  }
  const copy = new Uint8Array(bytes108.length);
  copy.set(bytes108);
  const fullHash = yield* Effect.tryPromise({
    try: async () => new Uint8Array(await crypto.subtle.digest("SHA-256", copy)),
    catch: () =>
      new Rsps3001Error({
        reasonCode: "crypto_unavailable",
        detail: "WebCrypto SHA-256 digest failed",
      }),
  });
  return fullHash.subarray(0, RSPS3001_SEAL_BYTES);
});

/** Packs 108 payload bytes + appends MSB 8-byte SHA-256 seal = 116-byte RSA cleartext. */
export const buildRsps3001Cleartext116 = heraFn("Rsps3001.buildCleartext116")(function* (
  payload: Rsps3001Type06Payload,
) {
  const rawBytes108 = yield* packRsps3001Type06Payload(payload);
  const seal8 = yield* computeRsps3001Sha256Seal(rawBytes108);
  const cleartext116 = new Uint8Array(RSPS3001_CLEARTEXT_BYTES);
  cleartext116.set(rawBytes108, 0);
  cleartext116.set(seal8, RSPS3001_RAW_DATA_BYTES);
  return { rawBytes108, seal8, cleartext116 };
});

// ---------------------------------------------------------------------------
// Pure BigInt RSA-1024 PKCS#1 v1.5 Primitives (Zero-Node, Workers & Browser Safe)
// ---------------------------------------------------------------------------

export function bytesToHexUpper(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0").toUpperCase();
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  return BigInt(`0x${bytesToHexUpper(bytes) || "0"}`);
}

function bigIntToFixedBytes(value: bigint, length: number): Uint8Array {
  const hex = value.toString(16).padStart(length * 2, "0");
  return hexToBytes(hex.slice(-length * 2));
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % modulus;
    }
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/**
 * Applies PKCS#1 v1.5 Type 1 block framing (`0x00 0x01 [9 x 0xFF] 0x00 || cleartext116`)
 * for exact 128-byte (1024-bit) RSPS3001 private-key signing.
 */
function pkcs1v15PadType1(cleartext116: Uint8Array): Uint8Array {
  const em = new Uint8Array(RSPS3001_RSA_BLOCK_BYTES);
  em[0] = 0x00;
  em[1] = 0x01;
  em.fill(0xff, 2, 11);
  em[11] = 0x00;
  em.set(cleartext116, 12);
  return em;
}

/**
 * Unpads a 128-byte decrypted RSPS3001 PKCS#1 v1.5 block (supports both Type 1 `0x01`
 * deterministic `0xFF` padding and Type 2 `0x02` non-zero random padding per RSPS3001 §3.4.2).
 */
function pkcs1v15Unpad(block128: Uint8Array): Uint8Array | null {
  if (block128.length !== RSPS3001_RSA_BLOCK_BYTES) return null;
  if (block128[0] !== 0x00) return null;
  const blockType = block128[1];
  if (blockType !== 0x01 && blockType !== 0x02) return null;
  let sep = -1;
  for (let i = 2; i < block128.length; i++) {
    const b = block128[i]!;
    if (b === 0x00) {
      sep = i;
      break;
    }
    if (blockType === 0x01 && b !== 0xff) {
      return null;
    }
  }
  // RSPS3001 §3.4.2: header is 0x00 + 10 non-zero bytes (blockType + >=9 pad bytes) + 0x00 => sep >= 11
  if (sep < 11) return null;
  const payload = block128.subarray(sep + 1);
  if (payload.length !== RSPS3001_CLEARTEXT_BYTES) return null;
  return payload;
}

// ---------------------------------------------------------------------------
// Pluggable RspSigningPort & RspTestSigner (Mandatory ZZ Unaccredited Key)
// ---------------------------------------------------------------------------

export interface Rsa1024PublicKey {
  readonly keyId: string;
  readonly issuingSystemId: string;
  readonly modulusHex: string;
  readonly publicExponent: bigint;
  readonly isAccredited?: boolean;
}

export interface Rsa1024PrivateKeyCrt extends Rsa1024PublicKey {
  readonly pHex: string;
  readonly qHex: string;
  readonly dpHex: string;
  readonly dqHex: string;
  readonly qiHex: string;
}

/**
 * Pluggable cryptographic signing and verification port for RSPS3001 Type 06 eTickets.
 * Accredited production deployments swap in an RSP HSM/KMS-backed implementation behind
 * this exact interface; reference & test environments use `RspTestSigner` (`ZZ`).
 */
export interface RspSigningPort {
  readonly keyId: string;
  readonly issuingSystemId: string;
  readonly isAccredited: boolean;
  readonly signCleartext116: (input: {
    readonly issuingSystemId: string;
    readonly utn: string;
    readonly cleartext116: Uint8Array;
  }) => Effect.Effect<Uint8Array, Rsps3001Error>;
  readonly verifyCiphertext128: (input: {
    readonly issuingSystemId: string;
    readonly ciphertext128: Uint8Array;
  }) => Effect.Effect<Uint8Array, Rsps3001Error>;
}

/**
 * Public, unaccredited deterministic 1024-bit RSA test keypair strictly bound to
 * `IssuingSystemID = "ZZ"`. NEVER valid at National Rail barriers; exists solely so
 * open-source contributors and golden-vector tests can run deterministically offline.
 */
export const UNACCREDITED_ZZ_TEST_KEYPAIR: Rsa1024PrivateKeyCrt = {
  keyId: "zz-open-gbr-test-key-01",
  issuingSystemId: TEST_ISSUING_SYSTEM_ID,
  isAccredited: false,
  publicExponent: 65537n,
  modulusHex:
    "e59afc9011440fa9ed108e33a3ba1e73385e9995be72d55450329417f2628836" +
    "2b57f5ee9eb77a2d0957a896f96a56288c9416688ac1c9b46b657ed530a19c2e" +
    "335aa692faef518904b2d5c159892cf7b550fedf4e94c8abdf33a3dd9b60c11d" +
    "e781c71068d84fd12c9dd73d576e694ce0f9a13d06d290f9d129441e56e3c8af",
  pHex:
    "fc2f31bf897399914fd73e689f4f2de7b40b914cd7ebd8d1e0ad6ca3ada10774" +
    "fe8c45501bc9a1cbce4186b0835f07f2217eac36b9e81dd47240295e63a0b3f7",
  qHex:
    "e91455e08767a3d92f62342265bece21e3a3fa3ed2f380e357857f3844bad834" +
    "4e8eda55c4752574c1d8a5e9964043c2b246a443ec1bb6a7aabb20556166f309",
  dpHex:
    "1477a41afe85e255d7dc0955a6705fb2697b72dc80bdc4882c2b072135ab5716" +
    "98be3bb5e7bb72a53ee5349048e94294d54119ab0b659a5e2eb3a467e3c01c3b",
  dqHex:
    "7a23ace8ef2bf161b381ebbe06c15935cb1bb7dc4a214e6e5403e1e9f3a251ff" +
    "ff16bef568f0d682fbbdf31b981fef224cd7d5e6be08bbcbdb1d1a5183ac3639",
  qiHex:
    "d50de937b63cce851c951a4f4bb9584f87d2ac4a4d65288e9409267f19d42a6d" +
    "f8bc419d95747804130e79026a2ef36cd69e04409a48c448828890dff715aaf6",
};

function base64UrlToHex(b64u: string): string {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64u.length / 4) * 4, "=");
  const binary = atob(padded);
  let hex = "";
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex;
}

interface ParsedCrtMaterial {
  readonly n: bigint;
  readonly e: bigint;
  readonly p: bigint;
  readonly q: bigint;
  readonly dp: bigint;
  readonly dq: bigint;
  readonly qi: bigint;
}

/**
 * Unaccredited RSPS3001 Type 06 test signer implementing `RspSigningPort`.
 *
 * Security invariants:
 * - Hard-pinned to `issuingSystemId = "ZZ"` (`TEST_ISSUING_SYSTEM_ID`) and `isAccredited = false`.
 * - Fails closed if asked to sign or verify any live TOC `IssuingSystemID` or non-`ZZ` UTN.
 * - Lazy key material parsing (constructors perform zero I/O or crypto work).
 */
export class RspTestSigner implements RspSigningPort {
  readonly keyId: string;
  readonly issuingSystemId = TEST_ISSUING_SYSTEM_ID;
  readonly isAccredited = false as const;
  readonly watermark = TEST_UNACCREDITED_WATERMARK_BANNER;

  private readonly keySpec: Rsa1024PrivateKeyCrt;
  private cachedCrt: ParsedCrtMaterial | null = null;

  constructor(keySpec: Rsa1024PrivateKeyCrt = UNACCREDITED_ZZ_TEST_KEYPAIR) {
    if (keySpec.issuingSystemId !== TEST_ISSUING_SYSTEM_ID || keySpec.isAccredited === true) {
      throw new RangeError(
        `RspTestSigner is restricted to unaccredited IssuingSystemID "${TEST_ISSUING_SYSTEM_ID}"`,
      );
    }
    this.keyId = keySpec.keyId;
    this.keySpec = keySpec;
  }

  /** Exports the public key descriptor for offline verification without exposing private CRT primes. */
  get publicKey(): Rsa1024PublicKey {
    return {
      keyId: this.keySpec.keyId,
      issuingSystemId: TEST_ISSUING_SYSTEM_ID,
      modulusHex: this.keySpec.modulusHex,
      publicExponent: this.keySpec.publicExponent,
      isAccredited: false,
    };
  }

  private getCrt(): ParsedCrtMaterial {
    if (this.cachedCrt === null) {
      this.cachedCrt = {
        n: BigInt(`0x${this.keySpec.modulusHex}`),
        e: this.keySpec.publicExponent,
        p: BigInt(`0x${this.keySpec.pHex}`),
        q: BigInt(`0x${this.keySpec.qHex}`),
        dp: BigInt(`0x${this.keySpec.dpHex}`),
        dq: BigInt(`0x${this.keySpec.dqHex}`),
        qi: BigInt(`0x${this.keySpec.qiHex}`),
      };
    }
    return this.cachedCrt;
  }

  /** Generates a fresh ephemeral 1024-bit RSA test signer via WebCrypto (`ZZ` only). */
  static createEphemeral(keyId = "zz-ephemeral-test-key"): Effect.Effect<RspTestSigner, Rsps3001Error> {
    return Effect.tryPromise({
      try: async () => {
        const pair = await crypto.subtle.generateKey(
          {
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 1024,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256",
          },
          true,
          ["sign", "verify"],
        );
        const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
        if (!jwk.n || !jwk.e || !jwk.p || !jwk.q || !jwk.dp || !jwk.dq || !jwk.qi) {
          throw new Error("Incomplete RSA JWK material");
        }
        return new RspTestSigner({
          keyId,
          issuingSystemId: TEST_ISSUING_SYSTEM_ID,
          isAccredited: false,
          modulusHex: base64UrlToHex(jwk.n),
          publicExponent: BigInt(`0x${base64UrlToHex(jwk.e)}`),
          pHex: base64UrlToHex(jwk.p),
          qHex: base64UrlToHex(jwk.q),
          dpHex: base64UrlToHex(jwk.dp),
          dqHex: base64UrlToHex(jwk.dq),
          qiHex: base64UrlToHex(jwk.qi),
        });
      },
      catch: () =>
        new Rsps3001Error({
          reasonCode: "ephemeral_keygen_failed",
          detail: "WebCrypto ephemeral 1024-bit RSA test key generation failed",
        }),
    });
  }

  readonly signCleartext116 = (input: {
    readonly issuingSystemId: string;
    readonly utn: string;
    readonly cleartext116: Uint8Array;
  }): Effect.Effect<Uint8Array, Rsps3001Error> =>
    Effect.suspend(() => {
      const issuer = input.issuingSystemId.toUpperCase();
      if (issuer !== TEST_ISSUING_SYSTEM_ID || !input.utn.toUpperCase().startsWith(TEST_ISSUING_SYSTEM_ID)) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "unaccredited_issuer_forbidden",
            detail: `RspTestSigner refuses IssuingSystemID "${issuer}"; only "${TEST_ISSUING_SYSTEM_ID}" is permitted`,
          }),
        );
      }
      if (input.cleartext116.length !== RSPS3001_CLEARTEXT_BYTES) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "invalid_cleartext_length",
            detail: `Expected ${RSPS3001_CLEARTEXT_BYTES}-byte cleartext, got ${input.cleartext116.length}`,
          }),
        );
      }
      const crt = this.getCrt();
      const padded = pkcs1v15PadType1(input.cleartext116);
      const m = bytesToBigInt(padded);
      const m1 = modPow(m, crt.dp, crt.p);
      const m2 = modPow(m, crt.dq, crt.q);
      const diff = ((m1 - m2) % crt.p + crt.p) % crt.p;
      const h = (crt.qi * diff) % crt.p;
      const sig = m2 + h * crt.q;
      return Effect.succeed(bigIntToFixedBytes(sig, RSPS3001_RSA_BLOCK_BYTES));
    });

  readonly verifyCiphertext128 = (input: {
    readonly issuingSystemId: string;
    readonly ciphertext128: Uint8Array;
  }): Effect.Effect<Uint8Array, Rsps3001Error> =>
    Effect.suspend(() => {
      const issuer = input.issuingSystemId.toUpperCase();
      if (issuer !== TEST_ISSUING_SYSTEM_ID) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "unaccredited_issuer_forbidden",
            detail: `RspTestSigner verifies only IssuingSystemID "${TEST_ISSUING_SYSTEM_ID}", got "${issuer}"`,
          }),
        );
      }
      if (input.ciphertext128.length !== RSPS3001_RSA_BLOCK_BYTES) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "invalid_ciphertext_length",
            detail: `Expected ${RSPS3001_RSA_BLOCK_BYTES}-byte RSA block, got ${input.ciphertext128.length}`,
          }),
        );
      }
      const crt = this.getCrt();
      const c = bytesToBigInt(input.ciphertext128);
      if (c >= crt.n) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "invalid_signature",
            detail: "Ciphertext integer exceeds RSA modulus",
          }),
        );
      }
      const recovered = bigIntToFixedBytes(modPow(c, crt.e, crt.n), RSPS3001_RSA_BLOCK_BYTES);
      const cleartext = pkcs1v15Unpad(recovered);
      if (cleartext === null) {
        return Effect.fail(
          new Rsps3001Error({
            reasonCode: "invalid_signature",
            detail: "RSA-1024 PKCS#1 v1.5 signature unwrap failed",
          }),
        );
      }
      return Effect.succeed(cleartext);
    });
}

/**
 * Creates a read-only `RspSigningPort` verifier from an RSA-1024 public key (e.g. for
 * validating the FOIA RSPS3001 v03-00 Appendix F.1/F.2 golden vector or offline public keys).
 */
export function createRsa1024PublicKeyVerifier(publicKey: Rsa1024PublicKey): RspSigningPort {
  let cachedN: bigint | null = null;
  const issuer = publicKey.issuingSystemId.toUpperCase();
  return {
    keyId: publicKey.keyId,
    issuingSystemId: issuer,
    isAccredited: publicKey.isAccredited ?? false,
    signCleartext116: () =>
      Effect.fail(
        new Rsps3001Error({
          reasonCode: "signing_unsupported",
          detail: `Public-key verifier "${publicKey.keyId}" cannot sign payloads`,
        }),
      ),
    verifyCiphertext128: (input) =>
      Effect.suspend(() => {
        if (input.issuingSystemId.toUpperCase() !== issuer) {
          return Effect.fail(
            new Rsps3001Error({
              reasonCode: "issuer_key_mismatch",
              detail: `Verifier key "${publicKey.keyId}" is bound to "${issuer}", got "${input.issuingSystemId}"`,
            }),
          );
        }
        if (input.ciphertext128.length !== RSPS3001_RSA_BLOCK_BYTES) {
          return Effect.fail(
            new Rsps3001Error({
              reasonCode: "invalid_ciphertext_length",
              detail: `Expected ${RSPS3001_RSA_BLOCK_BYTES}-byte RSA block, got ${input.ciphertext128.length}`,
            }),
          );
        }
        cachedN ??= BigInt(`0x${publicKey.modulusHex.replace(/\s+/g, "")}`);
        const c = bytesToBigInt(input.ciphertext128);
        if (c >= cachedN) {
          return Effect.fail(
            new Rsps3001Error({
              reasonCode: "invalid_signature",
              detail: "Ciphertext integer exceeds RSA modulus",
            }),
          );
        }
        const recovered = bigIntToFixedBytes(
          modPow(c, publicKey.publicExponent, cachedN),
          RSPS3001_RSA_BLOCK_BYTES,
        );
        const cleartext = pkcs1v15Unpad(recovered);
        if (cleartext === null) {
          return Effect.fail(
            new Rsps3001Error({
              reasonCode: "invalid_signature",
              detail: "RSA-1024 PKCS#1 v1.5 signature unwrap failed",
            }),
          );
        }
        return Effect.succeed(cleartext);
      }),
  };
}

// ---------------------------------------------------------------------------
// Header Parser, Full 233-Char Type 06 Encoder & Verifier / Inspector Decoder
// ---------------------------------------------------------------------------

/** Parses and validates the 15-char RSPS3001 §4.3 Type 06 header and Base26 body. */
export const parseRsps3001Header = heraFn("Rsps3001.parseHeader")(function* (barcode: string) {
  if (barcode.length < RSPS3001_BARCODE_LENGTH) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_barcode_length",
      detail: `RSPS3001 Type 06 barcode must be at least ${RSPS3001_BARCODE_LENGTH} chars, got ${barcode.length}`,
    });
  }
  if (barcode.length > RSPS3001_MAX_PRACTICAL_BARCODE_LENGTH) {
    return yield* new Rsps3001Error({
      reasonCode: "barcode_too_long",
      detail: `Barcode length ${barcode.length} exceeds RSPS3001 §3.5.2 maximum of ${RSPS3001_MAX_PRACTICAL_BARCODE_LENGTH}`,
    });
  }
  const barcodeType = barcode.slice(0, 2);
  if (barcodeType !== "06") {
    return yield* new Rsps3001Error({
      reasonCode: "unsupported_barcode_type",
      detail: `Expected RSPS3001 Type "06", got "${barcodeType}"`,
    });
  }
  const utnSequence9 = barcode.slice(2, 11);
  if (!UTN_SEQ_RE.test(utnSequence9)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_utn_sequence",
      detail: `Header UTN sequence "${utnSequence9}" must be 9 uppercase alphanumeric chars`,
    });
  }
  const checksum = barcode.slice(11, 12);
  const versionChar = barcode.slice(12, 13);
  const versionNumber = Number.parseInt(versionChar, 16);
  if (!/^[0-9A-F]$/.test(versionChar) || !Number.isSafeInteger(versionNumber)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_version_number",
      detail: `Header VersionNumber "${versionChar}" is invalid`,
    });
  }
  const issuingSystemId = barcode.slice(13, 15);
  if (!ISSUER_ID_RE.test(issuingSystemId)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_issuing_system_id",
      detail: `Header IssuingSystemID "${issuingSystemId}" must be 2 uppercase alphanumeric chars`,
    });
  }
  const base26Payload = barcode.slice(RSPS3001_HEADER_LENGTH);
  if (base26Payload.length < RSPS3001_BASE26_PAYLOAD_LENGTH || !BASE26_RE.test(base26Payload)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_base26",
      detail: `Signed Base26 payload must be at least ${RSPS3001_BASE26_PAYLOAD_LENGTH} uppercase A-Z chars`,
    });
  }
  return {
    barcodeType: "06",
    utnSequence9,
    checksum,
    versionNumber,
    issuingSystemId,
    utn: `${issuingSystemId}${utnSequence9}`,
    header15: barcode.slice(0, RSPS3001_HEADER_LENGTH),
    base26Payload,
  } satisfies Rsps3001ParsedHeader;
});

/**
 * Encodes and cryptographically signs an RSPS3001 v03-00 Type 06 barcode (exact 233 chars
 * without optional Additional Data Blocks) through the supplied `RspSigningPort`.
 */
export const encodeRsps3001Type06 = heraFn("Rsps3001.encodeType06")(function* (input: {
  readonly issuingSystemId: string;
  readonly payload: Rsps3001Type06Payload;
  readonly additionalDataBlocks?: Uint8Array;
  readonly signer: RspSigningPort;
}) {
  const issuingSystemId = input.issuingSystemId.toUpperCase();
  if (!ISSUER_ID_RE.test(issuingSystemId)) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_issuing_system_id",
      detail: `IssuingSystemID must be 2 uppercase alphanumeric chars, got "${issuingSystemId}"`,
    });
  }
  if (!input.signer.isAccredited && issuingSystemId !== TEST_ISSUING_SYSTEM_ID) {
    return yield* new Rsps3001Error({
      reasonCode: "unaccredited_issuer_forbidden",
      detail: `Unaccredited signer "${input.signer.keyId}" forbids IssuingSystemID "${issuingSystemId}" (must be "${TEST_ISSUING_SYSTEM_ID}")`,
    });
  }
  const checksum = (input.payload.checksum ?? "0").toUpperCase();
  const versionNumber = input.payload.versionNumber ?? 0;
  const versionChar = versionNumber.toString(16).toUpperCase();
  const utnSequence9 = input.payload.utnSequence9.toUpperCase();
  const utn = `${issuingSystemId}${utnSequence9}`;

  const { rawBytes108, seal8, cleartext116 } = yield* buildRsps3001Cleartext116(input.payload);
  const ciphertext128 = yield* input.signer.signCleartext116({
    issuingSystemId,
    utn,
    cleartext116,
  });

  if (ciphertext128.length !== RSPS3001_RSA_BLOCK_BYTES) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_ciphertext_length",
      detail: `Signer returned ${ciphertext128.length} bytes instead of ${RSPS3001_RSA_BLOCK_BYTES}`,
    });
  }

  let wireBytes: Uint8Array = ciphertext128;
  if (input.additionalDataBlocks && input.additionalDataBlocks.length > 0) {
    wireBytes = new Uint8Array(ciphertext128.length + input.additionalDataBlocks.length);
    wireBytes.set(ciphertext128, 0);
    wireBytes.set(input.additionalDataBlocks, ciphertext128.length);
  }

  const base26Payload = encodeRsps3001Base26(wireBytes);
  const header15 = `06${utnSequence9}${checksum}${versionChar}${issuingSystemId}`;
  const barcode = `${header15}${base26Payload}`;
  if (barcode.length > RSPS3001_MAX_PRACTICAL_BARCODE_LENGTH) {
    return yield* new Rsps3001Error({
      reasonCode: "barcode_too_long",
      detail: `Encoded barcode (${barcode.length} chars) exceeds RSPS3001 §3.5.2 300-char limit`,
    });
  }

  return {
    barcode,
    header15,
    base26Payload,
    utn,
    ubi: formatRsps3001Ubi(utn, input.payload.couponType),
    issuingSystemId,
    keyId: input.signer.keyId,
    isAccredited: input.signer.isAccredited,
    unaccreditedTestWatermark: input.signer.isAccredited ? null : TEST_UNACCREDITED_WATERMARK_BANNER,
    rawBytes108,
    sha256SealHex: bytesToHexUpper(seal8),
    ciphertext128,
  } satisfies Rsps3001EncodedBarcode;
});

function buildBitfieldInspection(
  header: Rsps3001ParsedHeader,
  payload: Rsps3001Type06Payload,
  sha256SealHex: string,
  startDateIso: string,
  timeValidFromHhmm: string,
): readonly Rsps3001BitfieldEntry[] {
  const rows: Rsps3001BitfieldEntry[] = [
    {
      bitRange: "hdr 0..14",
      field: "Type 06 Header (15 chars)",
      raw: header.header15,
      decoded: `Type 06 · UTN ${header.utn} · Issuer ${header.issuingSystemId}`,
      specRef: "RSPS3001 §4.3",
    },
    {
      bitRange: "0..7",
      field: "RSP Header Flags",
      raw: [
        payload.mandatoryManualCheck ? 1 : 0,
        payload.multipleSupplements ? 1 : 0,
        payload.onPaperOrScreen ? 1 : 0,
        (payload.staticDynamicIndicator ?? 1).toString(2).padStart(2, "0"),
        payload.nonRevenue ? 1 : 0,
        payload.rfuFlag ? 1 : 0,
        payload.hasDiscountCardNumber ? 1 : 0,
      ].join(""),
      decoded: `manualCheck=${Boolean(payload.mandatoryManualCheck)} onScreen=${Boolean(payload.onPaperOrScreen)}`,
      specRef: "RSPS3001 App A #1-6",
    },
    {
      bitRange: "8..71",
      field: "UTN Sequence / Checksum / Version",
      raw: `${payload.utnSequence9}/${payload.checksum ?? "0"}/${payload.versionNumber ?? 0}`,
      decoded: `${header.issuingSystemId}${payload.utnSequence9} (UBI ${formatRsps3001Ubi(header.utn, payload.couponType)})`,
      specRef: "RSPS3001 §2.6 & App A #7-9",
    },
    {
      bitRange: "72",
      field: "Travel Class",
      raw: payload.travelClass === "standard" ? "1" : "0",
      decoded: payload.travelClass === "standard" ? "Standard (1)" : "First (0)",
      specRef: "RSPS3001 App A #10",
    },
    {
      bitRange: "73..108",
      field: "LTOT / FTOT Ticket Type",
      raw: `${payload.lennonTicketType}/${payload.fareTicketType}`,
      decoded: `LENNON=${payload.lennonTicketType} · Fare=${payload.fareTicketType}`,
      specRef: "RSPS3001 App A #11-12",
    },
    {
      bitRange: "109..180",
      field: "Origin / Destination / Selling NLC",
      raw: `${payload.originNlc}->${payload.destinationNlc} (${payload.sellingNlc})`,
      decoded: `Origin ${payload.originNlc} -> Dest ${payload.destinationNlc} · Seller ${payload.sellingNlc}`,
      specRef: "RSPS3001 App A #13-15",
    },
    {
      bitRange: "181..183",
      field: "Passenger & Coupon Type",
      raw: `${payload.passengerType === "child" ? 1 : 0}/${COUPON_TO_CODE[payload.couponType]}`,
      decoded: `${payload.passengerType} · ${payload.couponType}`,
      specRef: "RSPS3001 §2.6.6 & App A #16-17",
    },
    {
      bitRange: "184..210",
      field: "Discount Status & Route Code",
      raw: `${payload.discountStatusCode}/${String(payload.routeCode).padStart(5, "0")}`,
      decoded: `DiscountStatus=${payload.discountStatusCode} · Route=${String(payload.routeCode).padStart(5, "0")}`,
      specRef: "RSPS3001 App A #18-19",
    },
    {
      bitRange: "211..237",
      field: "Start Date & Departure Time",
      raw: `${payload.startDateDays}/${payload.timeValidFromMinutes}/${payload.departTimeFlag}`,
      decoded: `${startDateIso} ${timeValidFromHhmm} (${payload.departTimeFlag})`,
      specRef: "RSPS3001 App A #20-22",
    },
    {
      bitRange: "329..371",
      field: "Restriction, Via London & OSI NLC",
      raw: `${payload.restrictionCode ?? "-"}/${payload.viaLondon ? 1 : 0}/${payload.osiNlc ?? "-"}`,
      decoded: `Restriction=${payload.restrictionCode ?? "none"} · ViaLondon=${Boolean(payload.viaLondon)}`,
      specRef: "RSPS3001 App A #26-28",
    },
  ];

  if (payload.purchaseDetails) {
    rows.push({
      bitRange: "390..511",
      field: "Purchase Details (Minted<Pence>)",
      raw: `${payload.purchaseDetails.purchasePricePence}p/${payload.purchaseDetails.daysValid}d`,
      decoded: `${formatGbp(payload.purchaseDetails.purchasePricePence)} (${payload.purchaseDetails.purchasePricePence}p) · Ref=${payload.purchaseDetails.purchaseReferenceCode ?? "-"} · Valid ${payload.purchaseDetails.daysValid}d`,
      specRef: "RSPS3001 App A #36-44",
    });
  }

  rows.push({
    bitRange: "864..927",
    field: "SHA-256 MSB-8 Seal",
    raw: sha256SealHex,
    decoded: "Verified (constant-time SHA-256 match)",
    specRef: "RSPS3001 §3.3.3",
  });

  return rows;
}

/**
 * Decodes, decrypts, verifies, and inspects a 233+ character FOIA RSPS3001 v03-00 Type 06
 * barcode per RSPS3001 §3.8. Fails closed on malformed header/Base26, live TOC impersonation
 * (unless `allowNonTestIssuer: true` for spec/accredited key verification), RSA verification
 * failure, SHA-256 8-byte seal mismatch, or header-vs-payload UTN/checksum/version tampering.
 */
export const decodeRsps3001Type06 = heraFn("Rsps3001.decodeType06")(function* (input: {
  readonly barcode: string;
  readonly verifier: RspSigningPort;
  readonly allowNonTestIssuer?: boolean;
}) {
  const header = yield* parseRsps3001Header(input.barcode);

  if (!input.allowNonTestIssuer && header.issuingSystemId !== TEST_ISSUING_SYSTEM_ID) {
    const isLiveToc = LIVE_TOC_ISSUING_SYSTEM_IDS.has(header.issuingSystemId);
    return yield* new Rsps3001Error({
      reasonCode: isLiveToc ? "live_toc_impersonation_forbidden" : "unaccredited_issuer_forbidden",
      detail: `Unaccredited verifier rejects IssuingSystemID "${header.issuingSystemId}" (expected "${TEST_ISSUING_SYSTEM_ID}")`,
    });
  }

  const wireBytes = yield* decodeRsps3001Base26(header.base26Payload);
  if (wireBytes.length < RSPS3001_RSA_BLOCK_BYTES) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_ciphertext_length",
      detail: `Base26 decoded to ${wireBytes.length} bytes, fewer than ${RSPS3001_RSA_BLOCK_BYTES}`,
    });
  }

  const ciphertext128 = wireBytes.subarray(0, RSPS3001_RSA_BLOCK_BYTES);
  const additionalDataBlocks = wireBytes.subarray(RSPS3001_RSA_BLOCK_BYTES);

  const cleartext116 = yield* input.verifier.verifyCiphertext128({
    issuingSystemId: header.issuingSystemId,
    ciphertext128,
  });
  if (cleartext116.length !== RSPS3001_CLEARTEXT_BYTES) {
    return yield* new Rsps3001Error({
      reasonCode: "invalid_cleartext_length",
      detail: `Verifier returned ${cleartext116.length} bytes instead of ${RSPS3001_CLEARTEXT_BYTES}`,
    });
  }

  const rawBytes108 = cleartext116.subarray(0, RSPS3001_RAW_DATA_BYTES);
  const embeddedSeal8 = cleartext116.subarray(RSPS3001_RAW_DATA_BYTES, RSPS3001_CLEARTEXT_BYTES);
  const recomputedSeal8 = yield* computeRsps3001Sha256Seal(rawBytes108);

  if (!constantTimeEqual(embeddedSeal8, recomputedSeal8)) {
    return yield* new Rsps3001Error({
      reasonCode: "sha256_seal_mismatch",
      detail: "Embedded 8-byte SHA-256 seal does not match recomputed payload hash",
    });
  }

  const payload = yield* unpackRsps3001Type06Payload(rawBytes108);

  // RSPS3001 §3.8.1.5: Header UTN/checksum/version MUST match signed encrypted payload.
  if (
    payload.utnSequence9 !== header.utnSequence9 ||
    (payload.checksum ?? "0") !== header.checksum ||
    (payload.versionNumber ?? 0) !== header.versionNumber
  ) {
    return yield* new Rsps3001Error({
      reasonCode: "header_payload_mismatch",
      detail: `Header (${header.utnSequence9}/${header.checksum}/${header.versionNumber}) diverges from signed payload (${payload.utnSequence9}/${payload.checksum ?? "0"}/${payload.versionNumber ?? 0})`,
    });
  }

  const startDateIso = rsps3001DaysToIsoDate(payload.startDateDays);
  const timeValidFromHhmm = rsps3001MinutesToHhmm(payload.timeValidFromMinutes);
  const purchaseDateIso = payload.purchaseDetails
    ? rsps3001DaysToIsoDate(payload.purchaseDetails.purchaseDateDays)
    : null;
  const purchaseTimeHhmm = payload.purchaseDetails
    ? rsps3001MinutesToHhmm(payload.purchaseDetails.purchaseTimeMinutes)
    : null;
  const sha256SealHex = bytesToHexUpper(embeddedSeal8);
  const isUnaccreditedTestTicket =
    !input.verifier.isAccredited || header.issuingSystemId === TEST_ISSUING_SYSTEM_ID;

  return {
    barcode: input.barcode,
    utn: header.utn,
    ubi: formatRsps3001Ubi(header.utn, payload.couponType),
    header,
    payload,
    startDateIso,
    timeValidFromHhmm,
    purchaseDateIso,
    purchaseTimeHhmm,
    rawBytes108Hex: bytesToHexUpper(rawBytes108),
    sha256SealHex,
    additionalDataBlocksHex: bytesToHexUpper(additionalDataBlocks),
    keyId: input.verifier.keyId,
    isUnaccreditedTestTicket,
    watermark: isUnaccreditedTestTicket ? TEST_UNACCREDITED_WATERMARK_BANNER : null,
    bitfieldInspection: buildBitfieldInspection(
      header,
      payload,
      sha256SealHex,
      startDateIso,
      timeValidFromHhmm,
    ),
  } satisfies Rsps3001DecodedBarcode;
});
