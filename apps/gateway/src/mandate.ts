import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  checkMandateRegistry,
  createMemoryReplayStore,
  decodeProofHeader,
  decodeRegisteredScope,
  DEFAULT_MAX_PROOF_HEADER_BYTES,
  MANDATE_POP_HEADER,
  MANDATE_PROOF_HEADER,
  printScope,
  verifyHttpRequest,
  verifyOfflineProof,
  type MandatePrincipal,
  type MandateRegistry,
  type ReplayStore,
} from "@sibylline-labs/mandate";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { verifier } from "@sibylline-labs/hera/v1";
import { type CrsCode, mintPence, type Pence } from "@open-gbr/rail-core";
import type { PasskeySigner } from "../../accounts/src/contract.ts";
import {
  RAIL_DELAY_REPAY_ACTION,
  RAIL_DELAY_REPAY_DOMAIN,
  RAIL_DELAY_REPAY_VERB,
  RAIL_TICKET_CHANGE_VERB,
  RAIL_TICKET_ISSUE_ACTION,
  RAIL_TICKET_ISSUE_DOMAIN,
  RAIL_TICKET_ISSUE_VERB,
  RAIL_TICKET_REFUND_VERB,
} from "../../tis/src/contract.ts";

export { RAIL_TICKET_ISSUE_ACTION, RAIL_TICKET_ISSUE_DOMAIN, RAIL_TICKET_ISSUE_VERB };

const UTN_RE = /^[A-Z0-9]{11}$/;
const CRS_ROUTE_RE = /^[A-Z]{3}-[A-Z]{3}$/;
const MIN_SIGNING_KEY_BYTES = 16;

/**
 * Rail-domain Mandate v1 scope registry enforcing integer `max_pence` spend caps
 * and `crs_route` station-pair corridor sets via Mandate's monotonic `narrows()` lattice.
 */
