/**
 * `apps/tis` RSPS3001 v03-00 Type 06 signing layer (`RspTestSigner` -> `RspSigningPort`)
 * and `RSPS3030` multi-format eTicket fulfilment (Aztec SVG, PDF 1.4, Apple Wallet `.pkpass`).
 *
 * Strictly enforces RSPS3001 §3.7.2 single-seal semantics (one verified 233-char barcode
 * rendered identically across SVG, PDF, and `.pkpass`) and mandatory `ZZ` /
 * `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermarks.
 */

import { Effect, Layer } from "effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import {
  buildRsps3030Pkpass,
  bytesToHexUpper,
  decodeRsps3001Type06,
  encodeRsps3001Type06,
  isoDateToRsps3001Days,
  mintMintedPence,
  renderRsps3001AztecSvg,
  renderRsps3030Pdf,
  RspTestSigner,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
  ZERO_PENCE,
  type CouponType,
  type RenderedAztecSvg,
  type RspSigningPort as RailCoreRspSigningPort,
  type Rsps3001DecodedBarcode,
  type Rsps3001TravelClass,
  type Rsps3001Type06Payload,
  type Rsps3030ItineraryLeg,
  type Rsps3030PdfArtifact,
  type Rsps3030PkpassArtifact,
} from "../../../packages/rail-core/src/index.ts";
import type { RailTwinSuite, RspSignedBarcode } from "../../../packages/rail-twins/src/index.ts";
import {
  makeTwinBackedTisPortsLayer,
  RspSigningPort,
  RspSigningPortError,
  type TisPorts,
} from "./ports.ts";

// ---------------------------------------------------------------------------
// GB Station CRS -> NLC & Display Name Lookup (Corridor Reference Pack)
// ---------------------------------------------------------------------------

interface StationMeta {
  readonly nlc: string;
  readonly name: string;
}

const STATION_META_BY_CRS: Readonly<Record<string, StationMeta>> = {
  PAD: { nlc: "1072", name: "London Paddington" },
  RDG: { nlc: "3149", name: "Reading" },
  SWI: { nlc: "3335", name: "Swindon" },
  BPW: { nlc: "3230", name: "Bristol Parkway" },
  BRI: { nlc: "3231", name: "Bristol Temple Meads" },
  CDF: { nlc: "3087", name: "Cardiff Central" },
  SWA: { nlc: "3067", name: "Swansea" },
  OXF: { nlc: "3115", name: "Oxford" },
  KGX: { nlc: "6121", name: "London Kings Cross" },
  PBO: { nlc: "6153", name: "Peterborough" },
  YRK: { nlc: "8263", name: "York" },
  NCL: { nlc: "7728", name: "Newcastle" },
  EDB: { nlc: "9328", name: "Edinburgh" },
  EUS: { nlc: "1444", name: "London Euston" },
  MKC: { nlc: "1385", name: "Milton Keynes Central" },
  BHM: { nlc: "1127", name: "Birmingham New Street" },
  MAN: { nlc: "2968", name: "Manchester Piccadilly" },
};

function resolveStationMeta(crs: string): StationMeta {
  const upper = crs.toUpperCase();
  return STATION_META_BY_CRS[upper] ?? { nlc: "0000", name: upper };
}

// ---------------------------------------------------------------------------
// Pluggable RspSigningPort Layer Backed by Byte-Accurate RspTestSigner
// ---------------------------------------------------------------------------

/**
 * Provides `apps/tis`'s Effect `RspSigningPort` backed by a byte-accurate FOIA RSPS3001
 * v03-00 `RspTestSigner` (`ZZ` IssuingSystemID, 233-char Type 06 barcode, 128-byte RSA-1024
 * PKCS#1 v1.5 signature). Refuses any live TOC `IssuingSystemID` fail-closed.
 */
