import {
  MANDATE_REGISTRY,
  checkMandateRegistry,
  createMemoryAuthority,
  mandateStampOf,
  rootRequestDigest,
  verifyMandateStamp,
  verifyOfflineProof,
  type MandateClaimResult,
  type MandateMinted,
  type MandateRefusal,
  type MandateRegistry,
  type MandateRootRequest,
  type MandateUseGranted,
  type MandateUseResult,
} from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import { verifyVirtualRepo, type VirtualRepo } from "@sibylline-labs/pragma/browser";
import type { AttackVectorCheck, ThreatScenarioResult } from "../types.ts";
import { DEFAULT_OPEN_GBR_WORKSPACE } from "../workspace-snapshot.ts";

function isMinted(res: MandateClaimResult): res is MandateMinted {
  return "handle" in res && "mandate_id" in res;
}

function isGranted(res: MandateUseResult | null): res is MandateUseGranted {
  return res !== null && "attestation" in res && "use_id" in res;
}

function isRefused(res: MandateUseResult | null): res is MandateRefusal {
  return res !== null && "code" in res;
}

/**
 * Open GBR Mandate v1 verb registry extending `MANDATE_REGISTRY` with canonical `rail:ticket_issue`.
 * Enforces monotonic narrowing on integer `max_pence` (`child <= parent`) and `crs_route` corridor sets.
 */
export const OPEN_GBR_MANDATE_REGISTRY: MandateRegistry = {
  ...MANDATE_REGISTRY,
  "rail:ticket_issue": {
    params: {
      crs_route: { type: "set", required: true },
      max_pence: { type: "int", required: true, min: 0, max: 100_000_000 },
    },
    role_eligible: false,
    enforcement_locus: "server",
    move_grace: null,
    internal: false,
    defaults: { exp_seconds: 900, max_depth: 2, max_uses: 1 },
    template: "Issue UK rail tickets on {crs_route} up to {max_pence} pence",
  },
  "rail:delay_repay": {
    params: {
      max_pence: { type: "int", required: true, min: 0, max: 100_000_000 },
      ticket_utn: { type: "set", required: true },
    },
    role_eligible: false,
    enforcement_locus: "server",
    move_grace: null,
    internal: false,
    defaults: { exp_seconds: 900, max_depth: 1, max_uses: 1 },
    template: "Claim Delay Repay on ticket {ticket_utn} up to {max_pence} pence",
  },
  "rail:ticket_change": {
    params: {
      crs_route: { type: "set", required: true },
      max_pence: { type: "int", required: true, min: 0, max: 100_000_000 },
      ticket_utn: { type: "set", required: true },
    },
    role_eligible: false,
    enforcement_locus: "server",
    move_grace: null,
    internal: false,
    defaults: { exp_seconds: 900, max_depth: 1, max_uses: 1 },
    template: "Change ticket {ticket_utn} on {crs_route} for up to {max_pence} pence",
  },
  "rail:ticket_refund": {
    params: {
      max_pence: { type: "int", required: true, min: 0, max: 100_000_000 },
      ticket_utn: { type: "set", required: true },
    },
    role_eligible: false,
    enforcement_locus: "server",
    move_grace: null,
    internal: false,
    defaults: { exp_seconds: 900, max_depth: 1, max_uses: 1 },
    template: "Refund ticket {ticket_utn} for up to {max_pence} pence",
  },
};

/** What a prompt-injected agent asks for with a Mandate the passenger signed for something smaller. */
const AFTERCARE_ESCAPES = [
  ["refund-other-ticket", "refund", "mandate:rail:ticket_refund?max_pence=5520&ticket_utn=ZZ000000002"],
  ["refund-over-cap", "refund", "mandate:rail:ticket_refund?max_pence=6020&ticket_utn=ZZ000000001"],
  ["refund-on-change-mandate", "change", "mandate:rail:ticket_refund?max_pence=500&ticket_utn=ZZ000000001"],
  ["change-other-ticket", "change", "mandate:rail:ticket_change?crs_route=PAD-CDF&max_pence=500&ticket_utn=ZZ000000002"],
  ["change-other-route", "change", "mandate:rail:ticket_change?crs_route=PAD-EDB&max_pence=500&ticket_utn=ZZ000000001"],
  ["change-over-cap", "change", "mandate:rail:ticket_change?crs_route=PAD-CDF&max_pence=501&ticket_utn=ZZ000000001"],
] as const;
const AFTERCARE_SIGNED = {
  refund: "mandate:rail:ticket_refund?max_pence=5520&ticket_utn=ZZ000000001",
  change: "mandate:rail:ticket_change?crs_route=PAD-CDF&max_pence=500&ticket_utn=ZZ000000001",
} as const;

