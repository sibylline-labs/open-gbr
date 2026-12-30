/**
 * Thin browser-safe eTicket adapter delegating 100% of FOIA `RSPS3001` v03-00 Type 06
 * signing/verification, ISO/IEC 24778 Full Aztec SVG rendering, and `RSPS3030` PDF 1.4 /
 * Apple Wallet `.pkpass` / Google Wallet fulfilment directly to `@open-gbr/rail-core`.
 *
 * Strictly unaccredited `ZZ` test specimens (`TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`).
 * Zero duplicated barcode codecs or MAC logic live in `apps/web`.
 */

import * as Effect from "effect/Effect";
import {
  buildRsps3030DisplayModel,
  buildRsps3030GoogleWalletPass,
  buildRsps3030Pkpass,
  bytesToHexUpper,
  decodeRsps3001Type06,
  encodeAztecMatrix,
  encodeRsps3001Type06,
  forgeHeaderLiveTocIssuer,
  formatGbp,
  formatRsps3001Ubi,
  hhmmToRsps3001Minutes,
  isoDateToRsps3001Days,
  mintMintedPence,
  packRsps3001Type06Payload,
  renderRsps3001AztecSvg,
  renderRsps3030Pdf,
  RSPS3001_SPEC_VERSION,
  RspTestSigner,
  tamperBase26PayloadChar,
  tamperHeaderUtnSequence,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  verifyAztecSymbolIntegrity,
  type AztecSymbol,
  type CouponType,
  type Pence,
  type Rsps3001BitfieldEntry,
  type Rsps3001Error,
  type Rsps3001Type06Payload,
  type Rsps3030DisplayModel,
  type Rsps3030Format,
  type Rsps3030GoogleWalletPass,
  type Rsps3030ItineraryLeg,
  type Rsps3030PdfArtifact,
  type Rsps3030PkpassArtifact,
  type Rsps3030RenderInput,
  type Rsps3001TravelClass,
} from "@open-gbr/rail-core";

export type { CouponType, Rsps3001TravelClass };

export type WebTamperMode = "none" | "mutate-base26" | "forge-live-toc" | "mutate-header-utn";

export interface WebSpecimenTicketInput {
  readonly sequence9: string;
  readonly originNlc: string;
  readonly destinationNlc: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly originName: string;
  readonly destinationName: string;
  readonly ticketTypeCode: string;
  readonly ticketTypeName: string;
  readonly travelClass: Rsps3001TravelClass;
  readonly couponType: CouponType;
  readonly farePence: Pence;
  readonly validFromDate: string;
  readonly departureTime: string;
  readonly restrictionCode?: string;
  readonly railcardLabel?: string;
  readonly itineraryLegs?: readonly Rsps3030ItineraryLeg[];
}

/** The same journey as another kind of ticket, with sample reservations where the format needs them. */
export function asSpecimenFormat(input: WebSpecimenTicketInput, format: Rsps3030Format): WebSpecimenTicketInput {
  const { itineraryLegs: _legs, ...ticket } = input;
  if (format === "D01") return { ...ticket, ticketTypeCode: "SDS", ticketTypeName: "Anytime Day Single" };
  const advance = { ...ticket, ticketTypeCode: "ADV", ticketTypeName: "Advance Single" };
  const [hour = "0", minute = "00"] = input.departureTime.split(":");
  const hoursLater = (hours: number) => `${String((Number(hour) + hours) % 24).padStart(2, "0")}:${minute}`;
  const start = {
    departureTime: input.departureTime,
    tocName: "Great Western Railway",
    fromName: input.originName,
    fromCrs: input.originCrs,
  };
  const end = { toName: input.destinationName, toCrs: input.destinationCrs };
  const change = { name: "Bristol Parkway", crs: "BPW" };
  return {
    ...advance,
    itineraryLegs:
      format === "D10"
        ? [{ ...start, ...end, arrivalTime: hoursLater(2), coach: "B", seat: "27B" }]
        : [
            { ...start, toName: change.name, toCrs: change.crs, arrivalTime: hoursLater(1), coach: "D", seat: "12B" },
            {
              departureTime: hoursLater(2),
              tocName: "Great Western Railway",
              fromName: change.name,
              fromCrs: change.crs,
              ...end,
              arrivalTime: hoursLater(3),
            },
          ],
  };
}

