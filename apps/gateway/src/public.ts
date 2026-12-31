/**
 * The public door, for apps other people build: `https://api.opengbr.sibylline.group`.
 *
 * Invariants:
 *  - Everything needs an access token but the discovery documents and the address that issues one.
 *  - A cookie is dropped before anything reads the request.
 *  - A token opens the reads its scopes name, and with `checkout:intent` one write: asking a passenger to buy something.
 *    It issues nothing. The ticket routes refuse every token, with a Mandate or without, and `/mcp` is not here.
 *  - What a passenger agreed to show is read for that passenger alone, and never stored.
 */
import * as Effect from "effect/Effect";
import { Hera, HeraError, type HeraCtxShape, resolveRequestId } from "@sibylline-labs/hera";
import { matchRoutePath } from "@sibylline-labs/hera/routes";
import type { Scope } from "../../clients/src/contract.ts";
import { type authenticateToken, memoryOf, type VerifiedToken } from "./access.ts";
import { isTicketPath } from "./booking.ts";
import { CHECKOUT_PATH, CheckoutCodes, openCheckout } from "./checkout.ts";
import type { GatewayClients } from "./clients.ts";
import { registeredOrigin, type RegisteredOrigin, withCors } from "./cors.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { readThrough } from "./edge-cache.ts";
import { isJourneyPath, makeJourneyRoutes } from "./journey.ts";
import { isLivePath, makeLiveRoutes } from "./live.ts";
import { log } from "./log.ts";
import { type AccessDoor, answerToken, isDiscoveryPath, makeDiscoveryRoutes, TOKEN_PATH } from "./oauth.ts";

/** Documents about the API that are public, and answer 404 until they are served. */
const PROMISED: ReadonlySet<string> = new Set(["/openapi.json", "/llms.txt"]);

type PublicClients = Pick<GatewayClients, "accounts">;
type Passenger = NonNullable<VerifiedToken["passenger"]>;

/** What a token may read, and with which scope. */
type Read = { readonly path: string; readonly scope: Scope } & (
  | {
      /** How long the edge keeps the answer, which is the same for everyone. */
      readonly seconds: number;
    }
  | {
      /** The passenger's own, read for them each time. */
      readonly own: (clients: PublicClients, userId: Passenger) => Effect.Effect<unknown, HeraError>;
    }
);
const READS: readonly Read[] = [
  { path: "/v1/stations", scope: "rail:read", seconds: 3600 },
  { path: "/v1/fares", scope: "rail:read", seconds: 30 },
  { path: "/v1/journeys/search", scope: "rail:read", seconds: 30 },
  { path: "/v1/stations/:crs/departures", scope: "rail:read", seconds: 15 },
  { path: "/v1/live/snapshot", scope: "live:read", seconds: 3 },
  { path: "/v1/live/areas/:areaId", scope: "live:read", seconds: 3 },
  { path: "/v1/live/trains/:id", scope: "live:read", seconds: 3 },
  { path: "/v1/account", scope: "account:read", own: ({ accounts }, userId) => accounts.consentedAccount({ userId }) },
  { path: "/v1/account/tickets", scope: "tickets:read", own: ({ accounts }, userId) => accounts.consentedTickets({ userId }) },
];

/** Says which app a request's token speaks for, or refuses it. */
export type Authenticate = (
  request: Request,
  door: AccessDoor,
) => Effect.Effect<VerifiedToken, Effect.Error<ReturnType<typeof authenticateToken>>>;

export const PublicCodes = HeraError.codes("open_gbr", {
  origin_not_registered: { status: 403, publicMessage: "No active app registered this origin" },
});
const outOfScope = (scope: Scope) =>
  new HeraError({ code: "insufficient_scope", httpStatus: 403, publicMessage: `This needs the ${scope} scope` });
const notFound = () => new HeraError({ code: "not_found", httpStatus: 404, publicMessage: "Nothing is served here" });

