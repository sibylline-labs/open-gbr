/**
 * The gateway's part in signing in to other people's apps. The clients Worker decides everything; this carries the
 * question and dresses the answer.
 *
 * Invariants:
 *  - `/oauth/token` reads no cookie. It answers in RFC 6749's JSON whatever goes wrong, and no answer may be stored.
 *  - Who agrees to an app is the user id the accounts Worker has just read from a live session, never one a page sent.
 *  - The discovery documents say what this deployment does, and hold nothing about an app or a passenger.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import { HeraHttp } from "@sibylline-labs/hera/http";
import { setting } from "../../accounts/src/env.ts";
import {
  ACCESS_SECONDS,
  ConsentAnswer,
  ConsentRequest,
  Scope,
  type TokenError,
  TokenForm,
} from "../../clients/src/contract.ts";
import { type AccountsEnv, count } from "./accounts.ts";
import { presentedSession } from "./session.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const SERVICE = "open-gbr-gateway";
const MAX_FORM_BYTES = 16_384;

export interface OAuthEnv {
  /** Whose access tokens are taken: the site's own origin. Blank refuses every token with a 503. */
  readonly OAUTH_ISSUER?: string;
  /** The public door's own address, which a token has to be made out to. */
  readonly API_ORIGIN?: string;
  readonly TOKEN_LIMIT?: HeraRateLimitBinding;
}
export interface OAuthSite {
  readonly issuer: string;
  readonly api: string;
}

export const OAuthCodes = HeraError.codes("open_gbr", {
  sign_in_unset: { status: 503, publicMessage: "Signing in to apps is not set up here" },
});

export const oauthSite = (env: OAuthEnv): Effect.Effect<OAuthSite, HeraError> => {
  const [issuer, api] = [setting(env.OAUTH_ISSUER), setting(env.API_ORIGIN)];
  return issuer === null || api === null
    ? Effect.fail(OAuthCodes.make("sign_in_unset"))
    : Effect.succeed({ issuer, api });
};

export const TOKEN_PATH = "/oauth/token";
const WELL_KNOWN = {
  server: "/.well-known/oauth-authorization-server",
  openid: "/.well-known/openid-configuration",
  resource: "/.well-known/oauth-protected-resource",
  keys: "/.well-known/jwks.json",
} as const;
const DISCOVERY: ReadonlySet<string> = new Set(Object.values(WELL_KNOWN));
export const isDiscoveryPath = (pathname: string): boolean => DISCOVERY.has(pathname);

/** What a 401 tells a client to read (RFC 9728). */
export const tokenChallenge = ({ API_ORIGIN }: OAuthEnv): string => {
  const api = setting(API_ORIGIN);
  return api === null ? "Bearer" : `Bearer resource_metadata="${api}${WELL_KNOWN.resource}"`;
};

/** RFC 8414. There is no registration endpoint: an app is registered by a person, at `/developers`. */
const serverMetadata = ({ issuer, api }: OAuthSite) => ({
  issuer,
  authorization_endpoint: `${issuer}/oauth/authorize`,
  token_endpoint: `${api}${TOKEN_PATH}`,
  jwks_uri: `${api}${WELL_KNOWN.keys}`,
  scopes_supported: Scope.literals,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  token_endpoint_auth_signing_alg_values_supported: ["ES256", "RS256"],
  authorization_response_iss_parameter_supported: true,
  service_documentation: `${issuer}/developers`,
});

/** The same, with the two members OpenID Connect discovery insists on. No scope here asks for an ID token. */
const openidMetadata = (site: OAuthSite) => ({
  ...serverMetadata(site),
  subject_types_supported: ["public"],
  id_token_signing_alg_values_supported: ["ES256"],
});

/** RFC 9728. */
const resourceMetadata = ({ issuer, api }: OAuthSite) => ({
  resource: api,
  authorization_servers: [issuer],
  jwks_uri: `${api}${WELL_KNOWN.keys}`,
  scopes_supported: Scope.literals,
  bearer_methods_supported: ["header"],
});

/** What checking a token or asking for one needs of the gateway. */
export interface AccessDoor {
  readonly env: OAuthEnv;
  readonly clients: Pick<GatewayClients, "registry">;
}

const document = (path: string, read: Effect.Effect<object, HeraError>) =>
  Hera.publicRoute({
    name: `Gateway.discovery:${path}`,
    method: "GET",
    path,
    service: SERVICE,
    handler: () => Effect.map(read, (body) => Response.json(body, { headers: { "cache-control": "public, max-age=300" } })),
  });

export function makeDiscoveryRoutes({ env, clients: { registry } }: AccessDoor) {
  const site = oauthSite(env);
  return serveAtEdge(
    Hera.router([
      document(WELL_KNOWN.server, Effect.map(site, serverMetadata)),
      document(WELL_KNOWN.openid, Effect.map(site, openidMetadata)),
      document(WELL_KNOWN.resource, Effect.map(site, resourceMetadata)),
      document(WELL_KNOWN.keys, registry.signingKeys({})),
    ]),
  );
}

