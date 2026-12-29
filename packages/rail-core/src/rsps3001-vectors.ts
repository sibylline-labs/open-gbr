/**
 * Positive and negative golden vectors for FOIA `RSPS3001` v03-00 (26-Jun-2026) Type 06
 * eTickets — covering the official Appendix F.1/F.2, Appendix C.5, and §3.6.1 spec vectors
 * alongside Open GBR `ZZ` unaccredited UK rail corridor test vectors and tamper mutations.
 *
 * Pure zero-Node ES2023 data module.
 */

import type { Minted, Pence } from "./money.ts";
import {
  TEST_ISSUING_SYSTEM_ID,
  type Rsa1024PublicKey,
  type Rsps3001Type06Payload,
} from "./rsps3001.ts";

// ---------------------------------------------------------------------------
// 1. Official FOIA RSPS3001 v03-00 Spec Golden Vectors
// ---------------------------------------------------------------------------

/** Official RSPS3001 v03-00 §3.6.1 Base26 reference vector. */
export const RSPS3001_FOIA_BASE26_VECTOR = {
  bytesHex: "A5054B",
  base26: "TDTTKA",
} as const;

/** Official RSPS3001 v03-00 Appendix C.5 UTN sequence calculator reference vector. */
export const RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR = {
  dayOf5YearCycle: 592,
  machineNumber: 4722,
  transactionNumber: 13785,
  expectedSequence9: "C8F23B8HG",
} as const;

/** Official RSPS3001 v03-00 Appendix F.1 public test key (specimen only; never for travel). */
export const RSPS3001_FOIA_APPENDIX_F1_PUBLIC_KEY: Rsa1024PublicKey = {
  keyId: "foia-rsps3001-v03-00-appendix-f1",
  issuingSystemId: "MS",
  isAccredited: false,
  publicExponent: 65537n,
  modulusHex:
    "00eb8aebd600a8932858268c78c762358ae0867a5b550e76b9edc450064f5b33" +
    "6656ca25f58678138f4a4e8c9d6e80797e78cc4b5aef80e7a23e0c053f8c95e9" +
    "15436ce91b7a88669a780d1fa417a79546582e520f65fc582bf59ac5824ba608" +
    "a231fdc71ceabbd970dbcf9ce55d3c2055a0c46bdd7e7d5a52e61f877e4408af01",
};

/**
 * Official FOIA RSPS3001 v03-00 (26-Jun-2026) Appendix F.2 full 233-character specimen
 * ticket vector (15-char header + 218-char Base26 RSA-1024 PKCS#1 v1.5 block).
 */