export interface PublicCall {
  readonly request: Request;
  readonly requestId: HeraCtxShape["requestId"];
  readonly ctx: Pick<ExecutionContext, "waitUntil">;
  /** Told the caller's origin as soon as it is known to be registered, so that a later refusal carries it too. */
  readonly onOrigin: (origin: RegisteredOrigin | null) => void;
}

const preflight = (pathname: string) => ({
  "access-control-allow-methods": pathname === TOKEN_PATH || pathname === CHECKOUT_PATH ? "POST" : "GET",
  "access-control-allow-headers": "authorization, content-type",
});

export const answerPublic = (authenticate: Authenticate) =>
  Hera.fn("Gateway.answerPublic")(function* (
    door: AccessDoor & { readonly clients: GatewayClients },
    { request, requestId, ctx, onOrigin }: PublicCall,
  ) {
    const { clients } = door;
    const { pathname } = new URL(request.url);
    const origin = yield* registeredOrigin(memoryOf(door).origins, request);
    onOrigin(origin);
    if (request.method === "OPTIONS") {
      if (origin !== null) return new Response(null, { status: 204, headers: preflight(pathname) });
      return yield* PublicCodes.make("origin_not_registered");
    }
    if (pathname === TOKEN_PATH) return yield* answerToken(door, request);
    if (isDiscoveryPath(pathname)) return yield* Effect.promise(() => makeDiscoveryRoutes(door)(request, requestId));
    if (PROMISED.has(pathname)) return yield* notFound();

    const { clientId, passenger, scopes } = yield* authenticate(request, door);
    if (isTicketPath(pathname)) return yield* CheckoutCodes.make("ceremony_required");
    if (pathname === CHECKOUT_PATH && request.method === "POST") {
      if (passenger === null || !scopes.includes("checkout:intent")) return yield* outOfScope("checkout:intent");
      const data = yield* openCheckout(door, request, { clientId, passenger });
      return Response.json({ data }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    const read = READS.find(({ path }) => matchRoutePath(path, pathname));
    if (read === undefined || request.method !== "GET") return yield* notFound();
    if (!scopes.includes(read.scope)) return yield* outOfScope(read.scope);
    yield* log.info("gateway.governed_read", { client_id: clientId, route: read.path });

    if ("own" in read) {
      // Only a passenger's token can hold these scopes, and this keeps it so if that ever changes.
      if (passenger === null) return yield* outOfScope(read.scope);
      const data = yield* read.own(clients, passenger);
      return Response.json({ data }, { headers: { "cache-control": "private, no-store" } });
    }
    const onward = new Request(request.url, { headers: { accept: "application/json" } });
    const routes = isJourneyPath(pathname)
      ? makeJourneyRoutes(clients)
      : isLivePath(pathname)
        ? makeLiveRoutes(() => clients.live)
        : makeDepartureRoutes(clients);
    return yield* Effect.promise(() =>
      readThrough({ url: request.url, seconds: read.seconds, ctx }, () => routes(onward, requestId)),
    );
  });

export interface PublicService<E> {
  readonly service: string;
  /** What a 401 says of how to get a token. */
  readonly challenge: (env: E) => string;
  readonly answer: (env: E, call: PublicCall) => Effect.Effect<Response, unknown>;
}

/** Serves `answer` to the open internet. CORS goes on here, outside the route, so a refusal and a fault get it too. */
export const serveInPublic =
  <E>({ service, challenge, answer }: PublicService<E>) =>
  async (incoming: Request, env: E, ctx: Pick<ExecutionContext, "waitUntil">): Promise<Response> => {
    const request = new Request(incoming);
    request.headers.delete("cookie");
    let origin: RegisteredOrigin | null = null;
    const onOrigin = (known: RegisteredOrigin | null) => {
      origin = known;
    };
    const reply = await Hera.publicRoute({
      name: "Gateway.public",
      service,
      handler: ({ requestId }) => answer(env, { request, requestId, ctx, onOrigin }),
    })(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
    const dressed = withCors(reply, origin);
    if (dressed.status === 401) dressed.headers.set("www-authenticate", challenge(env));
    return dressed;
  };