export function makeTestSignerRspSigningLayer(
  signer: RspTestSigner = new RspTestSigner(),
): Layer.Layer<RspSigningPort> {
  return Layer.succeed(
    RspSigningPort,
    RspSigningPort.of({
      signType06Barcode: (input) =>
        Effect.gen(function* () {
          const issuer = input.issuingSystemId.toUpperCase();
          const utn = input.utn.toUpperCase();
          if (issuer !== TEST_ISSUING_SYSTEM_ID || !utn.startsWith(TEST_ISSUING_SYSTEM_ID) || utn.length !== 11) {
            return yield* new RspSigningPortError({
              reasonCode: "unaccredited_issuer_mismatch",
              retryable: false,
            });
          }

          const farePence = yield* mintMintedPence(input.farePence).pipe(
            Effect.mapError(
              () => new RspSigningPortError({ reasonCode: "invalid_fare_pence", retryable: false }),
            ),
          );
          const startDateDays = yield* isoDateToRsps3001Days(input.validDate).pipe(
            Effect.mapError(
              () => new RspSigningPortError({ reasonCode: "invalid_valid_date", retryable: false }),
            ),
          );

          const origin = resolveStationMeta(input.originCrs);
          const destination = resolveStationMeta(input.destinationCrs);

          const payload: Rsps3001Type06Payload = {
            onPaperOrScreen: true,
            staticDynamicIndicator: 1,
            utnSequence9: utn.slice(2),
            checksum: "0",
            versionNumber: 0,
            travelClass: "standard",
            lennonTicketType: "SVR",
            fareTicketType: "SVR",
            originNlc: origin.nlc,
            destinationNlc: destination.nlc,
            sellingNlc: origin.nlc,
            passengerType: "adult",
            couponType: "single",
            discountStatusCode: 0,
            routeCode: 0,
            startDateDays,
            timeValidFromMinutes: 0,
            departTimeFlag: "none",
            noIpeFlag: true,
            purchaseDetails: {
              purchaseDateDays: startDateDays,
              purchaseTimeMinutes: 0,
              purchasePricePence: farePence,
              discounted: false,
              validityCode: "01",
              purchaseReferenceCode: utn.slice(3),
              daysValid: 1,
            },
          };

          const encoded = yield* encodeRsps3001Type06({
            issuingSystemId: TEST_ISSUING_SYSTEM_ID,
            payload,
            signer,
          }).pipe(
            Effect.mapError(
              (err) => new RspSigningPortError({ reasonCode: err.reasonCode, retryable: false }),
            ),
          );

          return {
            barcodeType: "06",
            utn: encoded.utn,
            issuingSystemId: TEST_ISSUING_SYSTEM_ID,
            keyId: encoded.keyId,
            signatureHex: bytesToHexUpper(encoded.ciphertext128),
            payload: encoded.barcode,
            unaccreditedTestWatermark: TEST_UNACCREDITED_WATERMARK_SHORT,
          } satisfies RspSignedBarcode;
        }),
    }),
  );
}

/**
 * Convenience `TisPorts` layer combining fault-injected RARS2/RCS/ToD/LENNON twins with
 * the byte-accurate `RspTestSigner` Type 06 barcode signer.
 */
export function makeTestSignerTisPortsLayer(
  twins: RailTwinSuite,
  signer: RspTestSigner = new RspTestSigner(),
): Layer.Layer<TisPorts> {
  return makeTwinBackedTisPortsLayer(twins, {
    rspSigningLayer: makeTestSignerRspSigningLayer(signer),
  });
}

// ---------------------------------------------------------------------------
// RSPS3030 Multi-Format eTicket Fulfilment & Verification Operations
// ---------------------------------------------------------------------------

