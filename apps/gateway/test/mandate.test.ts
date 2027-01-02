import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  attenuateOfflineProof,
  createMemoryReplayStore,
  encodeProofHeader,
  exportPublicJwk,
  generateP256KeyPair,
  MANDATE_LINK_JWS_TYP,
  MANDATE_POP_HEADER,
  rootRequestDigest,
  signCompactEs256Jws,
  signHttpRequest,
} from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import {
  CrsCode,
  RSPS3001_BARCODE_LENGTH,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  pence,
} from "@open-gbr/rail-core";
import type { TisBinding } from "../../tis/src/index.ts";
import type { JourneyBinding } from "../src/index.ts";

const { Hera, HeraSchema } = await import("@sibylline-labs/hera");
const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
const { makeRealTisHarness } = await import("./support/tis.ts");
const { buildDelayRepayScope, buildRailTicketScope, createGatewayFetch, RAIL_MANDATE_REGISTRY } = await import("../src/index.ts");
const { sellQuoted } = await import("../src/booking.ts");

const TEST_SIGNING_KEY = "test-gateway-session-signing-key-32bytes-min";
const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const FIXED_NOW = 1_767_000_000;

function makeEnv(
  tis: TisBinding,
  signingKey = TEST_SIGNING_KEY,
  journey?: JourneyBinding,
  attestationKey: string | null = "test-tis-attestation-key",
) {
  return {
    SESSION_SIGNING_KEY: signingKey,
    ...(attestationKey === null ? {} : { TIS_ATTESTATION_KEY: attestationKey }),
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    JOURNEY: journey ?? (Reflect.construct(JourneyEntrypoint, [{}, {}]) as JourneyBinding),
    TIS: tis,
  };
}

