/**
 * The gateway's word that it verified the Mandate behind one refund or change.
 *
 * The token covers the door, the tenant and every field of the request, so it opens nothing else.
 * It has no expiry: the request carries its own reconcile key, and the ledger pays a key once.
 */
import { Effect } from "effect";
import { Hera, HeraMac, type HeraError, type OrgId } from "@sibylline-labs/hera";
import type { Attested, ChangeTicketRequest, RefundTicketRequest } from "./contract.ts";
import { TisMandateError } from "./ports.ts";

interface AttestedDoors {
  readonly change: ChangeTicketRequest;
  readonly refund: RefundTicketRequest;
}

/** The two sides may build the same request with its fields in a different order. */
const sortKeys = (_key: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

const messageOf = (door: keyof AttestedDoors, orgId: OrgId, request: object) =>
  JSON.stringify(["open-gbr-tis", door, orgId, request], sortKeys);

/** Signs a request for `door`, for a gateway that has verified the passenger's Mandate. */
export const attestTicketRequest = <Door extends keyof AttestedDoors>(
  key: string,
  door: Door,
  orgId: OrgId,
  request: AttestedDoors[Door],
): Effect.Effect<Attested<AttestedDoors[Door]>, HeraError> =>
  Effect.map(HeraMac.sign(key, messageOf(door, orgId, request)), (attestation) => ({ ...request, attestation }));

/** Refuses a request the gateway did not sign for this door and tenant, or one changed since. */
export const requireAttestation = Hera.fn("Tis.requireAttestation")(function* (
  key: string,
  door: keyof AttestedDoors,
  orgId: OrgId,
  attested: Attested<object>,
) {
  const { attestation, ...request } = attested;
  const signed =
    typeof attestation === "string" && (yield* HeraMac.verify(key, messageOf(door, orgId, request), attestation));
  if (!signed) return yield* new TisMandateError({ reason: "gateway attestation missing or wrong" });
});
