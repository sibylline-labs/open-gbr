import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import {
  attenuateOfflineProof,
  createMemoryReplayStore,
  exportPublicJwk,
  generateP256KeyPair,
  MANDATE_LINK_JWS_TYP,
  rootRequestDigest,
  signCompactEs256Jws,
  signHttpRequest,
} from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import type { Pence } from "@open-gbr/rail-core";
import type { JourneyBinding } from "../src/index.ts";

const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { default: tisWorker } = await import("../../tis/src/index.ts");
const { buildRailTicketScope, createGatewayFetch, RAIL_MANDATE_REGISTRY } = await import("../src/index.ts");

const TEST_SIGNING_KEY = "test-gateway-session-signing-key-32bytes-min";
const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const FIXED_NOW = 1_767_000_000;

interface TisSpy {
  readonly fetcher: Fetcher;
  readonly calls: Array<{
    readonly url: string;
    readonly digest: string | null;
    readonly attestation: string | null;
    readonly body: Record<string, unknown>;
  }>;
}

function makeTisSpy(override?: (req: Request) => Promise<Response>): TisSpy {
  const calls: TisSpy["calls"] = [];
  const tisFetch = tisWorker.fetch as (...args: ReadonlyArray<unknown>) => Response | Promise<Response>;
  const fetcher = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input, init);
      const clone = req.clone();
      const body = (await clone.json()) as Record<string, unknown>;
      calls.push({
        url: req.url,
        digest: req.headers.get("x-mandate-verified-digest"),
        attestation: req.headers.get("x-gateway-mandate-attestation"),
        body,
      });
      if (override) return override(req);
      return tisFetch(req, {}, { waitUntil() {} });
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function makeEnv(tis: Fetcher, signingKey = TEST_SIGNING_KEY) {
  return {
    SESSION_SIGNING_KEY: signingKey,
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    JOURNEY: undefined as unknown as JourneyBinding,
    TIS: tis,
  };
}

