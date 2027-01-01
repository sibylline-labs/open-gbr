/**
 * The authorization server: a passenger lets a browser app act for them, and either kind of app gets its tokens.
 *
 * Invariants:
 *  - Every app is one that was registered. Its status is read from its own object each time, and only an active app is
 *    asked for, granted to or issued to.
 *  - An authorization request is read twice, to show it and to act on it. What is granted is what was read here.
 *  - Until the app and its redirect address are established, a refusal has no address to go back to.
 *  - PKCE is needed, with `S256` only. A browser app has no secret, so its registered origin is checked as well.
 *  - Everything that can refuse a request runs before its code, refresh token or assertion is spent.
 */
import { Hera } from "@sibylline-labs/hera";
import { Effect, Option, Schema } from "effect";
import { loopbackAllowed } from "./developers.ts";
import {
  type AppDetails,
  type ByPassenger,
  ClientId,
  ClientsCodes,
  type ConnectedApp,
  type ConsentDecision,
  type ConsentRefusal,
  type ConsentRequest,
  type ConsentView,
  type GrantRevocation,
  isLoopback,
  Scope,
  SCOPES_OF,
  type TokenError,
  type TokenForm,
  type TokenReply,
  type TokenRequest,
} from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { base64UrlSha256 } from "./keys.ts";
import { log } from "./log.ts";
import { grantsOf, registeredClient } from "./namer.ts";
import type { Outcome } from "./oauth-grants-do.ts";
import { checkProof, type PlatformKeySets, spendAssertion } from "./proof.ts";
import { type CredentialKind, mintCredential, oauthSite, readCredential, signAccess, signerOf } from "./tokens.ts";

type SpaDetails = Extract<AppDetails, { mode: "spa" }>;

const STATE_MAX = 1024;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** RFC 7636. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
/** What an app gets when it names no scope. */
const DEFAULT_SCOPES: readonly Scope[] = SCOPES_OF.bff;

/** The scopes named, in a fixed order, or null when one is not on offer. */
function scopesFrom(raw: string | null | undefined, offered: readonly Scope[]): readonly Scope[] | null {
  const named = new Set((raw ?? "").split(" ").filter((word) => word !== ""));
  if (named.size === 0) return DEFAULT_SCOPES.filter((scope) => offered.includes(scope));
  const known = offered.filter((scope) => named.has(scope));
  return known.length === named.size ? known : null;
}

// ── consent ───────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Asked {
  readonly clientId: ClientId;
  readonly name: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly scopes: readonly Scope[];
  /** Where the browser goes with the answer. */
  readonly answer: (params: Readonly<Record<string, string>>) => string;
}
type Reading =
  | { readonly kind: "asked"; readonly asked: Asked }
  | { readonly kind: "refused"; readonly reason: ConsentRefusal; readonly back: string | null };

const refusedAs = (reason: ConsentRefusal, back: string | null = null): Reading => ({ kind: "refused", reason, back });

const textFrom = Schema.decodeUnknownOption(Schema.StringFromBase64Url);

/** The query, or null when it is not text or says something twice. */
function unpack(request: string): URLSearchParams | null {
  const text = textFrom(request);
  if (Option.isNone(text)) return null;
  const query = new URLSearchParams(text.value);
  return new Set(query.keys()).size === query.size ? query : null;
}