export interface FulfilEticketRequest {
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
  /** Verifier bound to the signing key (defaults to `new RspTestSigner()`). */
  readonly verifier?: RailCoreRspSigningPort;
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

/**
 * Verifies a sealed 233-character RSPS3001 Type 06 barcode and fulfils it identically across
 * Aztec SVG, RSPS3030 PDF 1.4, and Apple Wallet `.pkpass` bundle (preserving RSPS3001 §3.7.2
 * single-seal integrity and mandatory `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`
 * watermarks). Fails closed if the barcode is tampered or impersonates a live TOC issuer.
 */
export const fulfilIssuedEticket = heraFn("Tis.fulfilIssuedEticket")(function* (
  request: FulfilEticketRequest,
) {
  const verifier = request.verifier ?? new RspTestSigner();
  const decoded = yield* decodeRsps3001Type06({
    barcode: request.barcode233,
    verifier,
  });

  const originMeta = resolveStationMeta(request.originCrs);
  const destMeta = resolveStationMeta(request.destinationCrs);
  const farePence = decoded.payload.purchaseDetails?.purchasePricePence ?? ZERO_PENCE;

  const aztecSvg = yield* renderRsps3001AztecSvg({
    barcode: decoded.barcode,
    utn: decoded.utn,
    issuingSystemId: decoded.header.issuingSystemId,
    isAccredited: !decoded.isUnaccreditedTestTicket,
  });

  const renderInput = {
    barcode: decoded.barcode,
    utn: decoded.utn,
    ubi: decoded.ubi,
    issuingSystemId: decoded.header.issuingSystemId,
    isAccredited: !decoded.isUnaccreditedTestTicket,
    originCrs: request.originCrs.toUpperCase(),
    destinationCrs: request.destinationCrs.toUpperCase(),
    originName: request.originName ?? originMeta.name,
    destinationName: request.destinationName ?? destMeta.name,
    originNlc: decoded.payload.originNlc,
    destinationNlc: decoded.payload.destinationNlc,
    ticketTypeCode: request.ticketTypeCode ?? decoded.payload.fareTicketType,
    ticketTypeName: request.ticketTypeName ?? decoded.payload.fareTicketType,
    routeDescription:
      request.routeDescription ??
      `Route ${String(decoded.payload.routeCode).padStart(5, "0")}`,
    travelClass: request.travelClass ?? decoded.payload.travelClass,
    passengerType: decoded.payload.passengerType,
    couponType: request.couponType ?? decoded.payload.couponType,
    validFromDate: decoded.startDateIso,
    validUntilDate: request.validUntilDate ?? decoded.startDateIso,
    ...(request.departureTime !== undefined ? { departureTime: request.departureTime } : {}),
    farePence,
    ...(decoded.payload.restrictionCode !== undefined
      ? { restrictionCode: decoded.payload.restrictionCode }
      : {}),
    ...(request.railcardLabel !== undefined ? { railcardLabel: request.railcardLabel } : {}),
    ...(decoded.payload.purchaseDetails?.purchaseReferenceCode !== undefined
      ? { purchaseReference: decoded.payload.purchaseDetails.purchaseReferenceCode }
      : {}),
    ...(request.itineraryLegs !== undefined ? { itineraryLegs: request.itineraryLegs } : {}),
  };

  const pdf = yield* renderRsps3030Pdf(renderInput);
  const pkpass = yield* buildRsps3030Pkpass(renderInput);

  return {
    utn: decoded.utn,
    ubi: decoded.ubi,
    barcode233: decoded.barcode,
    decoded,
    aztecSvg,
    pdf,
    pkpass,
    watermark: decoded.watermark,
  } satisfies FulfilledEticketBundle;
});

/**
 * Verifies an RSPS3001 Type 06 barcode at the TIS boundary, rejecting tampered payloads,
 * mismatched header/payload UTNs, and any live TOC `IssuingSystemID` impersonation.
 */
export const verifyEticketBarcode = heraFn("Tis.verifyEticketBarcode")(function* (input: {
  readonly barcode233: string;
  readonly verifier?: RailCoreRspSigningPort;
}) {
  const verifier = input.verifier ?? new RspTestSigner();
  return yield* decodeRsps3001Type06({
    barcode: input.barcode233,
    verifier,
  });
});
