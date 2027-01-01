/**
 * How a server app proves who it is, with no shared secret (`private_key_jwt`, RFC 7523).
 *
 * Invariants:
 *  - An app that holds a key signs for this server alone, for 5 minutes at most, and each assertion works once.
 *  - A platform's token has to carry the issuer, subject and audience the app registered. A platform hands the same token
 *    out many times, so it works until it expires.
 *  - A platform's keys are fetched only from the address the app registered. No redirect is followed.
 */
import { Hera, HeraOidc } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import { HeraHttp } from "@sibylline-labs/hera/http";
import { Clock, Effect, Option, Schema } from "effect";
import type { AppAuth, ClientId } from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { log } from "./log.ts";
import { assertionsOf } from "./namer.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ASSERTION_LIFE_MS = 5 * MINUTE;
const TOLERANCE_MS = 30 * SECOND;
/** As long as an assertion could still pass the checks here: its life, and the tolerance at each end. */
export const REPLAY_WINDOW_MS = ASSERTION_LIFE_MS + 2 * TOLERANCE_MS;

/** The key sets of apps' platforms, declared as `clients.keySets` in `pragma.ts`. */
export const platformKeySets = HeraOidc.makeKeySets({
  lookup: (jwksUri: string) =>
    HeraHttp.request({
      url: jwksUri,
      headers: { accept: "application/json" },
      schema: HeraOidc.KeySet,
      redirect: "refuse",
      timeoutMs: 5 * SECOND,
      maxBytes: 131_072,
    }).pipe(
      Effect.map(({ data }) => data),
      Effect.tapError(({ name }) => log.warn("clients.key_set_failed", { error_name: name })),
      Effect.mapError(() => "refused" as const),
    ),
  ttlMs: 10 * MINUTE,
  againAfterMs: 30 * SECOND,
  maxEntries: 200,
});
export type PlatformKeySets = typeof platformKeySets;

const none = Schema.Struct({});

export interface Proof {
  readonly clientId: ClientId;
  readonly auth: typeof AppAuth.Type;
  readonly assertion: string;
  /** This server's own name, which the assertion must be made out to. */
  readonly issuer: string;
}

/** The hash of the assertion's one-time id and when it stops passing, null for a platform's token, or `refused`. Nothing is spent here. */
export const checkProof = Hera.fn("clients.checkProof")(function* (
  keySets: PlatformKeySets,
  { clientId, auth, assertion, issuer }: Proof,
) {
  if (auth.kind === "oidc") {
    return yield* keySets
      .check(auth.jwksUri, assertion, {
        claims: none,
        algorithms: ["RS256", "ES256"],
        issuer: auth.issuer,
        subject: auth.subject,
        audience: auth.audience ?? issuer,
        required: ["exp"],
        toleranceMs: TOLERANCE_MS,
      })
      .pipe(Effect.as(null), Effect.catch(() => Effect.succeed("refused" as const)));
  }
  const checked = yield* Effect.option(
    HeraOidc.checkJwt(assertion, { keys: auth.keys.map((key) => ({ ...key })) }, {
      claims: none,
      algorithms: ["ES256"],
      issuer: clientId,
      subject: clientId,
      audience: issuer,
      required: ["exp", "jti"],
      toleranceMs: TOLERANCE_MS,
    }),
  );
  if (Option.isNone(checked)) return "refused" as const;
  const { aud, exp = 0, jti = "" } = checked.value.registered;
  const latest = (yield* Clock.currentTimeMillis) + ASSERTION_LIFE_MS + TOLERANCE_MS;
  // One made out to several servers could be sent on by any of them.
  if ((Array.isArray(aud) && aud.length !== 1) || exp * SECOND > latest || jti === "") return "refused" as const;
  return { jti: yield* Effect.promise(() => sha256Hex(jti)), expiresAt: Math.ceil(exp * SECOND) + TOLERANCE_MS };
});

/** Whether this is the assertion's first use. */
export const spendAssertion = (env: ClientsEnv, clientId: ClientId, used: { readonly jti: string; readonly expiresAt: number }) =>
  Effect.map(assertionsOf(env, clientId).spendAssertion(used), ({ first }) => first);
