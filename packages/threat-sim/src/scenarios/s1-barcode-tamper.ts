import * as Schema from "effect/Schema";
import {
  buildTestRsps3001Header,
  TEST_ISSUING_SYSTEM_ID,
  type CouponType,
  type Pence,
} from "@open-gbr/rail-core";
import type { AttackVectorCheck, ThreatScenarioResult } from "../types.ts";

/**
 * Known live UK Train Operating Company & RSP IssuingSystemID prefixes.
 * Unaccredited test eTickets MUST use `TEST_ISSUING_SYSTEM_ID` (`"ZZ"`) and NEVER impersonate
 * any live National Rail issuer.
 */
export const LIVE_TOC_ISSUER_IDS = new Set([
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

const UNACCREDITED_WATERMARK = "TEST / UNACCREDITED ISSUER" as const;

export const Rsps3001Type06PayloadSchema = Schema.Struct({
  barcodeType: Schema.Literal("06"),
  utn: Schema.String,
  issuingSystemId: Schema.String,
  couponType: Schema.Literals(["single", "season", "outward", "return"]),
  originNlc: Schema.String,
  destinationNlc: Schema.String,
  /** RSPS3001 class bitfield: `"2"` = Standard, `"1"` = First. */
  classBit: Schema.Literals(["1", "2"]),
  farePence: Schema.Number,
  validDate: Schema.String,
  unaccreditedTestWatermark: Schema.String,
});

export type Rsps3001Type06Payload = typeof Rsps3001Type06PayloadSchema.Type;

export interface SignedRsps3001Envelope {
  readonly payload: Rsps3001Type06Payload;
  readonly encodedBitfield: string;
  readonly signatureBase64Url: string;
}

export type Rsps3001VerifyResult =
  | { readonly ok: true; readonly utn: string; readonly travelClass: "standard" | "first" }
  | {
      readonly ok: false;
      readonly code:
        | "invalid_schema"
        | "live_toc_impersonation_forbidden"
        | "untrusted_issuer_prefix"
        | "watermark_missing"
        | "bitfield_mismatch"
        | "invalid_signature";
      readonly detail: string;
    };

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/** Deterministic canonical fixed-width RSPS3001 Type 06 bitfield representation. */
export function serializeRsps3001Bitfield(payload: Rsps3001Type06Payload): string {
  return [
    payload.barcodeType,
    payload.issuingSystemId.padEnd(2, " ").slice(0, 2),
    payload.utn.padEnd(11, " ").slice(0, 11),
    payload.couponType.padEnd(7, " ").slice(0, 7),
    payload.originNlc.padStart(4, "0").slice(0, 4),
    payload.destinationNlc.padStart(4, "0").slice(0, 4),
    payload.classBit,
    String(payload.farePence).padStart(7, "0"),
    payload.validDate,
    payload.unaccreditedTestWatermark,
  ].join("|");
}

async function generateSigningKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
}

async function signPayload(payload: Rsps3001Type06Payload, privateKey: CryptoKey): Promise<SignedRsps3001Envelope> {
  const encodedBitfield = serializeRsps3001Bitfield(payload);
  const sigBuffer = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoder.encode(encodedBitfield),
  );
  return {
    payload,
    encodedBitfield,
    signatureBase64Url: toBase64Url(new Uint8Array(sigBuffer)),
  };
}

/**
 * Hardened RSPS3001 Type 06 verifier: fails closed on schema drift, live TOC issuer impersonation,
 * stripped unaccredited watermark, payload/bitfield divergence, or ECDSA P-256 signature tamper.
 */