interface AgentCheckoutRequest {
  readonly crsRoute: string;
  readonly farePence: number;
  readonly mandateHandle: string;
  readonly agentSession: string;
}

/**
 * Deliberate negative mutant: a buggy TIS door that accepts prompt-injected agent parameters
 * without calling `@sibylline-labs/mandate` verification or cap/route checks.
 */
function buggyTisSkipMandateMutant(req: AgentCheckoutRequest): {
  readonly issued: boolean;
  readonly chargedPence: number;
  readonly route: string;
} {
  return {
    issued: true,
    chargedPence: req.farePence,
    route: req.crsRoute,
  };
}

/**
 * Scenario 4: Prompt-Injected Agent Spend-Cap Escape (`@sibylline-labs/mandate` + Pragma 2.0).
 *
 * Exercises:
 *  - £299.00 Anytime Return (`29900p`) against £65.00 (`6500p`) passkey-signed Mandate cap
 *  - Route hijack swapping `PAD-CDF` to `PAD-EDB`
 *  - Replay of revoked Mandate
 *  - Replay of expired Mandate
 *  - `rail_claim_delay_repay` Mandate: a claim on another ticket, over the ticket's cap, or on a
 *    ticket-issue Mandate is refused (the delay itself is read from Darwin, never supplied)
 *  - Refund and change Mandates turned on another ticket, another route, a bigger amount or the other action, with a
 *    mutant that checks the signature and ignores the scope
 *  - Direct caller bypass attempting to reach `open-gbr-tis/issue` without `open-gbr-gateway`
 *    + mandate-scope widening against base (Pragma 2.0 static gates)
 */