const readRequest = Hera.fn("clients.readRequest")(function* (env: ClientsEnv, request: string) {
  const query = unpack(request);
  const state = query?.get("state") ?? null;
  if (query === null || query.size === 0 || (state !== null && state.length > STATE_MAX)) return refusedAs("malformed");
  const clientId = query.get("client_id");
  const app = ClientId.is(clientId) ? yield* registeredClient(env, clientId).credentials({}) : null;
  if (app === null || app.details.mode !== "spa" || !ClientId.is(clientId)) return refusedAs("unknown_app");
  const { name, redirectUris } = app.details;
  const redirectUri = query.get("redirect_uri") ?? "";
  if (!redirectUris.includes(redirectUri) || (isLoopback(redirectUri) && !loopbackAllowed(env))) {
    return refusedAs("unknown_redirect");
  }
  // An app that is suspended or unconfirmed gets nothing back, an error included.
  if (app.status !== "active") return refusedAs("app_not_active");

  const { issuer, api } = yield* oauthSite(env);
  /** The address byte for byte as it was registered. `iss` tells this server's answer from another's (RFC 9207). */
  const answer = (params: Readonly<Record<string, string>>) => {
    const added = new URLSearchParams({ ...params, ...(state === null ? {} : { state }), iss: issuer });
    return `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${added}`;
  };
  const no = (error: string) => refusedAs("not_supported", answer({ error }));
  if (query.get("response_type") !== "code") return no("unsupported_response_type");
  if ((query.get("response_mode") ?? "query") !== "query") return no("invalid_request");
  const challenge = query.get("code_challenge") ?? "";
  if (query.get("code_challenge_method") !== "S256" || !CHALLENGE.test(challenge)) return no("invalid_request");
  const scopes = scopesFrom(query.get("scope"), SCOPES_OF.spa);
  if (scopes === null) return no("invalid_scope");
  if ((query.get("resource") ?? api) !== api) return no("invalid_target");
  return { kind: "asked", asked: { clientId, name, redirectUri, challenge, scopes, answer } } satisfies Reading;
});

export const consentView = Hera.fn("clients.consentView")(function* (
  env: ClientsEnv,
  { request }: typeof ConsentRequest.Type,
) {
  const reading = yield* readRequest(env, request);
  if (reading.kind === "refused") return reading satisfies ConsentView;
  const { name, redirectUri, scopes } = reading.asked;
  return { kind: "ask", name, returnsTo: new URL(redirectUri).origin, scopes } satisfies ConsentView;
});

/** The app writes down whose grant it is before the grant can exist, so that deleting the app finds them all. */
export const decideConsent = Hera.fn("clients.decideConsent")(function* (
  env: ClientsEnv,
  { passenger, request, allow }: typeof ConsentDecision.Type,
) {
  const reading = yield* readRequest(env, request);
  if (reading.kind === "refused") return yield* ClientsCodes.make("consent_refused");
  const { clientId, redirectUri, challenge, scopes, answer } = reading.asked;
  if (!allow) return { to: answer({ error: "access_denied" }) };
  yield* registeredClient(env, clientId).addHolder({ passenger });
  const code = yield* mintCredential("code", passenger);
  yield* grantsOf(env, passenger).storeCode({ code: code.hash, clientId, redirectUri, challenge, scopes });
  return { to: answer({ code: code.value }) };
});

// ── what a passenger has let in ───────────────────────────────────────────────────────────────────────────────────────

/** An app that was deleted is left out: its grants are already being forgotten. A suspended one still holds its grant. */
export const connectedApps = Hera.fn("clients.connectedApps")(function* (
  env: ClientsEnv,
  { passenger }: typeof ByPassenger.Type,
) {
  const { grants } = yield* grantsOf(env, passenger).listGrants({});
  const held = new Map<ClientId, (typeof grants)[number][]>();
  for (const grant of grants) held.set(grant.clientId, [...(held.get(grant.clientId) ?? []), grant]);
  const apps = yield* Effect.forEach(
    [...held],
    ([clientId, mine]) =>
      Effect.map(registeredClient(env, clientId).credentials({}), (app): ConnectedApp | null => {
        if (app === null || app.details.mode !== "spa") return null;
        const asked = new Set(mine.flatMap((grant) => grant.scopes));
        return {
          clientId,
          name: app.details.name,
          origins: app.details.origins,
          scopes: Scope.literals.filter((scope) => asked.has(scope)),
          grantedAt: new Date(mine[0]!.createdAt).toISOString(),
        };
      }),
    { concurrency: 5 },
  );
  return { apps: apps.filter((app) => app !== null) };
});