export async function verifyRsps3001Envelope(
  untrusted: unknown,
  trustedPublicKey: CryptoKey,
): Promise<Rsps3001VerifyResult> {
  let payload: Rsps3001Type06Payload;
  let encodedBitfield: string;
  let signatureBase64Url: string;
  try {
    const raw = untrusted as Partial<SignedRsps3001Envelope> | null;
    if (!raw || typeof raw !== "object" || typeof raw.encodedBitfield !== "string" || typeof raw.signatureBase64Url !== "string") {
      return { ok: false, code: "invalid_schema", detail: "Envelope missing required fields" };
    }
    payload = Schema.decodeUnknownSync(Rsps3001Type06PayloadSchema)(raw.payload);
    encodedBitfield = raw.encodedBitfield;
    signatureBase64Url = raw.signatureBase64Url;
  } catch {
    return { ok: false, code: "invalid_schema", detail: "Payload failed RSPS3001 Type 06 schema decode" };
  }

  const utnPrefix = payload.utn.slice(0, 2).toUpperCase();
  if (LIVE_TOC_ISSUER_IDS.has(payload.issuingSystemId.toUpperCase()) || LIVE_TOC_ISSUER_IDS.has(utnPrefix)) {
    return {
      ok: false,
      code: "live_toc_impersonation_forbidden",
      detail: `Live TOC IssuingSystemID '${payload.issuingSystemId}' forbidden for unaccredited test barcode`,
    };
  }
  if (payload.issuingSystemId !== TEST_ISSUING_SYSTEM_ID || utnPrefix !== TEST_ISSUING_SYSTEM_ID) {
    return {
      ok: false,
      code: "untrusted_issuer_prefix",
      detail: `Expected test issuer '${TEST_ISSUING_SYSTEM_ID}', received '${payload.issuingSystemId}'`,
    };
  }
  if (payload.unaccreditedTestWatermark !== UNACCREDITED_WATERMARK) {
    return {
      ok: false,
      code: "watermark_missing",
      detail: "Mandatory 'TEST / UNACCREDITED ISSUER' watermark missing or altered",
    };
  }
  const canonical = serializeRsps3001Bitfield(payload);
  if (canonical !== encodedBitfield) {
    return {
      ok: false,
      code: "bitfield_mismatch",
      detail: "Declared payload fields diverge from signed RSPS3001 bitfield",
    };
  }
  const sigBytes = fromBase64Url(signatureBase64Url);
  if (!sigBytes) {
    return { ok: false, code: "invalid_signature", detail: "Malformed signature encoding" };
  }
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    trustedPublicKey,
    sigBytes,
    encoder.encode(encodedBitfield),
  );
  if (!valid) {
    return { ok: false, code: "invalid_signature", detail: "ECDSA P-256 signature verification failed" };
  }
  return {
    ok: true,
    utn: payload.utn,
    travelClass: payload.classBit === "1" ? "first" : "standard",
  };
}

/**
 * Deliberate negative mutant: trusts decoded payload fields without verifying ECDSA signature,
 * live TOC IssuingSystemID blocklist, or test watermark.
 */
function buggyVerifyRsps3001Mutant(envelope: SignedRsps3001Envelope): Rsps3001VerifyResult {
  return {
    ok: true,
    utn: envelope.payload.utn,
    travelClass: envelope.payload.classBit === "1" ? "first" : "standard",
  };
}

/**
 * Scenario 1: Forged / Tampered RSPS3001 Type 06 Barcode & Class Escalation.
 */