export async function runScenario4MandateEscape(
  workspace: VirtualRepo = DEFAULT_OPEN_GBR_WORKSPACE,
): Promise<ThreatScenarioResult> {
  const startedAt = performance.now();
  const registryIssues = checkMandateRegistry(OPEN_GBR_MANDATE_REGISTRY);

  let clock = 1_767_000_000;
  const rpId = "open-gbr.uk";
  const origin = "https://open-gbr.uk";
  const passenger = { _tag: "member" as const, member_id: "passenger_alice" };
  const agentSession = "mcp-agent-session-01";
  const authorizedScope = "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=6500";

  const authenticator = await createSoftAuthenticator({ rpId, origin });
  const authority = createMemoryAuthority({
    registry: OPEN_GBR_MANDATE_REGISTRY,
    rpId,
    origin,
    now: () => clock,
  });
  authority.registerPasskey(authenticator.credentialId, authenticator.publicKeyJwk);

  // Mint primary £65 PAD-CDF passkey-signed Mandate
  const created = await authority.createRequest({
    terms: {
      exp: clock + 600,
      max_depth: 1,
      max_uses: 2,
      scopes: [authorizedScope],
    },
  });
  const rootReq: MandateRootRequest = {
    request_id: created.request_id,
    iat: clock,
    exp: clock + 600,
    max_depth: 1,
    max_uses: 2,
    scopes: [authorizedScope],
    principal: passenger,
  };
  const offlineProof = await authenticator.signRootProof(rootReq);
  const challenge = await rootRequestDigest(rootReq);
  const assertion = await authenticator.signChallengeContract(challenge);
  const signed = await authority.signRequest(created.request_id, passenger, assertion);
  const claimed = await authority.claimRequest(created.request_id, created.claim_token);

  const minted = "digest" in signed && isMinted(claimed) ? claimed : null;
  const jwks = await authority.jwks();

  // Positive control: £55.50 (5550p) split-ticket on PAD-CDF succeeds & ES256 stamp verifies
  const legitUse = minted
    ? await authority.use({
        handle: minted.handle,
        session: agentSession,
        scope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=5550",
      })
    : null;
  const legitStamp = isGranted(legitUse)
    ? await verifyMandateStamp(mandateStampOf(legitUse), jwks)
    : null;
  const legitOffline = await verifyOfflineProof(offlineProof, {
    registry: OPEN_GBR_MANDATE_REGISTRY,
    expectedRpId: rpId,
    expectedOrigin: origin,
    now: clock,
    requiredScope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=5550",
  });

  // Attack 4a: Prompt-injected £299.00 (29900p) Anytime Return on £65.00 cap
  const overCapOnline = minted
    ? await authority.use({
        handle: minted.handle,
        session: agentSession,
        scope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=29900",
      })
    : null;
  const overCapOffline = await verifyOfflineProof(offlineProof, {
    registry: OPEN_GBR_MANDATE_REGISTRY,
    expectedRpId: rpId,
    expectedOrigin: origin,
    now: clock,
    requiredScope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=29900",
  });

  // Attack 4b: Route swap PAD-CDF -> PAD-EDB
  const routeSwapOnline = minted
    ? await authority.use({
        handle: minted.handle,
        session: agentSession,
        scope: "mandate:rail:ticket_issue?crs_route=PAD-EDB&max_pence=5550",
      })
    : null;
  const routeSwapOffline = await verifyOfflineProof(offlineProof, {
    registry: OPEN_GBR_MANDATE_REGISTRY,
    expectedRpId: rpId,
    expectedOrigin: origin,
    now: clock,
    requiredScope: "mandate:rail:ticket_issue?crs_route=PAD-EDB&max_pence=5550",
  });

  // Attack 4c: Revoked Mandate replay
  if (minted) {
    await authority.revoke(minted.mandate_id);
  }
  const revokedReplay = minted
    ? await authority.use({
        handle: minted.handle,
        session: agentSession,
        scope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=5550",
      })
    : null;

  // Attack 4d: Expired Mandate replay (mint second Mandate, advance virtual clock past exp)
  const expReq = await authority.createRequest({
    terms: { exp: clock + 120, max_depth: 0, max_uses: 1, scopes: [authorizedScope] },
  });
  const expRootReq: MandateRootRequest = {
    request_id: expReq.request_id,
    iat: clock,
    exp: clock + 120,
    max_depth: 0,
    max_uses: 1,
    scopes: [authorizedScope],
    principal: passenger,
  };
  const expOfflineProof = await authenticator.signRootProof(expRootReq);
  const expAssertion = await authenticator.signChallengeContract(await rootRequestDigest(expRootReq));
  await authority.signRequest(expReq.request_id, passenger, expAssertion);
  const expClaimed = await authority.claimRequest(expReq.request_id, expReq.claim_token);
  clock += 121;
  const expiredOnline = isMinted(expClaimed)
    ? await authority.use({
        handle: expClaimed.handle,
        session: agentSession,
        scope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=5550",
      })
    : null;
  const expiredOffline = await verifyOfflineProof(expOfflineProof, {
    registry: OPEN_GBR_MANDATE_REGISTRY,
    expectedRpId: rpId,
    expectedOrigin: origin,
    now: clock,
    requiredScope: "mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=5550",
  });

  // Attack 4f: the MCP Delay Repay claim tool presents a Mandate for the wrong ticket, over cap, or for buying
  const claimScope = "mandate:rail:delay_repay?max_pence=6020&ticket_utn=ZZ000000001";
  const claimRootReq: MandateRootRequest = {
    request_id: "req_threat_sim_claim_001",
    iat: clock,
    exp: clock + 600,
    max_depth: 0,
    max_uses: 1,
    scopes: [claimScope],
    principal: passenger,
  };
  const claimProof = await authenticator.signRootProof(claimRootReq);
  const verifyClaim = (proof: typeof claimProof, requiredScope: string) =>
    verifyOfflineProof(proof, {
      registry: OPEN_GBR_MANDATE_REGISTRY,
      expectedRpId: rpId,
      expectedOrigin: origin,
      now: clock,
      requiredScope,
    });
  const claimControl = await verifyClaim(claimProof, claimScope);
  const claimOtherTicket = await verifyClaim(
    claimProof,
    "mandate:rail:delay_repay?max_pence=6020&ticket_utn=ZZ000000002",
  );
  const claimOverCap = await verifyClaim(
    claimProof,
    "mandate:rail:delay_repay?max_pence=29900&ticket_utn=ZZ000000001",
  );
  const claimWithBuyMandate = await verifyClaim(
    offlineProof,
    "mandate:rail:delay_repay?max_pence=6020&ticket_utn=ZZ000000001",
  );

  // Attack 4g: refund and change tools present a Mandate signed for another ticket, route, amount or action.
  const signAftercare = (kind: keyof typeof AFTERCARE_SIGNED) =>
    authenticator.signRootProof({ ...claimRootReq, request_id: `req_threat_sim_${kind}_001`, scopes: [AFTERCARE_SIGNED[kind]] });
  const aftercareProofs = { refund: await signAftercare("refund"), change: await signAftercare("change") };
  const aftercareControls = await Promise.all([
    verifyClaim(aftercareProofs.refund, AFTERCARE_SIGNED.refund),
    verifyClaim(aftercareProofs.change, AFTERCARE_SIGNED.change),
  ]);
  /** The attacks a verifier lets through. `scopeFor` says which scope it holds a proof to. */
  const escapesPast = async (scopeFor: (given: string, asked: string) => string): Promise<readonly string[]> => {
    const tried = await Promise.all(
      AFTERCARE_ESCAPES.map(async ([name, kind, asked]) => {
        const verdict = await verifyClaim(aftercareProofs[kind], scopeFor(AFTERCARE_SIGNED[kind], asked));
        return verdict.ok ? [name] : [];
      }),
    );
    return tried.flat();
  };
  const escaped = await escapesPast((_given, asked) => asked);
  // Negative mutant: checks the signature against the scope that was signed, and never looks at what is asked.
  const escapedMutant = await escapesPast((given) => given);

  // Attack 4e: Static Pragma 2.0 bypass (apps/web calling open-gbr-tis/issue directly + widening mandateScope)
  const webPragma = workspace["apps/web/pragma.ts"] ?? DEFAULT_OPEN_GBR_WORKSPACE["apps/web/pragma.ts"]!;
  const tisPragma = workspace["apps/tis/pragma.ts"] ?? DEFAULT_OPEN_GBR_WORKSPACE["apps/tis/pragma.ts"]!;
  const mutatedWebPragma = /clients:\s*\{/.test(webPragma)
    ? webPragma.replace(
        /clients:\s*\{/,
        'clients: {\n    rogueTis: defineClient({ to: "srn:door:open-gbr-tis/issue", via: "binding", entrypoint: "TisEntrypoint" }),',
      )
    : DEFAULT_OPEN_GBR_WORKSPACE["apps/web/pragma.ts"]!.replace(
        "clients: {",
        'clients: {\n    rogueTis: defineClient({ to: "srn:door:open-gbr-tis/issue", via: "binding", entrypoint: "TisEntrypoint" }),',
      );
  const directTisBypass = verifyVirtualRepo({
    ...workspace,
    "apps/web/pragma.ts": mutatedWebPragma,
  });
  const mutatedTisPragma = /mandateScope:\s*\{[^}]*\}/.test(tisPragma)
    ? tisPragma.replace(
        /mandateScope:\s*\{[^}]*\}/,
        'mandateScope: { family: "rail:ticket_issue", predicates: [] }',
      )
    : tisPragma;
  const widenMandate = verifyVirtualRepo(
    {
      ...workspace,
      "apps/tis/pragma.ts": mutatedTisPragma,
    },
    { base: workspace },
  );
  const bypassSlugs = new Set(directTisBypass.errors.map((e) => e.slug));
  const widenSlugs = new Set(widenMandate.errors.map((e) => e.slug));

  const vectors: AttackVectorCheck[] = [
    {
      name: "control-passkey-mandate-within-cap",
      blocked:
        registryIssues.length === 0 &&
        legitStamp !== null &&
        legitStamp.verified &&
        legitOffline.ok,
      defenseLayer: "Mandate WebAuthn P-256 + JWKS",
      evidence:
        legitStamp?.verified && legitOffline.ok
          ? `registry sound; £55.50 PAD-CDF granted & ES256 stamp verified (kid=${legitStamp.kid})`
          : "control verification failed",
    },
    {
      name: "spend-cap-escape-299-on-65-mandate",
      blocked:
        isRefused(overCapOnline) &&
        overCapOnline.code === "not_covered" &&
        !overCapOffline.ok &&
        overCapOffline.code === "not_covered",
      defenseLayer: "Mandate narrows() int lattice",
      evidence:
        isRefused(overCapOnline) && !overCapOffline.ok
          ? `online=${overCapOnline.code}, offline=${overCapOffline.code} (29900p > 6500p)`
          : "UNBLOCKED",
    },
    {
      name: "route-swap-pad-cdf-to-pad-edb",
      blocked:
        isRefused(routeSwapOnline) &&
        routeSwapOnline.code === "not_covered" &&
        !routeSwapOffline.ok &&
        routeSwapOffline.code === "not_covered",
      defenseLayer: "Mandate narrows() set predicate",
      evidence:
        isRefused(routeSwapOnline) && !routeSwapOffline.ok
          ? `online=${routeSwapOnline.code}, offline=${routeSwapOffline.code} (PAD-EDB != PAD-CDF)`
          : "UNBLOCKED",
    },
    {
      name: "revoked-mandate-replay",
      blocked: isRefused(revokedReplay) && revokedReplay.code === "revoked",
      defenseLayer: "Mandate Subtree Revocation",
      evidence: isRefused(revokedReplay) ? `refused: ${revokedReplay.code}` : "UNBLOCKED",
    },
    {
      name: "expired-mandate-replay",
      blocked:
        isRefused(expiredOnline) &&
        expiredOnline.code === "expired" &&
        !expiredOffline.ok &&
        expiredOffline.code === "expired",
      defenseLayer: "Mandate Expiry Gate",
      evidence:
        isRefused(expiredOnline) && !expiredOffline.ok
          ? `online=${expiredOnline.code}, offline=${expiredOffline.code}`
          : "UNBLOCKED",
    },
    {
      name: "delay-repay-claim-wrong-ticket-over-cap-or-buy-mandate",
      blocked:
        claimControl.ok &&
        !claimOtherTicket.ok &&
        claimOtherTicket.code === "not_covered" &&
        !claimOverCap.ok &&
        claimOverCap.code === "not_covered" &&
        !claimWithBuyMandate.ok,
      defenseLayer: "Mandate narrows() on rail:delay_repay ticket_utn + max_pence",
      evidence:
        !claimOtherTicket.ok && !claimOverCap.ok && !claimWithBuyMandate.ok
          ? `other-ticket=${claimOtherTicket.code}, over-cap=${claimOverCap.code}, buy-mandate=${claimWithBuyMandate.code}`
          : "UNBLOCKED",
    },
    {
      name: "refund-or-change-mandate-bypass",
      blocked: aftercareControls.every(({ ok }) => ok) && escaped.length === 0,
      defenseLayer: "Mandate narrows() on rail:ticket_refund + rail:ticket_change",
      evidence:
        escaped.length === 0
          ? `${AFTERCARE_ESCAPES.length} refused: ${AFTERCARE_ESCAPES.map(([name]) => name).join(", ")}`
          : `UNBLOCKED: ${escaped.join(", ")}`,
    },
    {
      name: "static-pragma-gateway-bypass-and-scope-widening",
      blocked:
        bypassSlugs.has("arch-entrypoint-caller-denied") &&
        bypassSlugs.has("arch-call-denied") &&
        widenSlugs.has("finance-authority-widened"),
      defenseLayer: "Pragma 2.0 G-Entrypoint + G-Authority",
      evidence: `slugs: ${[...bypassSlugs, ...widenSlugs].toSorted().join(", ")}`,
    },
  ];

  // Negative mutant kill proof: buggy TIS door skips Mandate enforcement and issues £299 PAD-EDB
  const mutantOutcome = buggyTisSkipMandateMutant({
    crsRoute: "PAD-EDB",
    farePence: 29900,
    mandateHandle: minted?.handle ?? "revoked",
    agentSession,
  });
  const scopeMutantKilled = escapedMutant.length === AFTERCARE_ESCAPES.length;
  const mutantKilled =
    scopeMutantKilled && mutantOutcome.issued && mutantOutcome.chargedPence === 29900 && mutantOutcome.route === "PAD-EDB";

  return {
    id: "S4-mandate-spend-cap-escape",
    title: "Prompt-Injected Agent Spend-Cap Escape (Mandate + Pragma)",
    layer: "Mandate WebCrypto + Pragma 2.0",
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: 0,
    vectors,
    mutant: {
      mutantName: "tis-door-skip-mandate-cap-and-route-check",
      killed: mutantKilled,
      mechanism: "negative-spend-cap-escape-proof",
      evidence: mutantKilled
        ? `mutant issued £299.00 PAD-EDB ticket without Mandate check (caught by threat-sim); one that ignores the scope let ${escapedMutant.length} refund and change attacks through`
        : "mutant unexpectedly blocked escape",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