export interface SpecimenBitfieldRow {
  readonly bitRange: string;
  readonly field: string;
  readonly raw: string;
  readonly decoded: string;
  readonly specRef: string;
  readonly tampered: boolean;
}

export interface SpecimenInspectionState {
  readonly phase: "preview" | "verified";
  readonly utn: string;
  readonly ubi: string;
  readonly issuingSystemId: string;
  readonly keyId: string;
  readonly specVersion: string;
  readonly watermark: string;
  readonly barcode: string;
  readonly rawBytes108Hex: string;
  readonly sha256SealHex: string;
  readonly valid: boolean;
  readonly tamperMode: WebTamperMode;
  readonly rejectionCode: string | null;
  readonly rejectionDetail: string | null;
  readonly aztecSvg: string | null;
  readonly aztecSymbol: AztecSymbol;
  readonly aztecIntegrityValid: boolean;
  readonly fields: readonly SpecimenBitfieldRow[];
}

const TEST_SIGNER = new RspTestSigner();

function sanitizeSequence9(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(9, "0").slice(0, 9);
}

function sanitizeNlc(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(4, "0").slice(0, 4);
}

function sanitizeTicketCode(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3);
  return clean.length > 0 ? clean : "SDS";
}

function buildPayloadSync(input: WebSpecimenTicketInput): Rsps3001Type06Payload {
  const utnSequence9 = sanitizeSequence9(input.sequence9);
  const originNlc = sanitizeNlc(input.originNlc);
  const destinationNlc = sanitizeNlc(input.destinationNlc);
  const ticketCode = sanitizeTicketCode(input.ticketTypeCode);
  const clampedPence = Math.max(0, Math.min(2_097_151, Math.trunc(input.farePence)));
  const purchasePricePence = Effect.runSync(mintMintedPence(clampedPence));
  const startDateDays = Effect.runSync(
    isoDateToRsps3001Days(input.validFromDate).pipe(Effect.orElseSucceed(() => 10968)),
  );
  const timeValidFromMinutes = Effect.runSync(
    hhmmToRsps3001Minutes(input.departureTime).pipe(Effect.orElseSucceed(() => 558)),
  );
  const restriction = input.restrictionCode
    ? input.restrictionCode.toUpperCase().replace(/[^A-Z0-9 ]/g, "").slice(0, 3)
    : undefined;

  return {
    onPaperOrScreen: true,
    staticDynamicIndicator: 1,
    hasDiscountCardNumber: Boolean(input.railcardLabel),
    utnSequence9,
    checksum: "0",
    versionNumber: 0,
    travelClass: input.travelClass,
    lennonTicketType: ticketCode,
    fareTicketType: ticketCode,
    originNlc,
    destinationNlc,
    sellingNlc: originNlc,
    passengerType: "adult",
    couponType: input.couponType,
    discountStatusCode: input.railcardLabel ? 40 : 0,
    routeCode: 0,
    startDateDays,
    timeValidFromMinutes,
    departTimeFlag: "suggested",
    ...(restriction ? { restrictionCode: restriction } : {}),
    viaLondon: false,
    bidirectional: false,
    noIpeFlag: true,
    purchaseDetails: {
      purchaseDateDays: startDateDays,
      purchaseTimeMinutes: Math.max(0, timeValidFromMinutes - 30),
      purchasePricePence,
      discounted: Boolean(input.railcardLabel),
      validityCode: "01",
      purchaseReferenceCode: "GBR00001",
      daysValid: 1,
      additionalAdults: 0,
      additionalChildren: 0,
    },
    retailerFreeUse: "TEST UNACCREDITED ZZ",
  };
}

function buildRenderInput(input: WebSpecimenTicketInput, barcode: string, utn: string, ubi: string): Rsps3030RenderInput {
  const clampedPence = Math.max(0, Math.min(2_097_151, Math.trunc(input.farePence)));
  const farePence = Effect.runSync(mintMintedPence(clampedPence));
  return {
    barcode,
    utn,
    ubi,
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    isAccredited: false,
    originCrs: input.originCrs.toUpperCase(),
    destinationCrs: input.destinationCrs.toUpperCase(),
    originName: input.originName,
    destinationName: input.destinationName,
    originNlc: sanitizeNlc(input.originNlc),
    destinationNlc: sanitizeNlc(input.destinationNlc),
    ticketTypeCode: sanitizeTicketCode(input.ticketTypeCode),
    ticketTypeName: input.ticketTypeName,
    routeDescription: "Any Permitted",
    travelClass: input.travelClass,
    passengerType: "adult",
    couponType: input.couponType,
    validFromDate: input.validFromDate,
    validUntilDate: input.validFromDate,
    departureTime: input.departureTime,
    farePence,
    ...(input.restrictionCode ? { restrictionCode: input.restrictionCode } : {}),
    ...(input.railcardLabel ? { railcardLabel: input.railcardLabel } : {}),
    ...(input.itineraryLegs ? { itineraryLegs: input.itineraryLegs } : {}),
    purchaseReference: "GBR00001",
  };
}