export const RSPS3001_FOIA_APPENDIX_F2_VECTOR = {
  header15: "0600000011530MS",
  base26Payload:
    "KMUZPLCLWJWJENIQYWEMJMRSQIRNGIKCUIQNDFCNNUSIVIDSGVOOMZLVTVNNLJIHXPQLUMKG" +
    "SACYWRORIRQGULTWDHVEJBZUHVYVVDIJXIBZJZKHCAEAEYFEFRBXTCXXFHUXIQNHTBJGFWGU" +
    "CVMLDUSJXJZGRVJRMEGBUSYCAZSABIKFLVIHXNVOHVFPWDVKXBFJRXGVCPFGNEIYAPGFGWPP" +
    "HL",
  barcode233:
    "0600000011530MS" +
    "KMUZPLCLWJWJENIQYWEMJMRSQIRNGIKCUIQNDFCNNUSIVIDSGVOOMZLVTVNNLJIHXPQLUMKG" +
    "SACYWRORIRQGULTWDHVEJBZUHVYVVDIJXIBZJZKHCAEAEYFEFRBXTCXXFHUXIQNHTBJGFWGU" +
    "CVMLDUSJXJZGRVJRMEGBUSYCAZSABIKFLVIHXNVOHVFPWDVKXBFJRXGVCPFGNEIYAPGFGWPP" +
    "HL",
  rawBytes108Hex:
    "284104104104515530C50C39DF920A22C2AAA482A8A8C3000000086EB6340000" +
    "00000000000000000000001000000001813003D402E18000652CC8A49A8A8780" +
    "0000000000000000000000000000000000000000000000000000000000000000" +
    "000000000000000000000000",
  sha256SealHex: "E0F28D6324DC69BB",
  expectedPayload: {
    mandatoryManualCheck: false,
    multipleSupplements: false,
    onPaperOrScreen: true,
    staticDynamicIndicator: 1,
    nonRevenue: false,
    rfuFlag: false,
    hasDiscountCardNumber: false,
    utnSequence9: "000000115",
    checksum: "3",
    versionNumber: 0,
    travelClass: "standard",
    lennonTicketType: "BAA",
    fareTicketType: "SOR",
    originNlc: "0418",
    destinationNlc: "5520",
    sellingNlc: "5148",
    passengerType: "adult",
    couponType: "return",
    discountStatusCode: 0,
    routeCode: 0,
    startDateDays: 4317,
    timeValidFromMinutes: 867,
    departTimeFlag: "on_or_after",
    passengerId: 0,
    customerGender: 0,
    viaLondon: true,
    bidirectional: false,
    carnetCount: 0,
    limitedDurationCode: 0,
    noIpeFlag: true,
    purchaseDetails: {
      purchaseDateDays: 4864,
      purchaseTimeMinutes: 490,
      purchasePricePence: 11800 as Minted<Pence>,
      discounted: false,
      purchaseReferenceCode: "REF12345",
      daysValid: 30,
      additionalAdults: 0,
      additionalChildren: 0,
    },
  } satisfies Rsps3001Type06Payload,
} as const;

// ---------------------------------------------------------------------------
// 2. Open GBR `ZZ` Unaccredited Corridor Positive Golden Vectors
// ---------------------------------------------------------------------------

export interface Rsps3001PositiveVector {
  readonly id: string;
  readonly description: string;
  readonly issuingSystemId: typeof TEST_ISSUING_SYSTEM_ID;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly originName: string;
  readonly destinationName: string;
  readonly payload: Rsps3001Type06Payload;
}