export const revokeApp = Hera.fn("clients.revokeApp")(function* (
  env: ClientsEnv,
  { passenger, clientId }: typeof GrantRevocation.Type,
) {
  yield* grantsOf(env, passenger).forget({ clientId });
  return { revoked: true as const };
});

// ── tokens ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const no = (error: TokenError, description: string): TokenReply => ({ issued: false, error, description });
const NO_APP = no("invalid_client", "No app is registered with this client_id, or it did not prove who it is");
const NO_GRANT = no("invalid_grant", "This code or refresh token does not work. Ask the visitor to sign in again");

/** Checks who asks for a passenger's token, then spends what they present for an access token and the next refresh token. */
const issueForPassenger = Hera.fn("clients.issueForPassenger")(function* (
  env: ClientsEnv,
  { form, origin }: typeof TokenRequest.Type,
  presented: { readonly kind: CredentialKind; readonly raw: string },
  spend: (
    grants: ReturnType<typeof grantsOf>,
    by: { readonly hash: string; readonly clientId: ClientId; readonly next: string },
  ) => Effect.Effect<Outcome, unknown>,
) {
  if (!ClientId.is(form.client_id)) return NO_APP;
  const clientId = form.client_id;
  const app = yield* registeredClient(env, clientId).credentials({});
  if (app === null) return NO_APP;
  if (app.details.mode !== "spa") return no("unauthorized_client", "A server app uses grant_type=client_credentials");
  if (app.status !== "active") return NO_GRANT;
  if (!fromOwnPage(env, app.details, origin)) {
    return no("invalid_request", "Send this from a page on one of the app's registered origins");
  }
  const site = yield* oauthSite(env);
  if ((form.resource ?? site.api) !== site.api) return no("invalid_target", `Tokens are only for ${site.api}`);
  const held = yield* readCredential(presented.kind, presented.raw);
  if (held === null) return NO_GRANT;
  const narrowed = form.scope === undefined ? undefined : scopesFrom(form.scope, SCOPES_OF.spa);
  if (narrowed === null) return no("invalid_scope", "A scope was named that this server does not have");

  const signer = yield* signerOf(env);
  const next = yield* mintCredential("refresh", held.passenger);
  const result = yield* spend(grantsOf(env, held.passenger), { hash: held.hash, clientId, next: next.hash });
  if (result.outcome === "reused") yield* log.warn("clients.grant_reused", { client_id: clientId });
  if (result.outcome !== "granted") return NO_GRANT;
  // RFC 6749 section 6: fewer scopes for this access token, while the grant keeps what the passenger agreed to.
  const scopes = narrowed === undefined ? result.scopes : result.scopes.filter((scope) => narrowed.includes(scope));
  const access_token = yield* signAccess(signer, site, { clientId, passenger: held.passenger, scopes });
  return { issued: true, access_token, scope: scopes.join(" "), refresh_token: next.value } satisfies TokenReply;
});

const fromOwnPage = (env: ClientsEnv, { origins }: SpaDetails, origin: string | null): boolean =>
  origin !== null && origins.includes(origin) && (!isLoopback(origin) || loopbackAllowed(env));

const exchangeCode = Hera.fn("clients.exchangeCode")(function* (env: ClientsEnv, request: typeof TokenRequest.Type) {
  const { code, code_verifier: verifier, redirect_uri: redirectUri = null } = request.form;
  if (code === undefined || verifier === undefined) return no("invalid_request", "code and code_verifier are needed");
  if (!VERIFIER.test(verifier)) return NO_GRANT;
  const challenge = yield* Effect.promise(() => base64UrlSha256(verifier));
  // The passenger agreed to the scopes already, so naming some here would mean nothing.
  const { scope: _, ...form } = request.form;
  return yield* issueForPassenger(env, { ...request, form }, { kind: "code", raw: code }, (grants, { hash, clientId, next }) =>
    grants.redeem({ code: hash, clientId, redirectUri, challenge, next }),
  );
});