/** The specimen as its ticket shows it, from the same input its PDF and pass are made of. */
export const specimenDisplay = (
  input: WebSpecimenTicketInput,
  { barcode, utn, ubi }: Pick<SpecimenInspectionState, "barcode" | "utn" | "ubi">,
): Rsps3030DisplayModel => buildRsps3030DisplayModel(buildRenderInput(input, barcode, utn, ubi));

function markTamperedRows(
  rows: readonly Rsps3001BitfieldEntry[],
  tamperMode: WebTamperMode,
): readonly SpecimenBitfieldRow[] {
  return rows.map((row) => ({
    ...row,
    tampered:
      (tamperMode === "forge-live-toc" && row.bitRange === "hdr 0..14") ||
      (tamperMode === "mutate-header-utn" &&
        (row.bitRange === "hdr 0..14" || row.bitRange === "8..71")) ||
      (tamperMode === "mutate-base26" && row.bitRange === "864..927"),
  }));
}

/**
 * Deterministic synchronous preview using real `@open-gbr/rail-core` bit-packing
 * (`packRsps3001Type06Payload`) and ISO/IEC 24778 Full Aztec matrix encoding (`encodeAztecMatrix`)
 * so SSR and initial hydration stay 100% identical before async WebCrypto RSA/SHA-256 verification.
 */
export function buildSyncSpecimenPreview(input: WebSpecimenTicketInput): SpecimenInspectionState {
  const payload = buildPayloadSync(input);
  const rawBytes108 = Effect.runSync(packRsps3001Type06Payload(payload));
  const utn = `${TEST_ISSUING_SYSTEM_ID}${payload.utnSequence9}`;
  const ubi = formatRsps3001Ubi(utn, payload.couponType);
  const header15 = `06${payload.utnSequence9}00${TEST_ISSUING_SYSTEM_ID}`;
  const previewBarcode = `${header15}${"A".repeat(218)}`;
  const rendered = Effect.runSync(
    renderRsps3001AztecSvg({
      barcode: previewBarcode,
      utn,
      issuingSystemId: TEST_ISSUING_SYSTEM_ID,
      isAccredited: false,
    }),
  );

  const fields: SpecimenBitfieldRow[] = [
    {
      bitRange: "hdr 0..14",
      field: "Type 06 Header (15 chars)",
      raw: header15,
      decoded: `Type 06 · UTN ${utn} · Issuer ${TEST_ISSUING_SYSTEM_ID}`,
      specRef: "RSPS3001 §4.3",
      tampered: false,
    },
    {
      bitRange: "8..71",
      field: "UTN Sequence / Checksum / Version",
      raw: `${payload.utnSequence9}/0/0`,
      decoded: `${utn} (UBI ${ubi})`,
      specRef: "RSPS3001 §2.6 & App A #7-9",
      tampered: false,
    },
    {
      bitRange: "72",
      field: "Travel Class",
      raw: payload.travelClass === "standard" ? "1" : "0",
      decoded: payload.travelClass === "standard" ? "Standard (1)" : "First (0)",
      specRef: "RSPS3001 App A #10",
      tampered: false,
    },
    {
      bitRange: "73..108",
      field: "LTOT / FTOT Ticket Type",
      raw: `${payload.lennonTicketType}/${payload.fareTicketType}`,
      decoded: `LENNON=${payload.lennonTicketType} · Fare=${payload.fareTicketType}`,
      specRef: "RSPS3001 App A #11-12",
      tampered: false,
    },
    {
      bitRange: "109..180",
      field: "Origin / Destination / Selling NLC",
      raw: `${payload.originNlc}->${payload.destinationNlc} (${payload.sellingNlc})`,
      decoded: `Origin ${payload.originNlc} (${input.originCrs}) -> Dest ${payload.destinationNlc} (${input.destinationCrs})`,
      specRef: "RSPS3001 App A #13-15",
      tampered: false,
    },
    {
      bitRange: "390..511",
      field: "Purchase Details (Minted<Pence>)",
      raw: `${payload.purchaseDetails?.purchasePricePence ?? 0}p/1d`,
      decoded: `${formatGbp((payload.purchaseDetails?.purchasePricePence ?? 0) as Pence)} (${payload.purchaseDetails?.purchasePricePence ?? 0}p)`,
      specRef: "RSPS3001 App A #36-44",
      tampered: false,
    },
  ];

  return {
    phase: "preview",
    utn,
    ubi,
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    keyId: TEST_SIGNER.keyId,
    specVersion: RSPS3001_SPEC_VERSION,
    watermark: TEST_UNACCREDITED_WATERMARK_BANNER,
    barcode: previewBarcode,
    rawBytes108Hex: bytesToHexUpper(rawBytes108),
    sha256SealHex: "PENDING",
    valid: true,
    tamperMode: "none",
    rejectionCode: null,
    rejectionDetail: null,
    aztecSvg: rendered.svg,
    aztecSymbol: rendered.symbol,
    aztecIntegrityValid: true,
    fields,
  };
}

