/**
 * The public door, for apps other people build: `https://api.opengbr.sibylline.group`.
 *
 * Invariants:
 *  - Everything but a discovery document needs a token. With no way to check one, every token is refused.
 *  - A cookie is dropped before anything reads the request.
 *  - A token opens public rail data to read. No write, account or `/mcp` route is reachable from here.
 */
import * as Effect from "effect/Effect";
import { Hera, HeraError, type HeraCtxShape, resolveRequestId } from "@sibylline-labs/hera";
import { matchRoutePath } from "@sibylline-labs/hera/routes";
import type { ClientId } from "../../clients/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { registeredOrigin, type RegisteredOrigin, withCors } from "./cors.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { readThrough } from "./edge-cache.ts";
import { isJourneyPath, makeJourneyRoutes } from "./journey.ts";

/** Documents that say how to sign in and what the API holds. They are public, and answer 404 until they are served. */
const DISCOVERY: ReadonlySet<string> = new Set([
  "/.well-known/openid-configuration",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/.well-known/jwks.json",
  "/openapi.json",
  "/llms.txt",
]);

/** What a token may read, and how many seconds the edge keeps each answer. */
const READS: readonly (readonly [path: string, seconds: number])[] = [
  ["/v1/stations", 3600],
  ["/v1/fares", 30],
  ["/v1/journeys/search", 30],
  ["/v1/stations/:crs/departures", 15],
];

export interface GovernedCaller {
  readonly clientId: ClientId;
}
/** Says which app a request's token speaks for, or refuses it. */
export type Authenticate = (request: Request) => Effect.Effect<GovernedCaller, HeraError>;

export const PublicCodes = HeraError.codes("open_gbr", {
  unauthenticated: { status: 401, publicMessage: "A valid access token is required" },
  origin_not_registered: { status: 403, publicMessage: "No active app registered this origin" },
});
const notFound = () => new HeraError({ code: "not_found", httpStatus: 404, publicMessage: "Nothing is served here" });

export const refuseEveryToken: Authenticate = () => Effect.fail(PublicCodes.make("unauthenticated"));

export interface PublicCall {
  readonly request: Request;
  readonly requestId: HeraCtxShape["requestId"];
  readonly ctx: Pick<ExecutionContext, "waitUntil">;
  /** Told the caller's origin as soon as it is known to be registered, so that a later refusal carries it too. */
  readonly onOrigin: (origin: RegisteredOrigin | null) => void;
}

const PREFLIGHT = {
  "access-control-allow-methods": "GET",
  "access-control-allow-headers": "authorization, content-type",
};

export const answerPublic = (authenticate: Authenticate) =>
  Hera.fn("Gateway.answerPublic")(function* (
    { clients }: { readonly clients: GatewayClients },
    { request, requestId, ctx, onOrigin }: PublicCall,
  ) {
    const origin = yield* registeredOrigin(clients.registry, request);
    onOrigin(origin);
    if (request.method === "OPTIONS") {
      if (origin !== null) return new Response(null, { status: 204, headers: PREFLIGHT });
      return yield* PublicCodes.make("origin_not_registered");
    }
    const { pathname } = new URL(request.url);
    if (DISCOVERY.has(pathname)) return yield* notFound();
    yield* authenticate(request);
    const read = READS.find(([path]) => matchRoutePath(path, pathname) !== null);
    if (read === undefined || request.method !== "GET") return yield* notFound();

    const onward = new Request(request.url, { headers: { accept: "application/json" } });
    const routes = isJourneyPath(pathname) ? makeJourneyRoutes(clients) : makeDepartureRoutes(clients);
    return yield* Effect.promise(() =>
      readThrough({ url: request.url, seconds: read[1], ctx }, () => routes(onward, requestId)),
    );
  });

/** Serves `answer` to the open internet. CORS goes on here, outside the route, so a refusal and a fault get it too. */
export const serveInPublic =
  <E>(service: string, answer: (env: E, call: PublicCall) => Effect.Effect<Response, unknown>) =>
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
    if (dressed.status === 401) dressed.headers.set("www-authenticate", "Bearer");
    return dressed;
  };
