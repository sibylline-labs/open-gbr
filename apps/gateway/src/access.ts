/**
 * Whose access token a request carries, and whether its app may still be served.
 *
 * Invariants:
 *  - A token is checked here, against the clients Worker's published keys. Nothing else makes a `VerifiedToken`.
 *  - A good token is not enough. Its app has to be active, and that is asked again within 5 seconds of the last answer.
 *  - A request that names an origin has to name one of that app's own, so a server app's token does nothing in a browser.
 *  - What is held is held for one isolate, and only answers are held: a clients Worker that is down refuses everyone.
 */
import * as Effect from "effect/Effect";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { HeraCache } from "@sibylline-labs/hera/core";
import { verifier } from "@sibylline-labs/hera/v1";
import type { UserId } from "../../accounts/src/contract.ts";
import {
  ACCESS_TYP,
  AccessClaims,
  type ClientId,
  ClientsCodes,
  type ClientStanding,
  type Scope,
  SCOPES_OF,
} from "../../clients/src/contract.ts";
import { makeKeySets } from "../../clients/src/jwt.ts";
import type { GatewayClients } from "./clients.ts";
import { type AccessDoor, type OAuthSite, oauthSite } from "./oauth.ts";

const SECOND = 1000;
/** With the time an answer takes to arrive, a suspended app is refused within 5 seconds. */
const STANDING_MS = 4.5 * SECOND;

export const AccessCodes = HeraError.codes("open_gbr", {
  unauthenticated: { status: 401, publicMessage: "A valid access token is required" },
  origin_not_allowed: { status: 403, publicMessage: "This token's app did not register this origin" },
});

/** @pragma:obj srn:obj:clients/access-token#presented (entry) */
export type PresentedToken = string;

/** @pragma:obj srn:obj:clients/access-token#verified (minted: open-gbr-gateway) */
export interface VerifiedToken {
  readonly clientId: ClientId;
  /** Null for a server app's token, which speaks for no passenger. */
  readonly passenger: UserId | null;
  readonly scopes: readonly Scope[];
}

type Registry = GatewayClients["registry"];

/** What this isolate remembers of the clients Worker's answers. */
const makeMemory = (registry: Registry) => ({
  keySets: makeKeySets({
    lookup: () => registry.signingKeys({}),
    ttlMs: 300 * SECOND,
    againAfterMs: 5 * SECOND,
    maxEntries: 1,
  }),
  standings: HeraCache.make<ClientId, ClientStanding | null, HeraError>({
    ttlMs: STANDING_MS,
    negativeTtlMs: 0,
    maxEntries: 1000,
    lookup: (clientId) =>
      registry
        .client({ clientId })
        .pipe(Effect.catch((error) => (error.code === "invalid_client" ? Effect.succeed(null) : Effect.fail(error)))),
  }),
  origins: HeraCache.make<string, boolean, HeraError>({
    ttlMs: STANDING_MS,
    negativeTtlMs: 0,
    maxEntries: 1000,
    lookup: (origin) => Effect.map(registry.originStanding({ origin }), ({ registered }) => registered),
  }),
});
type Memory = ReturnType<typeof makeMemory>;

const memories = new WeakMap<object, Memory>();
/** An isolate has one `env`, so this is made once in each. */
export function memoryOf({ env, clients }: AccessDoor): Memory {
  const held = memories.get(env) ?? makeMemory(clients.registry);
  memories.set(env, held);
  return held;
}

/** Drops what this isolate remembers of an app. Its origins are remembered by address alone, so all of those go. */
export const forgetApp = (door: AccessDoor, clientId: ClientId): Effect.Effect<void> => {
  const { standings, origins } = memoryOf(door);
  return Effect.andThen(standings.invalidate(clientId), origins.clear());
};

interface Presented {
  readonly token: PresentedToken;
  readonly keySets: Memory["keySets"];
  readonly site: OAuthSite;
}

export const verifyAccessToken = verifier(
  {
    name: "verify-access-token",
    from: ["srn:obj:clients/access-token#presented"],
    to: "srn:obj:clients/access-token#verified",
    anchor: { srn: "srn:secret:open-gbr-clients/OAUTH_JWT_SIGNING_KEY" },
  },
  ({ token, keySets, site }: Presented) =>
    keySets
      .check("signing", token, {
        claims: AccessClaims,
        algorithms: ["ES256"],
        issuer: site.issuer,
        audience: site.api,
        typ: ACCESS_TYP,
        required: ["exp", "iat", "jti"],
        toleranceMs: 0,
      })
      .pipe(
        Effect.map(({ claims: { client_id, sub, scope } }): VerifiedToken => {
          const passenger = sub ?? null;
          const named = scope.split(" ");
          const possible = SCOPES_OF[passenger === null ? "bff" : "spa"];
          return { clientId: client_id, passenger, scopes: possible.filter((known) => named.includes(known)) };
        }),
        Effect.mapError((error) => (typeof error === "string" ? AccessCodes.make("unauthenticated") : error)),
      ),
);

/** Refuses an app that may not be served, in the clients Worker's own words. */
const REFUSALS = {
  pending_contact: "contact_unverified",
  suspended: "client_suspended",
  deleted_retired: "invalid_client",
} as const;

export const authenticateToken = Hera.fn("Gateway.authenticateToken")(function* (request: Request, door: AccessDoor) {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (token === undefined) return yield* AccessCodes.make("unauthenticated");
  const site = yield* oauthSite(door.env);
  const { keySets, standings } = memoryOf(door);
  const verified = yield* verifyAccessToken({ token, keySets, site });

  const app = yield* standings.get(verified.clientId);
  if (app === null) return yield* ClientsCodes.make("invalid_client");
  if (app.status !== "active") return yield* ClientsCodes.make(REFUSALS[app.status]);
  if ((app.mode === "spa") !== (verified.passenger !== null)) return yield* AccessCodes.make("unauthenticated");
  const origin = request.headers.get("origin");
  if (origin !== null && !app.origins.includes(origin)) return yield* AccessCodes.make("origin_not_allowed");
  return verified;
});
