/**
 * Checks a signed JWT against a key set. This Worker checks what apps send it, and the gateway checks access tokens.
 *
 * Invariants:
 *  - A caller names the algorithms, issuer, audience and claims it needs. None has a default.
 *  - A key set is held for one isolate. A key it has not seen is looked up again, no sooner than `againAfterMs`, so a new
 *    key works soon after it is published and a made-up `kid` costs nothing.
 *  - A refusal says only whether the key was unknown. A token's own words go nowhere.
 */
import { HeraCache } from "@sibylline-labs/hera/core";
import { Clock, Effect, Layer, Result, type Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";

export const KeySet = Jwks.KeySet;
export type KeySet = Jwks.KeySet;

export interface JwtRules<S extends Schema.Constraint> {
  readonly claims: S;
  readonly algorithms: readonly ("ES256" | "RS256")[];
  readonly issuer: string;
  readonly audience: string;
  readonly required: readonly ("exp" | "iat" | "jti")[];
  readonly subject?: string;
  readonly typ?: string;
  /** How far the signer's clock may be from this one. */
  readonly toleranceMs: number;
}
export type JwtRefusal = "unknown_key" | "refused";

const signatures = Layer.provide(Signature.layerWebCrypto, SecureRandom.layerWebCrypto);

// lift-candidate: oidc-verify — check a JWT against a cached key set, and look again for a key it has not seen
export const checkJwt = <S extends Schema.Constraint>(token: string, keys: KeySet, rules: JwtRules<S>) =>
  Jwt.verifyWithKeySet(rules.claims, token, {
    algorithms: rules.algorithms,
    issuer: rules.issuer,
    audience: rules.audience,
    subject: rules.subject,
    typ: rules.typ,
    clockTolerance: rules.toleranceMs,
    requiredClaims: rules.required,
  }).pipe(
    Effect.catchReason("JoseError", "KeyNotFound", () => Effect.fail("unknown_key" as const)),
    Effect.mapError((error): JwtRefusal => (error === "unknown_key" ? error : "refused")),
    Effect.provide(Layer.merge(Jwks.layerLocal(keys), signatures)),
  );

export interface KeySetOptions<E> {
  readonly lookup: (name: string) => Effect.Effect<KeySet, E>;
  readonly ttlMs: number;
  readonly againAfterMs: number;
  readonly maxEntries: number;
}

export function makeKeySets<E>({ lookup, ttlMs, againAfterMs, maxEntries }: KeySetOptions<E>) {
  const held = HeraCache.make<string, { readonly keys: KeySet; readonly readAt: number }, E>({
    ttlMs,
    negativeTtlMs: 0,
    maxEntries,
    lookup: (name) => Effect.map(Effect.all([lookup(name), Clock.currentTimeMillis]), ([keys, readAt]) => ({ keys, readAt })),
  });
  return {
    check: <S extends Schema.Constraint>(name: string, token: string, rules: JwtRules<S>) =>
      Effect.gen(function* () {
        const { keys, readAt } = yield* held.get(name);
        const first = yield* Effect.result(checkJwt(token, keys, rules));
        if (Result.isSuccess(first)) return first.success;
        const age = (yield* Clock.currentTimeMillis) - readAt;
        if (first.failure !== "unknown_key" || age < againAfterMs) return yield* Effect.fail(first.failure);
        yield* held.invalidate(name);
        return yield* checkJwt(token, (yield* held.get(name)).keys, rules);
      }),
  };
}