describe("gateway cryptographic Mandate verification & real TisEntrypoint RPC", () => {
  // admits: integration: the env-to-pin-to-verifier path; a proof for another relying party must be refused before TIS in a deployed Worker, which passes no options.
  test("holds a Mandate to the Worker's PASSKEY_RP_ID and PASSKEY_ORIGIN", async () => {
    const tisHarness = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const issue = async (site: { readonly rpId: string; readonly origin: string }) => {
      const auth = await createSoftAuthenticator(site);
      const proof = await auth.signRootProof({
        request_id: `req_pin_${site.rpId}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 1,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(10000) })],
        principal: { _tag: "member", member_id: "passenger_uk_1" },
      });
      return fetchGateway(
        new Request("https://gateway.test/v1/tickets/issue", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ from: "PAD", to: "CDF", date: "2027-01-12", mandate: proof }),
        }),
        { ...makeEnv(tisHarness.tis), PASSKEY_RP_ID: RP_ID, PASSKEY_ORIGIN: ORIGIN },
      );
    };
    const other = await issue({ rpId: "evil.example", origin: "https://evil.example" });
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(tisHarness.issueCalls).toHaveLength(0);
    expect((await issue({ rpId: RP_ID, origin: "https://evil.example" })).status).toBeGreaterThanOrEqual(400);
    expect(tisHarness.issueCalls).toHaveLength(0);
    expect((await issue({ rpId: RP_ID, origin: ORIGIN })).status).toBe(200);
    expect(tisHarness.issueCalls).toHaveLength(1);
  });

  // admits: integration: exercises real WebAuthn ES256 verification, Hera verifier minting, JourneyEntrypoint quote lookup, TisEntrypoint.issue + fulfilEticket RPCs writing into SQLite TisLedger DO, and real RSPS3001/RSPS3030 outputs.
  test("mints srn:obj:tis/mandate#verified, persists to TisLedger DO via TisEntrypoint RPC, and returns real RSPS3001/RSPS3030", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_pad_cdf_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 1,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: ["PAD-BRI", "PAD-CDF"], maxPence: pence(6020) })],
      principal: { _tag: "member", member_id: "passenger_uk_1" },
    });

    const tisHarness = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    const res = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: "PAD",
          to: "CDF",
          date: "2027-01-12",
          mandate: proof,
        }),
      }),
      makeEnv(tisHarness.tis),
    );

    expect(res.status).toBe(200);
    expect(tisHarness.issueCalls).toHaveLength(1);
    expect(tisHarness.fulfilCalls).toHaveLength(1);

    const payload = (await res.json()) as any;
    expect(payload.data.farePence).toBe(6020);
    expect(payload.data.fareDisplay).toBe("£60.20");
    expect(payload.data.bookingFeePence).toBe(0);
    expect(payload.data.gatewayAttestation).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.data.mandate.maxPence).toBe(6020);
    expect(payload.data.mandate.crsRoute).toBe("PAD-CDF");
    expect(payload.data.eticket.barcodeType).toBe("06");
    expect(payload.data.eticket.issuingSystemId).toBe("ZZ");
    expect(payload.data.eticket.barcode233).toHaveLength(RSPS3001_BARCODE_LENGTH);
    expect(payload.data.eticket.payload).toBe(payload.data.eticket.barcode233);
    expect(payload.data.eticket.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(payload.data.eticket.watermarkBanner).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(payload.data.eticket.validForRailTravel).toBe(false);
    expect(payload.data.eticket.rsps3001.specVersion).toBe("03-00");
    expect(payload.data.eticket.rsps3001.barcodeLength).toBe(RSPS3001_BARCODE_LENGTH);
    expect(payload.data.eticket.rsps3030.aztecSvg).toContain("<svg");
    expect(payload.data.eticket.rsps3030.pdfByteLength).toBeGreaterThan(1000);
    expect(payload.data.eticket.rsps3030.pkpassByteLength).toBeGreaterThan(500);
    expect(payload.data.eticket.rsps3030.pkpassPassJson.barcode.message).toBe(payload.data.eticket.barcode233);
    expect(payload.data.delayRepay.status).toBe("live_assessed");

    // Verify real persistence inside TisLedger SQLite DO (ticket + balanced LENNON journal).
    const summary = await tisHarness.ledger.getLedgerSummary();
    expect(summary.initialized).toBe(true);
    expect(summary.ticketCount).toBe(1);
    expect(summary.balanced).toBe(true);
    expect(summary.totalDebitPence).toBe(6020);
    expect(summary.totalCreditPence).toBe(6020);
  });

  // admits: algorithmic: verifies monotonic ES256 JWS child delegation narrows max_pence and crs_route and rejects spend above the child cap before TisEntrypoint.
  test("enforces monotonic child delegation attenuation and rejects over-child-cap spend before TisEntrypoint", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const agentKey = await generateP256KeyPair();
    const agentPub = await exportPublicJwk(agentKey.publicKey);
    const childKey = await generateP256KeyPair();
    const childPub = await exportPublicJwk(childKey.publicKey);

    const rootProof = await auth.signRootProof({
      request_id: "req_attenuate_001",
      iat: FIXED_NOW - 20,
      exp: FIXED_NOW + 900,
      max_depth: 2,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: ["PAD-BRI", "PAD-CDF"], maxPence: pence(10000) })],
      principal: { _tag: "member", member_id: "passenger_uk_2" },
      cnf: { jwk: agentPub },
    });

    const narrowed = await attenuateOfflineProof(
      rootProof,
      agentKey.privateKey,
      {
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6100) })],
        exp: FIXED_NOW + 300,
        max_depth: 1,
        max_uses: 1,
        cnf: { jwk: childPub },
        iat: FIXED_NOW - 5,
      },
      { registry: RAIL_MANDATE_REGISTRY, now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN },
    );
    expect(narrowed.ok).toBe(true);
    if (!narrowed.ok) return;

    const tisHarness = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // A dearer fare on the same train is over the child cap (8150 > 6100), even though parent root allowed 10000 -> MUST fail closed 403 before TIS.
    const overChild = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 8150, mandate: narrowed.proof }),
      }),
      makeEnv(tisHarness.tis),
    );
    expect(overChild.status).toBe(403);
    expect(tisHarness.issueCalls).toHaveLength(0);

    // Narrowed out route (PAD-BRI dropped by child link) -> MUST fail closed 403 before TIS.
    const droppedRoute = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "BRI", farePence: 4500, mandate: narrowed.proof }),
      }),
      makeEnv(tisHarness.tis),
    );
    expect(droppedRoute.status).toBe(403);
    expect(tisHarness.issueCalls).toHaveLength(0);

    // Within child cap and allowed route -> succeeds with depth=1 and writes into TisLedger DO.
    const okRes = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 6020, mandate: narrowed.proof }),
      }),
      makeEnv(tisHarness.tis),
    );
    expect(okRes.status).toBe(200);
    expect(tisHarness.issueCalls).toHaveLength(1);
    const body = (await okRes.json()) as any;
    expect(body.data.mandate.depth).toBe(1);
    expect(body.data.mandate.maxPence).toBe(6100);

    // Compromised agent holding real cnf.jwk private key attempts to widen max_pence beyond root -> 403 widened, 0 extra TIS calls.
    const parentDigest = await rootRequestDigest(rootProof.root.request);
    const widenedLink = await signCompactEs256Jws(
      {
        parent_digest: parentDigest,
        iat: FIXED_NOW - 5,
        exp: FIXED_NOW + 300,
        max_depth: 1,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(99999) })],
      },
      agentKey.privateKey,
      { typ: MANDATE_LINK_JWS_TYP },
    );
    const widenedProof = { ...rootProof, links: [widenedLink] };
    const widenedRes = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 6020, mandate: widenedProof }),
      }),
      makeEnv(tisHarness.tis),
    );
    expect(widenedRes.status).toBe(403);
    expect(((await widenedRes.json()) as any).reason).toBe("widened");
    expect(tisHarness.issueCalls).toHaveLength(1);
  });

  // admits: boundary-io: pins fail-closed 403 refusal and zero TisEntrypoint RPC calls across tampered, forged, UV=0, expired, over-budget, wrong-route, wrong-origin, and missing proofs.
  test("fails closed with HTTP 403 and zero TisEntrypoint RPC calls on every invalid Mandate attack vector", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const validProof = await auth.signRootProof({
      request_id: "req_neg_base",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6020) })],
      principal: { _tag: "member", member_id: "passenger_uk_3" },
    });

    const pennyShortProof = await auth.signRootProof({
      request_id: "req_neg_penny",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6019) })],
      principal: { _tag: "member", member_id: "passenger_uk_3" },
    });

    const noUvProof = await auth.signRootProof(
      {
        request_id: "req_neg_nouv",
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
        principal: { _tag: "member", member_id: "passenger_uk_3" },
      },
      { flags: 0x01 },
    );

    const wrongOriginAuth = await createSoftAuthenticator({ rpId: RP_ID, origin: "https://evil.example" });
    const wrongOriginProof = await wrongOriginAuth.signRootProof({
      request_id: "req_neg_origin",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
      principal: { _tag: "member", member_id: "passenger_uk_3" },
    });

    const tamperedBudget = {
      ...validProof,
      root: {
        ...validProof.root,
        request: {
          ...validProof.root.request,
          scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(999999) })],
        },
      },
    };

    const forgedSignature = {
      ...validProof,
      root: {
        ...validProof.root,
        webauthn: {
          ...validProof.root.webauthn,
          signature: "AAAA" + validProof.root.webauthn.signature.slice(4),
        },
      },
    };

    const missingRpIdProof = {
      ...validProof,
      root: {
        ...validProof.root,
        webauthn: {
          credentialId: validProof.root.webauthn.credentialId,
          authenticatorData: validProof.root.webauthn.authenticatorData,
          clientDataJSON: validProof.root.webauthn.clientDataJSON,
          signature: validProof.root.webauthn.signature,
        },
      },
    };

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly body: Record<string, unknown>;
      readonly now?: number;
      readonly expectedRpId?: string;
      readonly expectedOrigin?: string;
      readonly expectedReason: string;
    }> = [
      {
        label: "over-budget by 1 penny (6020 > 6019)",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: pennyShortProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "not_covered",
      },
      {
        label: "wrong corridor (PAD-BRI vs signed PAD-CDF)",
        body: { from: "PAD", to: "BRI", farePence: 4500, mandate: validProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "not_covered",
      },
      {
        label: "expired mandate",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: validProof },
        now: FIXED_NOW + 601,
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "expired",
      },
      {
        label: "tampered scope spend cap",
        body: { from: "PAD", to: "CDF", farePence: 8150, mandate: tamperedBudget },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "challenge_mismatch",
      },
      {
        label: "forged WebAuthn signature",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: forgedSignature },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "invalid_signature",
      },
      {
        label: "missing user verification (UV=0)",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: noUvProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "user_verification_required",
      },
      {
        label: "wrong WebAuthn ceremony origin",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: wrongOriginProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "origin_mismatch",
      },
      {
        label: "missing rpId when server expectedRpId is unpinned",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: missingRpIdProof },
        expectedReason: "rp_id_mismatch",
      },
      {
        label: "missing mandate proof",
        body: { from: "PAD", to: "CDF", farePence: 6020 },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "missing_proof",
      },
      {
        label: "malformed mandate object",
        body: { from: "PAD", to: "CDF", farePence: 6020, mandate: { forged: true } },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "invalid_format",
      },
    ];

    const tisHarness = makeRealTisHarness();
    for (const c of cases) {
      const fetchGateway = createGatewayFetch({
        now: c.now ?? FIXED_NOW,
        ...(c.expectedRpId === undefined ? {} : { expectedRpId: c.expectedRpId }),
        ...(c.expectedOrigin === undefined ? {} : { expectedOrigin: c.expectedOrigin }),
      });

      const res = await fetchGateway(
        new Request("https://gateway.test/v1/tickets/issue", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(c.body),
        }),
        makeEnv(tisHarness.tis),
      );

      expect(res.status, c.label).toBe(403);
      expect(res.headers.get("content-type"), c.label).toContain("application/problem+json");
      const problem = (await res.json()) as any;
      expect(problem.status, c.label).toBe(403);
      expect(problem.reason, c.label).toBe(c.expectedReason);
    }

    expect(tisHarness.issueCalls).toHaveLength(0);
    expect(tisHarness.ledger.isInitialized()).toBe(false);
  });

  // admits: boundary-io: verifies HTTP Request Proof-of-Possession (X-Mandate-Proof + X-Mandate-Pop) body digest binding and replay rejection before TisEntrypoint.
  test("verifies HTTP PoP headers, blocks replay, and rejects tampered request bodies with 403", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const leafKey = await generateP256KeyPair();
    const leafPub = await exportPublicJwk(leafKey.publicKey);
    const proof = await auth.signRootProof({
      request_id: "req_http_pop_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 1,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
      principal: { _tag: "member", member_id: "passenger_uk_4" },
      cnf: { jwk: leafPub },
    });

    const rawBody = JSON.stringify({ from: "PAD", to: "CDF", farePence: 6020 });
    const signed = await signHttpRequest(
      { method: "POST", url: "https://gateway.test/v1/tickets/issue" },
      proof,
      leafKey.privateKey,
      { body: rawBody, iat: FIXED_NOW },
    );

    const tisHarness = makeRealTisHarness();
    const replayStore = createMemoryReplayStore({ now: () => FIXED_NOW });
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
      replayStore,
    });

    // First presentation succeeds.
    const first = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", ...signed.headers },
        body: rawBody,
      }),
      makeEnv(tisHarness.tis),
    );
    expect(first.status).toBe(200);
    expect(tisHarness.issueCalls).toHaveLength(1);
    const firstBody = (await first.json()) as any;
    expect(firstBody.data.mandate.verificationMode).toBe("http-pop");
    expect(firstBody.data.mandate.popJti).toBe(signed.payload.jti);

    // Exact replay fails closed 403 before touching TIS.
    const replay = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", ...signed.headers },
        body: rawBody,
      }),
      makeEnv(tisHarness.tis),
    );
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as any).reason).toBe("pop_replayed");
    expect(tisHarness.issueCalls).toHaveLength(1);

    // Body mutation invalidates body_sha256 PoP binding -> 403 before TIS.
    const signed2 = await signHttpRequest(
      { method: "POST", url: "https://gateway.test/v1/tickets/issue" },
      proof,
      leafKey.privateKey,
      { body: rawBody, iat: FIXED_NOW },
    );
    const mutated = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", ...signed2.headers },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 8150 }),
      }),
      makeEnv(tisHarness.tis),
    );
    expect(mutated.status).toBe(403);
    expect(((await mutated.json()) as any).reason).toBe("pop_body_mismatch");
    expect(tisHarness.issueCalls).toHaveLength(1);
  });

  // admits: integration: pins agreement between verifyHttpRequest and presentedSignatures on base64url string body.mandate with X-Mandate-Pop alone (no X-Mandate-Proof header), preventing pop.jti burn followed by 403 missing_proof, and checks explicit null does not fall back to X-Mandate-Proof.
  test("accepts base64url string body.mandate with X-Mandate-Pop header alone and blocks replay", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const leafKey = await generateP256KeyPair();
    const leafPub = await exportPublicJwk(leafKey.publicKey);
    const proof = await auth.signRootProof({
      request_id: "req_http_pop_string_body_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 1,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
      principal: { _tag: "member", member_id: "passenger_uk_4b" },
      cnf: { jwk: leafPub },
    });

    const encodedProof = encodeProofHeader(proof);
    const rawBody = JSON.stringify({ from: "PAD", to: "CDF", farePence: 6020, mandate: encodedProof });
    const signed = await signHttpRequest(
      { method: "POST", url: "https://gateway.test/v1/tickets/issue" },
      proof,
      leafKey.privateKey,
      { body: rawBody, iat: FIXED_NOW },
    );

    const tisHarness = makeRealTisHarness();
    const replayStore = createMemoryReplayStore({ now: () => FIXED_NOW });
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
      replayStore,
    });

    const res = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", [MANDATE_POP_HEADER]: signed.pop },
        body: rawBody,
      }),
      makeEnv(tisHarness.tis),
    );
    expect(res.status).toBe(200);
    expect(tisHarness.issueCalls).toHaveLength(1);
    const body = (await res.json()) as any;
    expect(body.data.mandate.verificationMode).toBe("http-pop");
    expect(body.data.mandate.popJti).toBe(signed.payload.jti);

    const replay = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", [MANDATE_POP_HEADER]: signed.pop },
        body: rawBody,
      }),
      makeEnv(tisHarness.tis),
    );
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as any).reason).toBe("pop_replayed");
    expect(tisHarness.issueCalls).toHaveLength(1);

    // Explicit null body.mandate must not fall back to X-Mandate-Proof header in either helper.
    const nullBody = JSON.stringify({ from: "PAD", to: "CDF", farePence: 6020, mandate: null });
    const signedNull = await signHttpRequest(
      { method: "POST", url: "https://gateway.test/v1/tickets/issue" },
      proof,
      leafKey.privateKey,
      { body: nullBody, iat: FIXED_NOW },
    );
    const nullRes = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json", ...signedNull.headers },
        body: nullBody,
      }),
      makeEnv(tisHarness.tis),
    );
    expect(nullRes.status).toBe(403);
    expect(((await nullRes.json()) as any).reason).toBe("invalid_format");
    expect(tisHarness.issueCalls).toHaveLength(1);
  });

  // admits: boundary-io: proves gateway fails closed with 503 when SESSION_SIGNING_KEY is unset, TIS rejects, or JOURNEY is unbound without farePence.
  test("fails closed with 503 when SESSION_SIGNING_KEY is unset, TisEntrypoint rejects, or JOURNEY is unbound", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_failclosed_503",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
      principal: { _tag: "member", member_id: "passenger_uk_5" },
    });

    const okTis = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    const noKey = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      makeEnv(okTis.tis, ""),
    );
    expect(noKey.status).toBe(503);
    expect(okTis.issueCalls).toHaveLength(0);

    const failingTis = makeRealTisHarness({ failIssue: true });
    const tisDown = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      makeEnv(failingTis.tis),
    );
    expect(tisDown.status).toBe(503);
    expect(failingTis.issueCalls).toHaveLength(1);
    expect(failingTis.fulfilCalls).toHaveLength(0);

    const unboundJourney = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      {
        ...makeEnv(okTis.tis),
        JOURNEY: undefined as unknown as JourneyBinding,
      },
    );
    expect(unboundJourney.status).toBe(503);
    expect(okTis.issueCalls).toHaveLength(0);

    // Unset or short TIS_ATTESTATION_KEY fails closed with 503 before touching TIS; mismatched key fails 403 at TIS.
    const noAttest = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      makeEnv(okTis.tis, TEST_SIGNING_KEY, undefined, null),
    );
    expect(noAttest.status).toBe(503);
    expect(okTis.issueCalls).toHaveLength(0);

    const wrongAttest = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      makeEnv(okTis.tis, TEST_SIGNING_KEY, undefined, "mismatched-attestation-key"),
    );
    expect(wrongAttest.status).toBe(403);
    expect(okTis.issueCalls).toHaveLength(1);
    expect(okTis.fulfilCalls).toHaveLength(0);
  });

  // admits: integration: the claim crosses barcode verification, the Mandate, Darwin's delay and the ledger; a hole in any one pays out money.
  test("pays a Delay Repay claim once, on Darwin's delay, and only to the ticket's own Mandate and route", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const sign = (scope: string) =>
      auth.signRootProof({
        request_id: `req_${scope.length}_${scope.slice(-6)}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_uk_6" },
      });
    const { tis } = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const post = async (path: string, body: unknown) => {
      const res = await fetchGateway(
        new Request(`https://gateway.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        makeEnv(tis),
      );
      return { status: res.status, body: (await res.json()) as any };
    };

    const issueScope = buildRailTicketScope({ crsRoute: "PAD-PNZ", maxPence: pence(30_380) });
    const issued = await post("/v1/tickets/issue", {
      from: "PAD",
      to: "PNZ",
      farePence: 30_380,
      ticketCode: "FOS",
      travelClass: "first",
      mandate: await sign(issueScope),
    });
    expect(issued.status).toBe(200);
    const { barcode233, utn } = issued.body.data.eticket;
    expect(utn).toMatch(/^ZZ/);

    const claimScope = buildDelayRepayScope({ utn, maxPence: pence(30_380) });
    const claim = {
      barcode233,
      from: "PAD",
      to: "PNZ",
      leg: "outward",
      serviceId: "1000003PADTON__",
      mandate: await sign(claimScope),
    };
    const path = "/v1/tickets/delay-repay";

    const otherTicket = await sign(buildDelayRepayScope({ utn: "ZZ000000000", maxPence: pence(30_380) }));
    const refused: ReadonlyArray<readonly [string, unknown, number]> = [
      ["no Mandate", { ...claim, mandate: undefined }, 403],
      ["a Mandate to buy, not to claim", { ...claim, mandate: await sign(issueScope) }, 403],
      ["a Mandate for another ticket", { ...claim, mandate: otherTicket }, 403],
      ["another route's delay", { ...claim, to: "PLY" }, 403],
      ["a train that is not on the board", { ...claim, serviceId: "nope" }, 404],
      ["a forged barcode", { ...claim, barcode233: `${barcode233.slice(0, -4)}AAAA` }, 400],
    ];
    for (const [label, body, status] of refused) {
      expect({ label, status: (await post(path, body)).status }).toEqual({ label, status });
    }

    const paid = await post(path, claim);
    // Unset or mismatched TIS_ATTESTATION_KEY fails closed on Delay Repay claims too.
    const noAttestClaim = await fetchGateway(
      new Request(`https://gateway.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(claim),
      }),
      makeEnv(tis, TEST_SIGNING_KEY, undefined, null),
    );
    expect(noAttestClaim.status).toBe(503);
    const wrongAttestClaim = await fetchGateway(
      new Request(`https://gateway.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(claim),
      }),
      makeEnv(tis, TEST_SIGNING_KEY, undefined, "mismatched-attestation-key"),
    );
    expect(wrongAttestClaim.status).toBe(403);
    expect(paid.status).toBe(200);
    expect(paid.body.data).toMatchObject({
      utn,
      boardSource: "fixture",
      service: { delayMinutes: 39 },
      bandMinutes: 30,
      eligible: true,
      deltaPence: 15_190,
      duplicate: false,
    });
    expect((await post(path, claim)).body.data).toMatchObject({ duplicate: true, cumulativePaidPence: 15_190 });
  });

  // admits: integration: proves end-to-end HTTP issue returns fares ticket-type text, route text, itinerary legs, real purchase date, and swapped OUT/RET passes on open returns, while Delay Repay pays each journey once across both barcodes.
  test("issues OUT and RET passes with fares text, route text, itinerary legs, real purchase date, and pays Delay Repay once per direction", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const sign = (scope: string) =>
      auth.signRootProof({
        request_id: `req_open_ret_${scope.length}_${scope.slice(-8)}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_uk_7" },
      });
    const { tis } = makeRealTisHarness();
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const post = async (path: string, body: unknown) => {
      const res = await fetchGateway(
        new Request(`https://gateway.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        makeEnv(tis),
      );
      return { status: res.status, body: (await res.json()) as any };
    };

    const issued = await post("/v1/tickets/issue", {
      from: "PAD",
      to: "CDF",
      date: "2027-01-12",
      departAfter: "10:16",
      ticketCode: "SVR",
      farePence: 13_710,
      couponType: "return",
      mandate: await sign(buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(13_710) })),
    });
    expect(issued.status).toBe(200);
    const { eticket, returnEticket } = issued.body.data;
    expect(returnEticket).toBeDefined();
    expect(eticket.utn).toBe(returnEticket.utn);
    expect(eticket.ubi).toBe(`${eticket.utn}O`);
    expect(returnEticket.ubi).toBe(`${eticket.utn}R`);
    expect(eticket.couponType).toBe("outward");
    expect(returnEticket.couponType).toBe("return");
    expect(eticket.from).toBe("PAD");
    expect(eticket.to).toBe("CDF");
    expect(returnEticket.from).toBe("CDF");
    expect(returnEticket.to).toBe("PAD");

    const outPass = eticket.rsps3030.pkpassPassJson.boardingPass;
    const retPass = returnEticket.rsps3030.pkpassPassJson.boardingPass;
    expect(outPass.headerFields[0]?.value).toBe("OUT: PAD \u2013 CDF");
    expect(retPass.headerFields[0]?.value).toBe("RET: CDF \u2013 PAD");
    expect(outPass.primaryFields.map((f: any) => f.value)).toEqual(["PAD", "CDF"]);
    expect(retPass.primaryFields.map((f: any) => f.value)).toEqual(["CDF", "PAD"]);
    expect(outPass.secondaryFields).toEqual([
      { key: "ticketType", label: "TICKET TYPE", value: "Off-Peak R" },
      { key: "route", label: "ROUTE", value: "Any Permitted" },
    ]);
    expect(retPass.secondaryFields).toEqual([
      { key: "ticketType", label: "TICKET TYPE", value: "Off-Peak R" },
      { key: "route", label: "ROUTE", value: "Any Permitted" },
    ]);
    expect(outPass.backFields.some((f: any) => f.key === "itinerary")).toBe(true);
    expect(retPass.backFields.some((f: any) => f.key === "itinerary")).toBe(false);

    // Delay Repay on outward leg pays once even if retried with the RET: barcode (same UTN).
    const claimScope = buildDelayRepayScope({ utn: eticket.utn, maxPence: pence(13_710) });
    const outClaim = await post("/v1/tickets/delay-repay", {
      barcode233: eticket.barcode233,
      from: "PAD",
      to: "CDF",
      leg: "outward",
      serviceId: "1000002PADTON__",
      mandate: await sign(claimScope),
    });
    expect(outClaim.status).toBe(200);
    expect(outClaim.body.data).toMatchObject({ eligible: true, deltaPence: 1_714, cumulativePaidPence: 1_714, duplicate: false });

    const outRepeatViaRetBarcode = await post("/v1/tickets/delay-repay", {
      barcode233: returnEticket.barcode233,
      from: "PAD",
      to: "CDF",
      leg: "outward",
      serviceId: "1000002PADTON__",
      mandate: await sign(claimScope),
    });
    expect(outRepeatViaRetBarcode.status).toBe(200);
    expect(outRepeatViaRetBarcode.body.data).toMatchObject({ duplicate: true, cumulativePaidPence: 1_714 });
  });

  // admits: integration: proves diverted-terminal claims settle once on the board of the linked terminal while TisLedger still enforces the sold route and unlinked stations fail closed before Darwin or the ledger is called.
  test("settles Delay Repay on diverted-terminal trains and refuses unlinked stations before Darwin or TisLedger", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    let seq = 0;
    const sign = (scope: string) =>
      auth.signRootProof({
        request_id: `req_diverted_${seq++}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_diverted" },
      });

    const { tis } = makeRealTisHarness();
    let delayRepayCalls = 0;
    let darwinCalls = 0;
    const spiedTis: TisBinding = {
      ...tis,
      delayRepay(orgId, request, meta) {
        delayRepayCalls += 1;
        return tis.delayRepay(orgId, request, meta);
      },
    };
    const divertedBoards: Readonly<Record<string, { readonly serviceId: string; readonly alightingCrs: string; readonly delayMinutes: number }>> = {
      "EUS->BGN": { serviceId: "DIVERTED_EUS_BGN_1", alightingCrs: "BGN", delayMinutes: 35 },
      "BGN->EUS": { serviceId: "DIVERTED_BGN_EUS_1", alightingCrs: "EUS", delayMinutes: 65 },
      "MCV->EDB": { serviceId: "DIVERTED_MCV_EDB_1", alightingCrs: "EDB", delayMinutes: 45 },
    };
    const darwin = {
      async board(query: { readonly crs: string; readonly to?: string }) {
        darwinCalls += 1;
        const match = divertedBoards[`${query.crs}->${query.to ?? ""}`];
        return {
          ok: true as const,
          value: {
            source: "fixture" as const,
            generatedAt: "2027-01-08T12:00:00Z",
            crs: query.crs,
            stationName: query.crs,
            services: match
              ? [
                  {
                    serviceId: match.serviceId,
                    operatorCode: "GW",
                    scheduledDeparture: "10:36",
                    delay: { minutes: match.delayMinutes, basis: "arrival" as const },
                    alightingCrs: match.alightingCrs,
                    cancelled: false,
                  },
                ]
              : [],
          },
        };
      },
    };

    const env = { ...makeEnv(spiedTis), DARWIN: darwin as never };
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const post = async (path: string, body: unknown) => {
      const res = await fetchGateway(
        new Request(`https://gateway.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        env,
      );
      return { status: res.status, body: (await res.json()) as any };
    };

    // 1. Issue ticket sold PAD -> BGN (train ran from linked terminal EUS -> BGN).
    const padToBgn = await post("/v1/tickets/issue", {
      from: "PAD",
      to: "BGN",
      date: "2027-01-12",
      mandate: await sign(buildRailTicketScope({ crsRoute: "PAD-BGN", maxPence: pence(50_000) })),
    });
    expect(padToBgn.status).toBe(200);
    const outTicket = padToBgn.body.data.eticket;
    const outScope = buildDelayRepayScope({ utn: outTicket.utn, maxPence: pence(outTicket.totalPence) });

    // Unlinked boardAt, unlinked alightAt, and self-collapsed route all refuse BEFORE Darwin or TisLedger.
    darwinCalls = 0;
    delayRepayCalls = 0;
    for (const [label, body] of [
      ["unlinked boardAt", { barcode233: outTicket.barcode233, from: "PAD", to: "BGN", boardAt: "MAN", leg: "outward", serviceId: "DIVERTED_EUS_BGN_1", mandate: await sign(outScope) }],
      ["unlinked alightAt", { barcode233: outTicket.barcode233, from: "PAD", to: "BGN", alightAt: "PLY", leg: "outward", serviceId: "DIVERTED_EUS_BGN_1", mandate: await sign(outScope) }],
      ["self-collapsed board route", { barcode233: outTicket.barcode233, from: "PAD", to: "EUS", boardAt: "EUS", leg: "outward", serviceId: "DIVERTED_EUS_BGN_1", mandate: await sign(outScope) }],
    ] as const) {
      const res = await post("/v1/tickets/delay-repay", body);
      expect({ label, status: res.status, code: res.body.code }).toEqual({ label, status: 400, code: "station_not_linked" });
    }
    expect(darwinCalls).toBe(0);
    expect(delayRepayCalls).toBe(0);

    // Valid linked pair (MAN -> MCV) for a different sold route still fails at TisLedger (403).
    const forgedSoldRoute = await post("/v1/tickets/delay-repay", {
      barcode233: outTicket.barcode233,
      from: "MAN",
      to: "EDB",
      boardAt: "MCV",
      leg: "outward",
      serviceId: "DIVERTED_MCV_EDB_1",
      mandate: await sign(outScope),
    });
    expect(forgedSoldRoute.status).toBe(403);
    expect(delayRepayCalls).toBe(1);

    // Diverted origin PAD -> BGN with boardAt EUS settles once and replays idempotently.
    const outClaimBody = {
      barcode233: outTicket.barcode233,
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      leg: "outward",
      serviceId: "DIVERTED_EUS_BGN_1",
      mandate: await sign(outScope),
    };
    const paidOut = await post("/v1/tickets/delay-repay", outClaimBody);
    expect(paidOut.status).toBe(200);
    expect(paidOut.body.data).toMatchObject({
      utn: outTicket.utn,
      eligible: true,
      bandMinutes: 30,
      duplicate: false,
      service: { serviceId: "DIVERTED_EUS_BGN_1", delayMinutes: 35 },
    });
    const replayOut = await post("/v1/tickets/delay-repay", outClaimBody);
    expect(replayOut.status).toBe(200);
    expect(replayOut.body.data).toMatchObject({
      duplicate: true,
      cumulativePaidPence: paidOut.body.data.deltaPence,
    });

    // 2. Diverted destination ticket sold BGN -> PAD (train arrived at linked terminal EUS).
    const bgnToPad = await post("/v1/tickets/issue", {
      from: "BGN",
      to: "PAD",
      date: "2027-01-12",
      mandate: await sign(buildRailTicketScope({ crsRoute: "BGN-PAD", maxPence: pence(50_000) })),
    });
    expect(bgnToPad.status).toBe(200);
    const inTicket = bgnToPad.body.data.eticket;
    const inScope = buildDelayRepayScope({ utn: inTicket.utn, maxPence: pence(inTicket.totalPence) });
    const paidIn = await post("/v1/tickets/delay-repay", {
      barcode233: inTicket.barcode233,
      from: "BGN",
      to: "PAD",
      alightAt: "EUS",
      leg: "outward",
      serviceId: "DIVERTED_BGN_EUS_1",
      mandate: await sign(inScope),
    });
    expect(paidIn.status).toBe(200);
    expect(paidIn.body.data).toMatchObject({
      utn: inTicket.utn,
      eligible: true,
      bandMinutes: 60,
      duplicate: false,
      service: { serviceId: "DIVERTED_BGN_EUS_1", delayMinutes: 65 },
    });
  });

  // admits: integration: exercises real Mandate verification, signGatewayAttestation, attestTicketRequest, and callback ordering across yield* steps so recordOrder/onOrder can never fire before attestation succeeds.
  test("sellQuoted never calls recordOrder or onOrder when TIS_ATTESTATION_KEY is unset or short", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_sell_quoted_attest_guard",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 1,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6020) })],
      principal: { _tag: "member", member_id: "passenger_uk_8" },
    });
    const pad = HeraSchema.decodeSync(CrsCode, "PAD");
    const cdf = HeraSchema.decodeSync(CrsCode, "CDF");
    const quote = {
      from: pad,
      to: cdf,
      travelDate: "2027-01-12",
      farePence: pence(6020),
      legs: [{ from: pad, to: cdf, farePence: pence(6020), fareDisplay: "£60.20", ticketType: "SDS", tocCode: "GW" }],
      couponType: "single" as const,
      scheme: "dr15" as const,
      party: { adults: 1, children: 0, railcard: null },
    };

    for (const weak of [undefined, "", " ".repeat(32), "short", `${" ".repeat(16)}short`]) {
      const events: string[] = [];
      const { tis, issueCalls } = makeRealTisHarness();
      const error = await Effect.runPromise(
        Effect.flip(
          sellQuoted(
            {
              env: {
                SESSION_SIGNING_KEY: TEST_SIGNING_KEY,
                ...(weak === undefined ? {} : { TIS_ATTESTATION_KEY: weak }),
              },
              clients: { darwin: undefined, journey: undefined, tis: Hera.rpcClient(tis, { service: "tis" }) },
            },
            quote,
            proof,
            {
              now: FIXED_NOW,
              expectedRpId: RP_ID,
              expectedOrigin: ORIGIN,
              recordOrder: () => Effect.sync(() => void events.push("recordOrder")),
              onOrder: () => void events.push("onOrder"),
            },
          ),
        ),
      );
      expect(error).toMatchObject({ httpStatus: 503, code: "secret_unconfigured" });
      expect(events).toEqual([]);
      expect(issueCalls).toHaveLength(0);
    }

    // Positive control: with a valid attestation key, callbacks run in order right before tis.issue.
    const events: string[] = [];
    const { tis } = makeRealTisHarness();
    const tracedTis: TisBinding = {
      ...tis,
      issue(orgId, request, meta) {
        events.push("tis.issue");
        return tis.issue(orgId, request, meta);
      },
    };
    const sold = await Effect.runPromise(
      sellQuoted(
        {
          env: { SESSION_SIGNING_KEY: TEST_SIGNING_KEY, TIS_ATTESTATION_KEY: "test-tis-attestation-key" },
          clients: { darwin: undefined, journey: undefined, tis: Hera.rpcClient(tracedTis, { service: "tis" }) },
        },
        quote,
        proof,
        {
          now: FIXED_NOW,
          expectedRpId: RP_ID,
          expectedOrigin: ORIGIN,
          recordOrder: () => Effect.sync(() => void events.push("recordOrder")),
          onOrder: () => void events.push("onOrder"),
        },
      ),
    );
    expect(sold.issued.utn).toMatch(/^ZZ/);
    expect(events).toEqual(["recordOrder", "onOrder", "tis.issue"]);
  });

  // admits: boundary-io: gateway /healthz reads env.TIS_ATTESTATION_KEY directly and must mirror isAttestationKeyConfigured's 16-trimmed-char floor rather than truthy Boolean().
  test("reports attestationConfigured false on gateway /healthz for missing, blank, short, or whitespace-padded TIS_ATTESTATION_KEY", async () => {
    const fetchGateway = createGatewayFetch();
    const { tis } = makeRealTisHarness();
    for (const [key, expected] of [
      [null, false],
      ["", false],
      [" ".repeat(32), false],
      ["short", false],
      [`${" ".repeat(16)}short`, false],
      ["test-tis-attestation-key", true],
      [`  ${"a".repeat(16)}  `, true],
    ] as const) {
      const response = await fetchGateway(
        new Request("https://gateway.test/healthz"),
        makeEnv(tis, TEST_SIGNING_KEY, undefined, key),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { attestationConfigured: boolean };
      expect(body.attestationConfigured).toBe(expected);
    }
  });
});