export const RSPS3001_POSITIVE_TEST_VECTORS: readonly Rsps3001PositiveVector[] = [
  {
    id: "gwml-pad-cdf-svr-railcard",
    description: "GWML London Paddington -> Cardiff Central Standard Off-Peak Outward with 16-25 Railcard & 2-char restriction B1",
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    originCrs: "PAD",
    destinationCrs: "CDF",
    originName: "London Paddington",
    destinationName: "Cardiff Central",
    payload: {
      onPaperOrScreen: true,
      staticDynamicIndicator: 1,
      hasDiscountCardNumber: true,
      utnSequence9: "C8F23B8HG",
      checksum: "0",
      versionNumber: 0,
      travelClass: "standard",
      lennonTicketType: "SVR",
      fareTicketType: "SVR",
      originNlc: "1072",
      destinationNlc: "3087",
      sellingNlc: "1072",
      passengerType: "adult",
      couponType: "outward",
      discountStatusCode: 40, // YNG 16-25 Railcard status code
      routeCode: 0, // 00000 Any Permitted
      startDateDays: 10954, // 2026-12-29
      timeValidFromMinutes: 585, // 09:45
      departTimeFlag: "suggested",
      restrictionCode: "B1",
      viaLondon: false,
      bidirectional: false,
      noIpeFlag: true,
      purchaseDetails: {
        purchaseDateDays: 10954,
        purchaseTimeMinutes: 540,
        purchasePricePence: 6160 as Minted<Pence>,
        discounted: true,
        validityCode: "01",
        purchaseReferenceCode: "GBR00001",
        daysValid: 1,
        additionalAdults: 0,
        additionalChildren: 0,
      },
      retailerFreeUse: "TEST UNACCREDITED ZZ",
    },
  },
  {
    id: "ecml-kgx-edb-first-advance-reserved",
    description: "ECML London King's Cross -> Edinburgh Waverley First Advance Single with seat reservation",
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    originCrs: "KGX",
    destinationCrs: "EDB",
    originName: "London Kings Cross",
    destinationName: "Edinburgh",
    payload: {
      onPaperOrScreen: true,
      staticDynamicIndicator: 1,
      utnSequence9: "D9H34C9JK",
      checksum: "0",
      versionNumber: 0,
      travelClass: "first",
      lennonTicketType: "FOS",
      fareTicketType: "ADV",
      originNlc: "6121",
      destinationNlc: "9328",
      sellingNlc: "6121",
      passengerType: "adult",
      couponType: "single",
      discountStatusCode: 0,
      routeCode: 48, // 00048 AP LNER ONLY
      startDateDays: 10955, // 2026-12-30
      timeValidFromMinutes: 600, // 10:00
      departTimeFlag: "specific",
      restrictionCode: "1L",
      viaLondon: false,
      bidirectional: false,
      noIpeFlag: true,
      purchaseDetails: {
        purchaseDateDays: 10954,
        purchaseTimeMinutes: 615,
        purchasePricePence: 14250 as Minted<Pence>,
        discounted: false,
        validityCode: "01",
        purchaseReferenceCode: "ECML9902",
        daysValid: 1,
      },
      reservations: [
        {
          retailServiceId: "GR1234",
          coach: "M",
          seatLetter: "A",
          seatNumber: 14,
        },
      ],
    },
  },
  {
    id: "wcml-eus-man-child-return-via-london",
    description: "WCML London Euston -> Manchester Piccadilly Child Return with via-London Maltese Cross flag",
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    originCrs: "EUS",
    destinationCrs: "MAN",
    originName: "London Euston",
    destinationName: "Manchester Piccadilly",
    payload: {
      onPaperOrScreen: true,
      staticDynamicIndicator: 1,
      utnSequence9: "F2K56M7NP",
      checksum: "0",
      versionNumber: 0,
      travelClass: "standard",
      lennonTicketType: "SOR",
      fareTicketType: "SOR",
      originNlc: "1444",
      destinationNlc: "2968",
      sellingNlc: "1444",
      passengerType: "child",
      couponType: "return",
      discountStatusCode: 1,
      routeCode: 200, // 00200 +VIA LONDON
      startDateDays: 10956, // 2026-12-31
      timeValidFromMinutes: 810, // 13:30
      departTimeFlag: "on_or_after",
      viaLondon: true,
      bidirectional: false,
      noIpeFlag: true,
      purchaseDetails: {
        purchaseDateDays: 10954,
        purchaseTimeMinutes: 700,
        purchasePricePence: 5925 as Minted<Pence>,
        discounted: true,
        purchaseReferenceCode: "WCML4403",
        daysValid: 30,
      },
    },
  },
];

// ---------------------------------------------------------------------------
// 3. Negative Golden Vector Mutation Helpers
// ---------------------------------------------------------------------------

/** Flips one Base26 character inside the signed payload region (must fail signature verification). */
export function tamperBase26PayloadChar(barcode: string, indexFromPayloadStart = 42): string {
  const pos = 15 + indexFromPayloadStart;
  const original = barcode[pos] ?? "A";
  const replacement = original === "A" ? "B" : "A";
  return `${barcode.slice(0, pos)}${replacement}${barcode.slice(pos + 1)}`;
}

/** Mutates the 9-char UTN sequence in the 15-char header without re-signing (must fail §3.8.1.5 binding). */
export function tamperHeaderUtnSequence(barcode: string, forgedSequence9 = "999999999"): string {
  return `${barcode.slice(0, 2)}${forgedSequence9}${barcode.slice(11)}`;
}

/** Replaces the 2-char IssuingSystemID in the header with a live TOC code (e.g. `"GW"`). */
export function forgeHeaderLiveTocIssuer(barcode: string, liveTocIssuer = "GW"): string {
  return `${barcode.slice(0, 13)}${liveTocIssuer}${barcode.slice(15)}`;
}
