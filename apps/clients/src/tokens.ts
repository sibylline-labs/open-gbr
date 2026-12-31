/**
 * What this server hands out: signed access tokens, and codes and refresh tokens, of which only a hash is stored.
 *
 * Invariant: the user id in a code or refresh token is a claim. It picks the object, and that object checks the hash.
 */
import { Hera } from "@sibylline-labs/hera";
import { HeraConfig, HeraJws, sha256Hex } from "@sibylline-labs/hera/core";
import { Clock, Effect } from "effect";
import { UserId } from "../../accounts/src/contract.ts";
import { setting } from "../../accounts/src/env.ts";
import { randomSecret } from "../../accounts/src/secrets.ts";
import { ACCESS_SECONDS, ACCESS_TYP, type ClientId, type Scope } from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { misconfigured } from "./log.ts";

/** Imports the keys. Done before anything is spent, so that a key that is missing or malformed costs nobody their code. */
export const signerOf = (env: ClientsEnv) =>
  HeraJws.signer(HeraConfig.keyring(env, "OAUTH_JWT_SIGNING_KEY")).pipe(
    Effect.catch(() => misconfigured("OAUTH_JWT_SIGNING_KEY")),
  );

/** Who this server is, and the one API its tokens are good for. */
export const oauthSite = Hera.fn("clients.oauthSite")(function* (env: ClientsEnv) {
  const [issuer, api] = [setting(env.OAUTH_ISSUER), setting(env.API_ORIGIN)];
  if (issuer === null) return yield* misconfigured("OAUTH_ISSUER");
  if (api === null) return yield* misconfigured("API_ORIGIN");
  return { issuer, api };
});
export type OAuthSite = Effect.Success<ReturnType<typeof oauthSite>>;

export interface Grantee {
  readonly clientId: ClientId;
  /** Null for a server app, which acts for nobody. */
  readonly passenger: UserId | null;
  readonly scopes: readonly Scope[];
}

export const signAccess = Hera.fn("clients.signAccess")(function* (
  signer: Effect.Success<ReturnType<typeof signerOf>>,
  { issuer, api }: OAuthSite,
  { clientId, passenger, scopes }: Grantee,
) {
  const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const payload = JSON.stringify({
    iss: issuer,
    aud: api,
    client_id: clientId,
    ...(passenger === null ? {} : { sub: passenger }),
    scope: scopes.join(" "),
    iat,
    exp: iat + ACCESS_SECONDS,
    jti: crypto.randomUUID(),
  });
  return yield* signer.sign({ payload, typ: ACCESS_TYP }).pipe(
    Effect.catch(() => misconfigured("OAUTH_JWT_SIGNING_KEY")),
  );
});

const PREFIX = { code: "gbrc", refresh: "gbrr" } as const;
export type CredentialKind = keyof typeof PREFIX;
const CREDENTIAL = /^(gbrc|gbrr)_([0-9A-Z]{26})_[A-Za-z0-9_-]{43}$/;

export const mintCredential = Hera.fn("clients.mintCredential")(function* (kind: CredentialKind, passenger: UserId) {
  const value = `${PREFIX[kind]}_${passenger}_${randomSecret()}`;
  return { value, hash: yield* Effect.promise(() => sha256Hex(value)) };
});

/** Whose credential this claims to be, and its hash, or null when it is not one of `kind`. */
export const readCredential = Hera.fn("clients.readCredential")(function* (kind: CredentialKind, raw: string) {
  const [, prefix, passenger] = CREDENTIAL.exec(raw) ?? [];
  if (prefix !== PREFIX[kind] || !UserId.is(passenger)) return null;
  return { passenger, hash: yield* Effect.promise(() => sha256Hex(raw)) };
});
