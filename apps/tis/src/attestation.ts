/**
 * The gateway's word that it verified the Mandate behind one refund or change, or the operator behind one decision.
 *
 * The token covers the door, the tenant and every field of the request, so it opens nothing else.
 * It has no expiry: the request carries its own reconcile key, and the ledger pays a key once.
 */
import { Effect } from "effect";
import { Hera, HeraError, HeraMac, type OrgId } from "@sibylline-labs/hera";
import type { Attested, ChangeTicketRequest, RefundTicketRequest, ResolveOrderRequest } from "./contract.ts";
import { TisMandateError } from "./ports.ts";

interface AttestedDoors {
  readonly change: ChangeTicketRequest;
  readonly refund: RefundTicketRequest;
  readonly recovery: ResolveOrderRequest;
}

const MIN_KEY_CHARS = 16;

/** The same floor the gateway holds its own signing key to. Spaces do not count towards it. */
export const isAttestationKeyConfigured = (key: string | undefined): key is string =>
  typeof key === "string" && key.trim().length >= MIN_KEY_CHARS;

const attestationKey = (key: string | undefined): Effect.Effect<string, HeraError> =>
  isAttestationKeyConfigured(key)
    ? Effect.succeed(key)
    : Effect.fail(
        new HeraError({
          code: "secret_unconfigured",
          httpStatus: 503,
          publicMessage: "TIS attestation key is not configured",
        }),
      );

/** The two sides may build the same request with its fields in a different order. */
const sortKeys = (_key: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

const messageOf = (door: keyof AttestedDoors, orgId: OrgId, request: object) =>
  JSON.stringify(["open-gbr-tis", door, orgId, request], sortKeys);

/** Signs a request for `door`, for a gateway that has verified the passenger's Mandate or the operator's token. */
export const attestTicketRequest = <Door extends keyof AttestedDoors>(
  key: string,
  door: Door,
  orgId: OrgId,
  request: AttestedDoors[Door],
): Effect.Effect<Attested<AttestedDoors[Door]>, HeraError> =>
  attestationKey(key).pipe(
    Effect.flatMap((usable) => HeraMac.sign(usable, messageOf(door, orgId, request))),
    Effect.map((attestation) => ({ ...request, attestation })),
  );

/** Refuses a request the gateway did not sign for this door and tenant, or one changed since. */
export const requireAttestation = Hera.fn("Tis.requireAttestation")(function* (
  key: string,
  door: keyof AttestedDoors,
  orgId: OrgId,
  // It arrives over RPC, so it may be nothing at all.
  attested: Partial<Attested<object>> | null | undefined,
) {
  const usable = yield* attestationKey(key);
  const { attestation, ...request } = attested ?? {};
  const signed =
    typeof attestation === "string" && (yield* HeraMac.verify(usable, messageOf(door, orgId, request), attestation));
  if (!signed) return yield* new TisMandateError({ reason: "gateway attestation missing or wrong" });
});