const refresh = Hera.fn("clients.refresh")(function* (env: ClientsEnv, request: typeof TokenRequest.Type) {
  const { refresh_token: raw } = request.form;
  if (raw === undefined) return no("invalid_request", "refresh_token is needed");
  return yield* issueForPassenger(env, request, { kind: "refresh", raw }, (grants, { hash, clientId, next }) =>
    grants.rotate({ presented: hash, clientId, next }),
  );
});

const claimsFrom = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ sub: ClientId })));

/** Whom an assertion says it is from. Nothing trusts it: it picks the keys the assertion is then checked with. */
const claimedClient = ({ client_id: named, client_assertion: assertion = "" }: TokenForm): ClientId | null => {
  if (named !== undefined) return ClientId.is(named) ? named : null;
  const claims = Option.flatMap(textFrom(assertion.split(".")[1]), claimsFrom);
  return Option.isSome(claims) ? claims.value.sub : null;
};

const issueForServer = Hera.fn("clients.issueForServer")(function* (
  env: ClientsEnv,
  keySets: PlatformKeySets,
  { form }: typeof TokenRequest.Type,
) {
  const { client_assertion: assertion, client_assertion_type: type } = form;
  const clientId = claimedClient(form);
  if (assertion === undefined || type !== ASSERTION_TYPE) {
    return no("invalid_client", `Send client_assertion, and client_assertion_type=${ASSERTION_TYPE}`);
  }
  if (clientId === null) return NO_APP;
  const app = yield* registeredClient(env, clientId).credentials({});
  if (app === null) return NO_APP;
  const { details, status } = app;
  if (details.mode !== "bff") return no("unauthorized_client", "A browser app uses grant_type=authorization_code");
  const site = yield* oauthSite(env);
  const proof = yield* checkProof(keySets, { clientId, auth: details.auth, assertion, issuer: site.issuer });
  if (proof === "refused") return NO_APP;
  if (status === "suspended") return no("unauthorized_client", "This app is suspended");
  if (status !== "active") return no("unauthorized_client", "This app's contact address is not confirmed yet");
  const scopes = scopesFrom(form.scope, SCOPES_OF.bff);
  if (scopes === null) return no("invalid_scope", `A server app can have ${SCOPES_OF.bff.join(" and ")}`);
  if ((form.resource ?? site.api) !== site.api) return no("invalid_target", `Tokens are only for ${site.api}`);

  const signer = yield* signerOf(env);
  if (proof !== null && !(yield* spendAssertion(env, clientId, proof.jti))) {
    yield* log.warn("clients.assertion_reused", { client_id: clientId });
    return NO_APP;
  }
  const access_token = yield* signAccess(signer, site, { clientId, passenger: null, scopes });
  return { issued: true, access_token, scope: scopes.join(" ") } satisfies TokenReply;
});

export const exchangeToken = Hera.fn("clients.exchangeToken")(function* (
  env: ClientsEnv,
  keySets: PlatformKeySets,
  request: typeof TokenRequest.Type,
) {
  switch (request.form.grant_type) {
    case "client_credentials":
      return yield* issueForServer(env, keySets, request);
    case "authorization_code":
      return yield* exchangeCode(env, request);
    case "refresh_token":
      return yield* refresh(env, request);
    case undefined:
      return no("invalid_request", "grant_type is needed");
    default:
      return no("unsupported_grant_type", "Use client_credentials, authorization_code or refresh_token");
  }
});

export const signingKeys = (env: ClientsEnv) =>
  Effect.map(signerOf(env), ({ jwks }) => ({ keys: jwks.keys.map((key) => ({ ...key })) }));