describe("gateway cryptographic Mandate verification", () => {
  // admits: integration: exercises real WebAuthn ES256 verification, Hera verifier minting, HMAC attestation, and bffClient TIS forwarding end to end.
  test("mints srn:obj:tis/mandate#verified and forwards HMAC-attested request to apps/tis on valid passkey proof", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_pad_cdf_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 1,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: ["PAD-BRI", "PAD-CDF"], maxPence: 5550 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_1" },
    });

    const spy = makeTisSpy();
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
          mandate: proof,
        }),
      }),
      makeEnv(spy.fetcher),
    );

    expect(res.status).toBe(200);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]!.digest).toBeTruthy();
    expect(spy.calls[0]!.attestation).toMatch(/^[0-9a-f]{64}$/);

    const payload = (await res.json()) as any;
    expect(payload.data.farePence).toBe(5550);
    expect(payload.data.fareDisplay).toBe("£55.50");
    expect(payload.data.bookingFeePence).toBe(0);
    expect(payload.data.mandate.maxPence).toBe(5550);
    expect(payload.data.mandate.crsRoute).toBe("PAD-CDF");
    expect(payload.data.eticket.barcodeType).toBe("06");
    expect(payload.data.eticket.issuingSystemId).toBe("ZZ");
    expect(payload.data.eticket.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(payload.data.eticket.validForRailTravel).toBe(false);
    expect(payload.data.delayRepay.status).toBe("live_assessed");
  });

  // admits: algorithmic: verifies monotonic ES256 JWS child delegation narrows max_pence and crs_route and rejects spend above the child cap even when within root cap.
  test("enforces monotonic child delegation attenuation and rejects over-child-cap spend before apps/tis", async () => {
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
      scopes: [buildRailTicketScope({ crsRoute: ["PAD-BRI", "PAD-CDF"], maxPence: 10000 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_2" },
      cnf: { jwk: agentPub },
    });

    const narrowed = await attenuateOfflineProof(
      rootProof,
      agentKey.privateKey,
      {
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 5600 as Pence })],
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

    const spy = makeTisSpy();
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // Over child cap (5601 > 5600), even though parent root allowed 10000 -> MUST fail closed 403 before TIS.
    const overChild = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 5601, mandate: narrowed.proof }),
      }),
      makeEnv(spy.fetcher),
    );
    expect(overChild.status).toBe(403);
    expect(spy.calls).toHaveLength(0);

    // Narrowed out route (PAD-BRI dropped by child link) -> MUST fail closed 403 before TIS.
    const droppedRoute = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "BRI", farePence: 5100, mandate: narrowed.proof }),
      }),
      makeEnv(spy.fetcher),
    );
    expect(droppedRoute.status).toBe(403);
    expect(spy.calls).toHaveLength(0);

    // Within child cap and allowed route -> succeeds with depth=1.
    const okRes = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 5550, mandate: narrowed.proof }),
      }),
      makeEnv(spy.fetcher),
    );
    expect(okRes.status).toBe(200);
    expect(spy.calls).toHaveLength(1);
    const body = (await okRes.json()) as any;
    expect(body.data.mandate.depth).toBe(1);
    expect(body.data.mandate.maxPence).toBe(5600);

    // Compromised agent holding real cnf.jwk private key attempts to widen max_pence beyond root -> 403 widened, 0 extra TIS calls.
    const parentDigest = await rootRequestDigest(rootProof.root.request);
    const widenedLink = await signCompactEs256Jws(
      {
        parent_digest: parentDigest,
        iat: FIXED_NOW - 5,
        exp: FIXED_NOW + 300,
        max_depth: 1,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 99999 as Pence })],
      },
      agentKey.privateKey,
      { typ: MANDATE_LINK_JWS_TYP },
    );
    const widenedProof = { ...rootProof, links: [widenedLink] };
    const widenedRes = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 5550, mandate: widenedProof }),
      }),
      makeEnv(spy.fetcher),
    );
    expect(widenedRes.status).toBe(403);
    expect(((await widenedRes.json()) as any).reason).toBe("widened");
    expect(spy.calls).toHaveLength(1);
  });

  // admits: boundary-io: pins fail-closed 403 refusal and zero TIS calls across tampered, forged, UV=0, expired, over-budget, wrong-route, wrong-origin, and missing proofs.
  test("fails closed with HTTP 403 and zero apps/tis calls on every invalid Mandate attack vector", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const validProof = await auth.signRootProof({
      request_id: "req_neg_base",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 5550 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_3" },
    });

    const noUvProof = await auth.signRootProof(
      {
        request_id: "req_neg_nouv",
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6000 as Pence })],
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
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6000 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_3" },
    });

    const tamperedBudget = {
      ...validProof,
      root: {
        ...validProof.root,
        request: {
          ...validProof.root.request,
          scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 999999 as Pence })],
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
        label: "over-budget by 1 penny (5551 > 5550)",
        body: { from: "PAD", to: "CDF", farePence: 5551, mandate: validProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "not_covered",
      },
      {
        label: "wrong corridor (PAD-BRI vs signed PAD-CDF)",
        body: { from: "PAD", to: "BRI", farePence: 5100, mandate: validProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "not_covered",
      },
      {
        label: "expired mandate",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: validProof },
        now: FIXED_NOW + 601,
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "expired",
      },
      {
        label: "tampered scope spend cap",
        body: { from: "PAD", to: "CDF", farePence: 9250, mandate: tamperedBudget },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "challenge_mismatch",
      },
      {
        label: "forged WebAuthn signature",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: forgedSignature },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "invalid_signature",
      },
      {
        label: "missing user verification (UV=0)",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: noUvProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "user_verification_required",
      },
      {
        label: "wrong WebAuthn ceremony origin",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: wrongOriginProof },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "origin_mismatch",
      },
      {
        label: "missing rpId when server expectedRpId is unpinned",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: missingRpIdProof },
        expectedReason: "rp_id_mismatch",
      },
      {
        label: "missing mandate proof",
        body: { from: "PAD", to: "CDF", farePence: 5550 },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "missing_proof",
      },
      {
        label: "malformed mandate object",
        body: { from: "PAD", to: "CDF", farePence: 5550, mandate: { forged: true } },
        expectedRpId: RP_ID,
        expectedOrigin: ORIGIN,
        expectedReason: "invalid_format",
      },
    ];

    const spy = makeTisSpy();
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
        makeEnv(spy.fetcher),
      );

      expect(res.status, c.label).toBe(403);
      expect(res.headers.get("content-type"), c.label).toContain("application/problem+json");
      const problem = (await res.json()) as any;
      expect(problem.status, c.label).toBe(403);
      expect(problem.reason, c.label).toBe(c.expectedReason);
    }

    expect(spy.calls).toHaveLength(0);
  });

  // admits: boundary-io: verifies HTTP Request Proof-of-Possession (X-Mandate-Proof + X-Mandate-Pop) body digest binding and replay rejection before apps/tis.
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
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6000 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_4" },
      cnf: { jwk: leafPub },
    });

    const rawBody = JSON.stringify({ from: "PAD", to: "CDF", farePence: 5550 });
    const signed = await signHttpRequest(
      { method: "POST", url: "https://gateway.test/v1/tickets/issue" },
      proof,
      leafKey.privateKey,
      { body: rawBody, iat: FIXED_NOW },
    );

    const spy = makeTisSpy();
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
      makeEnv(spy.fetcher),
    );
    expect(first.status).toBe(200);
    expect(spy.calls).toHaveLength(1);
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
      makeEnv(spy.fetcher),
    );
    expect(replay.status).toBe(403);
    expect(((await replay.json()) as any).reason).toBe("pop_replayed");
    expect(spy.calls).toHaveLength(1);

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
        body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 5551 }),
      }),
      makeEnv(spy.fetcher),
    );
    expect(mutated.status).toBe(403);
    expect(((await mutated.json()) as any).reason).toBe("pop_body_mismatch");
    expect(spy.calls).toHaveLength(1);
  });

  // admits: boundary-io: proves gateway never fabricates a ticket when SESSION_SIGNING_KEY is unset or apps/tis fails.
  test("fails closed with 503 when SESSION_SIGNING_KEY is unset or apps/tis rejects", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_failclosed_503",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6000 as Pence })],
      principal: { _tag: "member", member_id: "passenger_uk_5" },
    });

    const spy = makeTisSpy();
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
      makeEnv(spy.fetcher, ""),
    );
    expect(noKey.status).toBe(503);
    expect(spy.calls).toHaveLength(0);

    const failingTis = makeTisSpy(async () => new Response("down", { status: 503 }));
    const tisDown = await fetchGateway(
      new Request("https://gateway.test/v1/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: "PAD", to: "CDF", mandate: proof }),
      }),
      makeEnv(failingTis.fetcher),
    );
    expect(tisDown.status).toBe(503);
    expect(failingTis.calls).toHaveLength(1);
  });
});