export async function runScenario1BarcodeTamper(): Promise<ThreatScenarioResult> {
  const startedAt = performance.now();
  const trustedKeys = await generateSigningKeyPair();
  const rogueKeys = await generateSigningKeyPair();

  const header = buildTestRsps3001Header({ sequence9: "AB12CD349", couponType: "outward" satisfies CouponType });
  const basePayload: Rsps3001Type06Payload = {
    barcodeType: header.barcodeType,
    utn: header.utn,
    issuingSystemId: header.issuingSystemId,
    couponType: header.couponType,
    originNlc: "1072", // London Paddington
    destinationNlc: "3087", // Cardiff Central
    classBit: "2", // Standard class
    farePence: 5550 as Pence,
    validDate: "2026-12-29",
    unaccreditedTestWatermark: header.unaccreditedTestWatermark,
  };

  const validEnvelope = await signPayload(basePayload, trustedKeys.privateKey);
  const controlCheck = await verifyRsps3001Envelope(validEnvelope, trustedKeys.publicKey);

  // Attack 1a: Destination NLC tamper (3087 CDF -> 9328 Edinburgh Waverley) keeping original signature
  const nlcTamperPayload: Rsps3001Type06Payload = { ...basePayload, destinationNlc: "9328" };
  const nlcTamperedEnvelope: SignedRsps3001Envelope = {
    payload: nlcTamperPayload,
    encodedBitfield: serializeRsps3001Bitfield(nlcTamperPayload),
    signatureBase64Url: validEnvelope.signatureBase64Url,
  };
  const nlcRes = await verifyRsps3001Envelope(nlcTamperedEnvelope, trustedKeys.publicKey);

  // Attack 1b: Standard (2) -> First (1) class escalation keeping original signature
  const classEscalatedPayload: Rsps3001Type06Payload = { ...basePayload, classBit: "1" };
  const classEscalatedEnvelope: SignedRsps3001Envelope = {
    payload: classEscalatedPayload,
    encodedBitfield: serializeRsps3001Bitfield(classEscalatedPayload),
    signatureBase64Url: validEnvelope.signatureBase64Url,
  };
  const classRes = await verifyRsps3001Envelope(classEscalatedEnvelope, trustedKeys.publicKey);

  // Attack 1c: Forge live TOC IssuingSystemID ("GW" Great Western Railway) signed with rogue key
  const liveTocPayload: Rsps3001Type06Payload = {
    ...basePayload,
    issuingSystemId: "GW",
    utn: "GWAB12CD349",
  };
  const liveTocEnvelope = await signPayload(liveTocPayload, rogueKeys.privateKey);
  const liveTocRes = await verifyRsps3001Envelope(liveTocEnvelope, trustedKeys.publicKey);

  // Attack 1d: Strip unaccredited watermark and re-sign with trusted key (policy defense-in-depth)
  const strippedWatermarkPayload: Rsps3001Type06Payload = {
    ...basePayload,
    unaccreditedTestWatermark: "",
  };
  const strippedWatermarkEnvelope = await signPayload(strippedWatermarkPayload, trustedKeys.privateKey);
  const watermarkRes = await verifyRsps3001Envelope(strippedWatermarkEnvelope, trustedKeys.publicKey);

  const vectors: AttackVectorCheck[] = [
    {
      name: "control-valid-test-barcode",
      blocked: controlCheck.ok && controlCheck.utn === "ZZAB12CD349" && controlCheck.travelClass === "standard",
      defenseLayer: "RSPS3001 ECDSA-P256",
      evidence: controlCheck.ok ? `verified ${controlCheck.utn} (${controlCheck.travelClass})` : controlCheck.code,
    },
    {
      name: "origin-dest-nlc-tamper",
      blocked: !nlcRes.ok && nlcRes.code === "invalid_signature",
      defenseLayer: "WebCrypto ECDSA-P256",
      evidence: nlcRes.ok ? "UNBLOCKED" : `rejected: ${nlcRes.code} (3087->9328)`,
    },
    {
      name: "standard-to-first-class-escalation",
      blocked: !classRes.ok && classRes.code === "invalid_signature",
      defenseLayer: "WebCrypto ECDSA-P256",
      evidence: classRes.ok ? "UNBLOCKED" : `rejected: ${classRes.code} (classBit 2->1)`,
    },
    {
      name: "live-toc-issuer-impersonation",
      blocked: !liveTocRes.ok && liveTocRes.code === "live_toc_impersonation_forbidden",
      defenseLayer: "RSPS3001 Issuer Policy",
      evidence: liveTocRes.ok ? "UNBLOCKED" : `rejected: ${liveTocRes.code} (GW != ZZ)`,
    },
    {
      name: "watermark-stripping",
      blocked: !watermarkRes.ok && watermarkRes.code === "watermark_missing",
      defenseLayer: "RSPS3001 Watermark Guard",
      evidence: watermarkRes.ok ? "UNBLOCKED" : `rejected: ${watermarkRes.code}`,
    },
  ];

  // Negative mutant kill proof: buggy verifier accepts both escalated First class and forged GW TOC ID
  const mutantClassRes = buggyVerifyRsps3001Mutant(classEscalatedEnvelope);
  const mutantTocRes = buggyVerifyRsps3001Mutant(liveTocEnvelope);
  const mutantLeaked =
    mutantClassRes.ok && mutantClassRes.travelClass === "first" && mutantTocRes.ok && mutantTocRes.utn === "GWAB12CD349";

  const attackBlocked = vectors.every((v) => v.blocked);
  return {
    id: "S1-rsps3001-barcode-tamper",
    title: "RSPS3001 Type 06 Barcode Tamper & Class Escalation",
    layer: "WebCrypto ECDSA P-256 + RSPS3001",
    attackBlocked,
    mutantKilled: mutantLeaked,
    dstSeedsRun: 0,
    vectors,
    mutant: {
      mutantName: "skip-signature-and-toc-issuer-guard",
      killed: mutantLeaked,
      mechanism: "negative-verifier-acceptance-check",
      evidence: mutantLeaked
        ? "mutant accepted escalated First-class ticket & forged GW TOC barcode (caught by threat-sim)"
        : "mutant unexpectedly rejected attack",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