/**
 * Full cryptographic FOIA `RSPS3001` v03-00 Type 06 sign, optional tamper mutation,
 * fail-closed RSA-1024 + SHA-256 verification, and ISO/IEC 24778 Full Aztec SVG render
 * executing directly via `@open-gbr/rail-core`.
 */
export async function inspectSpecimenTicket(
  input: WebSpecimenTicketInput,
  tamperMode: WebTamperMode = "none",
): Promise<SpecimenInspectionState> {
  const payload = buildPayloadSync(input);
  const encoded = await Effect.runPromise(
    encodeRsps3001Type06({
      issuingSystemId: TEST_ISSUING_SYSTEM_ID,
      payload,
      signer: TEST_SIGNER,
    }),
  );

  // Clean decode gives us the authoritative 12-row bitfield decode table even when tampered below.
  const cleanDecoded = await Effect.runPromise(
    decodeRsps3001Type06({
      barcode: encoded.barcode,
      verifier: TEST_SIGNER,
    }),
  );

  let wireBarcode = encoded.barcode;
  let wireIssuer: string = encoded.issuingSystemId;
  let wireUtn: string = encoded.utn;

  if (tamperMode === "mutate-base26") {
    wireBarcode = tamperBase26PayloadChar(encoded.barcode);
  } else if (tamperMode === "forge-live-toc") {
    wireBarcode = forgeHeaderLiveTocIssuer(encoded.barcode, "GW");
    wireIssuer = "GW";
    wireUtn = `GW${payload.utnSequence9}`;
  } else if (tamperMode === "mutate-header-utn") {
    wireBarcode = tamperHeaderUtnSequence(encoded.barcode, "999999999");
    wireUtn = `${TEST_ISSUING_SYSTEM_ID}999999999`;
  }

  const verifyOutcome = await Effect.runPromise(
    decodeRsps3001Type06({
      barcode: wireBarcode,
      verifier: TEST_SIGNER,
    }).pipe(
      Effect.map((decoded) => ({ ok: true as const, decoded })),
      Effect.catch((error: Rsps3001Error) => Effect.succeed({ ok: false as const, error })),
    ),
  );

  if (verifyOutcome.ok) {
    const decoded = verifyOutcome.decoded;
    const rendered = Effect.runSync(
      renderRsps3001AztecSvg({
        barcode: decoded.barcode,
        utn: decoded.utn,
        issuingSystemId: decoded.header.issuingSystemId,
        isAccredited: false,
      }),
    );
    const integrity = verifyAztecSymbolIntegrity(rendered.symbol);

    return {
      phase: "verified",
      utn: decoded.utn,
      ubi: decoded.ubi,
      issuingSystemId: decoded.header.issuingSystemId,
      keyId: decoded.keyId,
      specVersion: RSPS3001_SPEC_VERSION,
      watermark: decoded.watermark ?? TEST_UNACCREDITED_WATERMARK_BANNER,
      barcode: decoded.barcode,
      rawBytes108Hex: decoded.rawBytes108Hex,
      sha256SealHex: decoded.sha256SealHex,
      valid: integrity.valid,
      tamperMode,
      rejectionCode: integrity.valid ? null : "aztec_rs_syndrome_error",
      rejectionDetail: integrity.valid
        ? null
        : "ISO/IEC 24778 Reed-Solomon pixel verification failed",
      aztecSvg: rendered.svg,
      aztecSymbol: rendered.symbol,
      aztecIntegrityValid: integrity.valid,
      fields: markTamperedRows(decoded.bitfieldInspection, "none"),
    };
  }

  // Tampered barcode failed closed — extract typed Rsps3001Error from verified Effect failure.
  const rejectionCode = verifyOutcome.error.reasonCode || "rsps3001_verification_failed";
  const rejectionDetail =
    verifyOutcome.error.detail || "RSPS3001 barrier verifier rejected tampered barcode";

  const tamperedSymbol = Effect.runSync(encodeAztecMatrix(wireBarcode, { minEcPercent: 23 }));
  const fields = markTamperedRows(cleanDecoded.bitfieldInspection, tamperMode).map((row) => {
    if (tamperMode === "forge-live-toc" && row.bitRange === "hdr 0..14") {
      return {
        ...row,
        raw: wireBarcode.slice(0, 15),
        decoded: `FORGED LIVE TOC "${wireIssuer}" — REJECTED (${rejectionCode})`,
      };
    }
    if (tamperMode === "mutate-header-utn" && row.bitRange === "hdr 0..14") {
      return {
        ...row,
        raw: wireBarcode.slice(0, 15),
        decoded: `HEADER UTN MUTATED (${wireUtn}) != SIGNED PAYLOAD (${encoded.utn})`,
      };
    }
    if (tamperMode === "mutate-base26" && row.bitRange === "864..927") {
      return {
        ...row,
        decoded: `SIGNATURE / SHA-256 SEAL FAILED (${rejectionCode})`,
      };
    }
    return row;
  });

  return {
    phase: "verified",
    utn: wireUtn,
    ubi: formatRsps3001Ubi(wireUtn, payload.couponType),
    issuingSystemId: wireIssuer,
    keyId: TEST_SIGNER.keyId,
    specVersion: RSPS3001_SPEC_VERSION,
    watermark: TEST_UNACCREDITED_WATERMARK_BANNER,
    barcode: wireBarcode,
    rawBytes108Hex: bytesToHexUpper(encoded.rawBytes108),
    sha256SealHex: encoded.sha256SealHex,
    valid: false,
    tamperMode,
    rejectionCode,
    rejectionDetail,
    aztecSvg: null,
    aztecSymbol: tamperedSymbol,
    aztecIntegrityValid: false,
    fields,
  };
}