// ── the token endpoint ────────────────────────────────────────────────────────────────────────────────────────────────

const NEVER_STORED = { "cache-control": "no-store", pragma: "no-cache" };
const STATUS: Readonly<Partial<Record<TokenError, number>>> = { invalid_client: 401 };

const refuse = (error: string, error_description: string, status: number, headers: Record<string, string> = {}) =>
  Response.json({ error, error_description }, { status, headers: { ...NEVER_STORED, ...headers } });

const decodeForm = Schema.decodeUnknownOption(TokenForm);
const KNOWN = [
  "grant_type",
  "client_id",
  "code",
  "code_verifier",
  "redirect_uri",
  "refresh_token",
  "scope",
  "resource",
  "client_assertion_type",
  "client_assertion",
] as const satisfies readonly (keyof TokenForm)[];

/** The form, or null when it is not one. A parameter with no value counts as left out, and one sent twice is refused. */
const readForm = Hera.fn("Gateway.readTokenForm")(function* (request: Request) {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  const read = yield* Effect.option(Effect.tryPromise(() => HeraHttp.readBytesBounded(request.body, MAX_FORM_BYTES)));
  if (Option.isNone(read) || read.value.truncated) return null;
  const params = new URLSearchParams(new TextDecoder().decode(read.value.bytes));
  if (new Set(params.keys()).size !== params.size) return null;
  const given = KNOWN.flatMap((name) => {
    const value = params.get(name);
    return value === null || value === "" ? [] : [[name, value] as const];
  });
  return Option.getOrNull(decodeForm(Object.fromEntries(given)));
});

/** `learnOrigin` looks up the caller's origin, and waits for the count so that a flood of made-up origins asks nothing. */
export const answerToken = Hera.fn("Gateway.answerToken")(
  function* ({ env, clients: { registry } }: AccessDoor, request: Request, learnOrigin: Effect.Effect<unknown>) {
    if (request.method !== "POST") return refuse("invalid_request", "Use POST", 405, { allow: "POST" });
    yield* count(request, env.TOKEN_LIMIT, "token");
    yield* learnOrigin;
    const form = yield* readForm(request);
    if (form === null) {
      return refuse("invalid_request", "Send each parameter once, as application/x-www-form-urlencoded", 400);
    }
    const origin = request.headers.get("origin");
    const reply = yield* registry.exchangeToken({ form, origin: origin === null ? null : origin.slice(0, 512) });
    if (!reply.issued) return refuse(reply.error, reply.description, STATUS[reply.error] ?? 400);
    const { access_token, scope, refresh_token } = reply;
    return Response.json(
      { access_token, token_type: "Bearer", expires_in: ACCESS_SECONDS, scope, ...(refresh_token === undefined ? {} : { refresh_token }) },
      { headers: NEVER_STORED },
    );
  },
  // What is left to fail is a limit or a Worker that is down.
  Effect.catch((error: HeraError) =>
    Effect.succeed(
      refuse(
        error.httpStatus === 429 ? "slow_down" : "temporarily_unavailable",
        error.publicMessage,
        error.httpStatus,
        error.retryAfter === undefined ? {} : { "retry-after": String(error.retryAfter) },
      ),
    ),
  ),
);

// ── consent, for the web Worker ───────────────────────────────────────────────────────────────────────────────────────

const CONSENT = { view: "/v1/oauth/consent", decide: "/v1/oauth/decision" } as const;
export const isConsentPath = (pathname: string): boolean => pathname === CONSENT.view || pathname === CONSENT.decide;

export function makeConsentRoutes({
  env,
  clients: { accounts, registry },
}: {
  readonly env: AccountsEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "registry">;
}) {
  /** Counted like any other try at the account. */
  const passenger = Hera.fn("Gateway.consentingPassenger")(function* (request: Request) {
    yield* count(request, env.SIGN_IN_LIMIT, "consent");
    const { userId } = yield* accounts.account(yield* presentedSession(request));
    return userId;
  });
  const post = { method: "POST", service: SERVICE, maxBodyBytes: MAX_FORM_BYTES } as const;
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        ...post,
        name: "Gateway.consentView",
        path: CONSENT.view,
        body: ConsentRequest,
        handler: ({ request, body }) => Effect.andThen(passenger(request), registry.consentView(body)),
      }),
      Hera.publicRoute({
        ...post,
        name: "Gateway.decideConsent",
        path: CONSENT.decide,
        body: ConsentAnswer,
        handler: ({ request, body }) =>
          Effect.flatMap(passenger(request), (id) => registry.decideConsent({ passenger: id, ...body })),
      }),
    ]),
  );
}