export const RAIL_MANDATE_REGISTRY: MandateRegistry = {
  [RAIL_TICKET_ISSUE_VERB]: {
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
  [RAIL_DELAY_REPAY_VERB]: {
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
  [RAIL_TICKET_CHANGE_VERB]: {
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
  [RAIL_TICKET_REFUND_VERB]: {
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

const registryErrors = checkMandateRegistry(RAIL_MANDATE_REGISTRY);
if (registryErrors.length > 0) {
  throw new Error(`Invalid rail mandate registry: ${registryErrors.join("; ")}`);
}

/** Formats an origin/destination CRS pair into a canonical Mandate `crs_route` token. */
export function formatCrsRoute(from: CrsCode, to: CrsCode): string {
  return `${from}-${to}`;
}

/**
 * Builds a canonical Mandate v1 scope URI for UK rail ticket issuance.
 * Accepts either a single corridor (`"PAD-CDF"`) or an unsorted list of corridors
 * (sorted into Mandate's canonical set form).
 */
export function buildRailTicketScope(input: {
  readonly crsRoute: string | ReadonlyArray<string>;
  readonly maxPence: Pence;
}): string {
  const routes = typeof input.crsRoute === "string" ? [input.crsRoute] : [...input.crsRoute];
  const uniqueSorted = [...new Set(routes)].toSorted();
  if (uniqueSorted.length === 0 || !uniqueSorted.every((r) => CRS_ROUTE_RE.test(r))) {
    throw new RangeError("crsRoute must contain valid CRS-CRS station pairs");
  }
  if (!Number.isSafeInteger(input.maxPence) || input.maxPence < 0) {
    throw new RangeError("maxPence must be a non-negative safe integer");
  }
  return printScope({
    domain: RAIL_TICKET_ISSUE_DOMAIN,
    action: RAIL_TICKET_ISSUE_ACTION,
    params: [
      ["crs_route", uniqueSorted.join(",")],
      ["max_pence", String(input.maxPence)],
    ],
  });
}

/** The Mandate v1 scope a passenger signs to claim Delay Repay on one ticket. */
export function buildDelayRepayScope(input: { readonly utn: string; readonly maxPence: Pence }): string {
  if (!UTN_RE.test(input.utn)) throw new RangeError("utn must be 11 uppercase alphanumeric characters");
  return printScope({
    domain: RAIL_DELAY_REPAY_DOMAIN,
    action: RAIL_DELAY_REPAY_ACTION,
    params: [
      ["max_pence", String(input.maxPence)],
      ["ticket_utn", input.utn],
    ],
  });
}

/** The Mandate v1 scope a passenger signs to refund one ticket. `maxPence` is the most they expect to be paid. */
export function buildTicketRefundScope(input: { readonly utn: string; readonly maxPence: Pence }): string {
  if (!UTN_RE.test(input.utn)) throw new RangeError("utn must be 11 uppercase alphanumeric characters");
  return printScope({
    domain: "rail",
    action: "ticket_refund",
    params: [
      ["max_pence", String(input.maxPence)],
      ["ticket_utn", input.utn],
    ],
  });
}

/** The Mandate v1 scope a passenger signs to change one ticket. `maxPence` is the most they agree to pay. */
export function buildTicketChangeScope(input: {
  readonly utn: string;
  readonly crsRoute: string;
  readonly maxPence: Pence;
}): string {
  if (!UTN_RE.test(input.utn)) throw new RangeError("utn must be 11 uppercase alphanumeric characters");
  if (!CRS_ROUTE_RE.test(input.crsRoute)) throw new RangeError("crsRoute must be a CRS-CRS station pair");
  return printScope({
    domain: "rail",
    action: "ticket_change",
    params: [
      ["crs_route", input.crsRoute],
      ["max_pence", String(input.maxPence)],
      ["ticket_utn", input.utn],
    ],
  });
}

/** Closed HTTP 403 refusal raised whenever cryptographic Mandate verification fails. */
export class MandateVerificationError extends HeraError.define("MandateVerificationError", {
  code: "forbidden",
  status: 403,
  publicMessage: "Mandate cryptographic verification failed",
  fields: {
    reason: Schema.String,
    check: Schema.optionalKey(Schema.String),
  },
}) {}

/** @pragma:obj srn:obj:tis/mandate#presented (entry) */
export type PresentedMandate = unknown;

/** @pragma:obj srn:obj:tis/mandate#verified (minted: open-gbr-gateway) */
export interface VerifiedMandate {
  readonly mandateId: string;
  readonly rootDigest: string;
  readonly chainDigest: string;
  readonly coveredBy: string;
  readonly crsRoute: string;
  readonly maxPence: Pence;
  readonly farePence: Pence;
  readonly depth: number;
  readonly exp: number;
  readonly principal: MandatePrincipal;
  readonly verificationMode: "offline-proof" | "http-pop";
  readonly popJti?: string;
}

export interface VerifyRailMandateInput {
  readonly proof: PresentedMandate;
  readonly crsRoute: string;
  /** What the Mandate must cover: the fare, or for a claim the most it could pay. */
  readonly farePence: Pence;
  /** What is being done to a ticket already issued. Without it, the Mandate must be for buying one. */
  readonly onTicket?: { readonly action: "delay_repay" | "ticket_change" | "ticket_refund"; readonly utn: string };
  readonly httpRequest?: Request;
  readonly rawBody?: Uint8Array;
  readonly replayStore?: ReplayStore;
  readonly expectedRpId?: string;
  readonly expectedOrigin?: string;
  readonly expectedRequestOrigin?: string;
  readonly now?: number;
}

const names = (params: ReadonlyMap<string, string>, key: string, value: string): boolean =>
  (params.get(key) ?? "").split(",").includes(value);

/** The narrowest scope that covers what is asked. */
function requiredScopeOf({ onTicket, crsRoute }: VerifyRailMandateInput, maxPence: Pence): string {
  if (onTicket === undefined) return buildRailTicketScope({ crsRoute, maxPence });
  const { action, utn } = onTicket;
  if (action === "ticket_change") return buildTicketChangeScope({ utn, crsRoute, maxPence });
  return (action === "ticket_refund" ? buildTicketRefundScope : buildDelayRepayScope)({ utn, maxPence });
}

const defaultReplayStore = createMemoryReplayStore();

function extractPresentedRpId(proof: unknown): string | undefined {
  if (typeof proof !== "object" || proof === null || Array.isArray(proof)) return undefined;
  const root = (proof as { readonly root?: unknown }).root;
  if (typeof root !== "object" || root === null || Array.isArray(root)) return undefined;
  const webauthn = (root as { readonly webauthn?: unknown }).webauthn;
  if (typeof webauthn !== "object" || webauthn === null || Array.isArray(webauthn)) return undefined;
  const rpId = (webauthn as { readonly rpId?: unknown }).rpId;
  return typeof rpId === "string" && rpId.trim().length > 0 ? rpId : undefined;
}

function lastFailedCheck(
  checks: ReadonlyArray<{ readonly name: string; readonly ok: boolean }>,
): string | undefined {
  for (let i = checks.length - 1; i >= 0; i--) {
    const entry = checks[i];
    if (entry && !entry.ok) return entry.name;
  }
  return undefined;
}

function failMandate(reason: string, check?: string) {
  return Effect.fail(
    new MandateVerificationError({
      reason,
      ...(check === undefined ? {} : { check }),
    }),
  );
}

/**
 * Cryptographic Mandate verifier transition (`srn:obj:tis/mandate#presented` -> `#verified`).
 *
 * Enforces real WebAuthn ES256 passkey assertions (`UP=1`, `UV=1`, `rpIdHash`, challenge, origin),
 * monotonic ES256 JWS attenuation chains, expiry, optional HTTP Proof-of-Possession + replay
 * protection, and `max_pence` / `crs_route` scope predicates before minting `#verified`.
 */
export const verifyMandate = verifier(
  {
    name: "verify-mandate",
    from: ["srn:obj:tis/mandate#presented"],
    to: "srn:obj:tis/mandate#verified",
    anchor: { srn: "srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY" },
  },
  (input: VerifyRailMandateInput) =>
    Effect.gen(function* () {
      if (!CRS_ROUTE_RE.test(input.crsRoute)) {
        return yield* failMandate("invalid_crs_route", "scope");
      }
      const farePence = yield* mintPence(input.farePence).pipe(
        Effect.catch(() => failMandate("invalid_fare_pence", "scope")),
      );
      const { onTicket } = input;
      if (onTicket !== undefined && !UTN_RE.test(onTicket.utn)) {
        return yield* failMandate("invalid_utn", "scope");
      }
      const requiredScope = requiredScopeOf(input, farePence);
      const covers = (params: ReadonlyMap<string, string>): boolean =>
        (onTicket === undefined || names(params, "ticket_utn", onTicket.utn)) &&
        ((onTicket !== undefined && onTicket.action !== "ticket_change") || names(params, "crs_route", input.crsRoute));

      const hasPopHeader =
        input.httpRequest !== undefined &&
        (input.httpRequest.headers.has(MANDATE_POP_HEADER) ||
          input.httpRequest.headers.has(MANDATE_PROOF_HEADER));

      if (hasPopHeader && input.httpRequest !== undefined) {
        const headerProofRaw = input.httpRequest.headers.get(MANDATE_PROOF_HEADER);
        const presentedProof =
          input.proof !== undefined
            ? input.proof
            : headerProofRaw !== null
              ? decodeProofHeader(headerProofRaw, DEFAULT_MAX_PROOF_HEADER_BYTES)
              : undefined;
        const effectiveRpId = input.expectedRpId ?? extractPresentedRpId(presentedProof);

        const result = yield* Effect.tryPromise({
          try: () =>
            verifyHttpRequest(input.httpRequest!, {
              registry: RAIL_MANDATE_REGISTRY,
              replayStore: input.replayStore ?? defaultReplayStore,
              scopeMapper: () => requiredScope,
              ...(input.rawBody === undefined ? {} : { body: input.rawBody }),
              ...(input.proof === undefined ? {} : { proof: input.proof }),
              ...(effectiveRpId === undefined ? {} : { expectedRpId: effectiveRpId }),
              ...(input.expectedOrigin === undefined ? {} : { expectedWebAuthnOrigin: input.expectedOrigin }),
              ...(input.expectedRequestOrigin === undefined
                ? {}
                : { expectedRequestOrigin: input.expectedRequestOrigin }),
              ...(input.now === undefined ? {} : { now: input.now }),
            }),
          catch: () => new MandateVerificationError({ reason: "verification_error", check: "http_pop" }),
        });

        if (!result.ok) {
          return yield* failMandate(result.code, lastFailedCheck(result.checks));
        }

        if (effectiveRpId === undefined) {
          return yield* failMandate("rp_id_mismatch", "root.webauthn");
        }

        const coveredScope =
          result.coveredBy === null
            ? null
            : decodeRegisteredScope(result.coveredBy, RAIL_MANDATE_REGISTRY);
        if (coveredScope === null) {
          return yield* failMandate("not_covered", "scope");
        }

        const capRaw = Number(coveredScope.params.get("max_pence"));
        const maxPence = yield* mintPence(capRaw).pipe(
          Effect.catch(() => failMandate("not_covered", "scope")),
        );
        if (farePence > maxPence || !covers(coveredScope.params)) {
          return yield* failMandate("not_covered", "scope");
        }

        return {
          mandateId: result.root.request_id,
          rootDigest: result.rootDigest,
          chainDigest: result.chainDigest,
          coveredBy: result.coveredBy!,
          crsRoute: input.crsRoute,
          maxPence,
          farePence,
          depth: result.depth,
          exp: Math.min(result.root.exp, result.leaf.exp),
          principal: result.leaf.principal ?? result.root.principal,
          verificationMode: "http-pop",
          popJti: result.pop.jti,
        } satisfies VerifiedMandate;
      }

      if (input.proof === undefined || input.proof === null) {
        return yield* failMandate("missing_proof", "format");
      }

      const presentedRpId = input.expectedRpId ?? extractPresentedRpId(input.proof);
      if (presentedRpId === undefined) {
        return yield* failMandate("rp_id_mismatch", "root.webauthn");
      }

      const result = yield* Effect.tryPromise({
        try: () =>
          verifyOfflineProof(input.proof, {
            registry: RAIL_MANDATE_REGISTRY,
            requiredScope,
            expectedRpId: presentedRpId,
            ...(input.expectedOrigin === undefined ? {} : { expectedOrigin: input.expectedOrigin }),
            ...(input.now === undefined ? {} : { now: input.now }),
          }),
        catch: () => new MandateVerificationError({ reason: "verification_error", check: "offline_proof" }),
      });

      if (!result.ok) {
        return yield* failMandate(result.code, lastFailedCheck(result.checks));
      }

      const coveredScope =
        result.coveredBy === null
          ? null
          : decodeRegisteredScope(result.coveredBy, RAIL_MANDATE_REGISTRY);
      if (coveredScope === null) {
        return yield* failMandate("not_covered", "scope");
      }

      const capRaw = Number(coveredScope.params.get("max_pence"));
      const maxPence = yield* mintPence(capRaw).pipe(
        Effect.catch(() => failMandate("not_covered", "scope")),
      );
      if (farePence > maxPence || !covers(coveredScope.params)) {
        return yield* failMandate("not_covered", "scope");
      }

      return {
        mandateId: result.root.request_id,
        rootDigest: result.rootDigest,
        chainDigest: result.chainDigest,
        coveredBy: result.coveredBy!,
        crsRoute: input.crsRoute,
        maxPence,
        farePence,
        depth: result.depth,
        exp: Math.min(result.root.exp, result.leaf.exp),
        principal: result.leaf.principal ?? result.root.principal,
        verificationMode: "offline-proof",
      } satisfies VerifiedMandate;
    }),
);

const SignedParts = Schema.Struct({
  root: Schema.Struct({ webauthn: Schema.Struct({ signature: Schema.String.check(Schema.isMinLength(1)) }) }),
  links: Schema.Array(Schema.String),
});
const readSignatures = Schema.decodeUnknownOption(SignedParts);

/** The signatures of the proof that `verifyMandate` took, from the body or else from the header it reads. */
export const presentedSignatures = Hera.fn("Gateway.presentedSignatures")(function* (proof: PresentedMandate, request: Request | undefined) {
  const header = request?.headers.get(MANDATE_PROOF_HEADER) ?? null;
  const presented = proof ?? (header === null ? undefined : decodeProofHeader(header, DEFAULT_MAX_PROOF_HEADER_BYTES));
  const parts = readSignatures(presented);
  return Option.isSome(parts) ? parts.value : yield* failMandate("missing_proof", "format");
});

/** The parts of a proof that say whose it is and what for. `verifyMandate` checks that they were signed. */
const CeremonyProof = Schema.Struct({
  root: Schema.Struct({
    request: Schema.Struct({ request_id: Schema.String, scopes: Schema.Array(Schema.String) }),
    public_key_jwk: Schema.Struct({ x: Schema.String, y: Schema.String }),
  }),
  links: Schema.Array(Schema.Unknown),
});
const readCeremonyProof = Schema.decodeUnknownOption(CeremonyProof);

/**
 * Refuses a proof that was not made for this one purchase by the passenger's own passkey. `verifyMandate` takes any key
 * and any wider scope, so this has to pass as well as that, and neither is enough alone.
 */
export const checkCeremonyProof = Hera.fn("Gateway.checkCeremonyProof")(function* (
  proof: PresentedMandate,
  { intentId, scope, signers }: {
    readonly intentId: string;
    readonly scope: string;
    readonly signers: readonly Pick<PasskeySigner, "publicKey">[];
  },
) {
  const read = readCeremonyProof(proof);
  if (Option.isNone(read)) return yield* failMandate("missing_proof", "format");
  const { root, links } = read.value;
  const { x, y } = root.public_key_jwk;
  if (links.length > 0) return yield* failMandate("delegated_proof", "links");
  if (!signers.some(({ publicKey }) => publicKey.x === x && publicKey.y === y)) {
    return yield* failMandate("unknown_passkey", "root.public_key_jwk");
  }
  if (root.request.request_id !== intentId) return yield* failMandate("other_purchase", "root.request");
  if (root.request.scopes.length !== 1 || root.request.scopes[0] !== scope) return yield* failMandate("not_covered", "scope");
});

/** The key this gateway signs with, or why it cannot. */
export const gatewaySigningKey = (key: string | undefined): Effect.Effect<string, HeraError> =>
  typeof key === "string" && key.trim().length >= MIN_SIGNING_KEY_BYTES
    ? Effect.succeed(key)
    : Effect.fail(
        new HeraError({
          code: "secret_unconfigured",
          httpStatus: 503,
          publicMessage: "Gateway signing key is not configured",
        }),
      );

/**
 * Computes a WebCrypto HMAC-SHA256 gateway attestation over a verified Mandate using
 * `SESSION_SIGNING_KEY` so `apps/tis` can bind the forwarded `srn:obj:tis/mandate#verified`.
 */
export function signGatewayAttestation(
  configuredKey: string | undefined,
  verified: VerifiedMandate,
): Effect.Effect<string, HeraError> {
  return Effect.gen(function* () {
    const sessionSigningKey = yield* gatewaySigningKey(configuredKey);
    const encoder = new TextEncoder();
    const payload = `${verified.chainDigest}:${verified.crsRoute}:${verified.farePence}:${verified.maxPence}:${verified.exp}`;
    return yield* Effect.tryPromise({
      try: async () => {
        const key = await crypto.subtle.importKey(
          "raw",
          encoder.encode(sessionSigningKey),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        );
        const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
        return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
      },
      catch: () =>
        new HeraError({
          code: "internal_unavailable",
          httpStatus: 503,
          publicMessage: "Gateway attestation failed",
        }),
    });
  });
}