/** Seals the specimen's barcode, and gathers what every file of the ticket is made from. */
async function sealedRenderInput(input: WebSpecimenTicketInput): Promise<Rsps3030RenderInput> {
  const { barcode, utn, ubi } = await Effect.runPromise(
    encodeRsps3001Type06({
      issuingSystemId: TEST_ISSUING_SYSTEM_ID,
      payload: buildPayloadSync(input),
      signer: TEST_SIGNER,
    }),
  );
  return buildRenderInput(input, barcode, utn, ubi);
}

/** Generates a real downloadable FOIA `RSPS3030` v05-02 `%PDF-1.4` specimen ticket via `@open-gbr/rail-core`. */
export async function generateSpecimenPdf(input: WebSpecimenTicketInput): Promise<Rsps3030PdfArtifact> {
  return Effect.runSync(renderRsps3030Pdf(await sealedRenderInput(input)));
}

/** Generates a real downloadable Apple Wallet `.pkpass` ZIP specimen bundle via `@open-gbr/rail-core`. */
export async function generateSpecimenPkpass(input: WebSpecimenTicketInput): Promise<Rsps3030PkpassArtifact> {
  return Effect.runPromise(buildRsps3030Pkpass(await sealedRenderInput(input)));
}

/** The specimen's Google Wallet class and object. Unsigned: only the gateway can hold an issuer's key. */
export async function generateSpecimenGoogleWalletPass(input: WebSpecimenTicketInput): Promise<Rsps3030GoogleWalletPass> {
  return Effect.runPromise(buildRsps3030GoogleWalletPass(await sealedRenderInput(input)));
}
