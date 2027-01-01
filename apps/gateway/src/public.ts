/**
 * The public door, for apps other people build: `https://api.opengbr.sibylline.group`.
 *
 * Invariants:
 *  - Everything needs an access token but the documents about the API, the address that issues one and what an operator does with
 *    a token of their own.
 *  - Every request is counted before anything is looked up for it. `quota.ts` says by what.
 *  - A cookie is dropped before anything reads the request.
 *  - A token opens the reads its scopes name, and with `checkout:intent` one write: asking a passenger to buy something.
 *    It issues nothing. The ticket routes refuse every token, with a Mandate or without, and `/mcp` is not here.
 *  - What a passenger agreed to show is read for that passenger alone, and never stored.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { originFreeEdgeCache, type RegisteredOrigin, registeredOrigin, withCors } from "@sibylline-labs/hera/edge";
import { Hera, HeraError, type HeraCtxShape, resolveRequestId } from "@sibylline-labs/hera";
import { matchRoutePath } from "@sibylline-labs/hera/routes";
import type { QuotaBucket, QuotaKind, Scope } from "../../clients/src/contract.ts";
import { type authenticateToken, memoryOf, type VerifiedToken } from "./access.ts";
import { isTicketPath } from "./booking.ts";
import { CHECKOUT_PATH, CheckoutCodes, openCheckout } from "./checkout.ts";
import type { GatewayClients } from "./clients.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { isDocumentPath, makeDocumentRoutes } from "./documents.ts";
import { isJourneyPath, makeJourneyRoutes } from "./journey.ts";
import { isLivePath, makeLiveRoutes } from "./live.ts";
import { log } from "./log.ts";
import { type AccessDoor, answerToken, isDiscoveryPath, makeDiscoveryRoutes, TOKEN_PATH } from "./oauth.ts";
import { isOperatorPath, operate, type OperatorEnv } from "./operator.ts";
import { countApp, countNetwork, type QuotaEnv, spendDay } from "./quota.ts";
import { READS } from "./reads.ts";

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

export interface PublicDoor extends AccessDoor {
  readonly env: AccessDoor["env"] & OperatorEnv & QuotaEnv;
  readonly clients: GatewayClients;
}

interface AppCall extends Pick<PublicCall, "request" | "requestId" | "ctx"> {
  readonly token: VerifiedToken;
  /** Counts the call against the app's day. */
  readonly spend: (kind: QuotaKind) => Effect.Effect<unknown, HeraError>;
}

/** What a good token opens. */
const serveApp = Hera.fn("Gateway.serveApp")(function* (
  door: PublicDoor,
  { request, requestId, ctx, token: { clientId, passenger, scopes }, spend }: AppCall,
) {
  const { clients } = door;
  const { pathname } = new URL(request.url);
  if (isTicketPath(pathname)) return yield* CheckoutCodes.make("ceremony_required");
  if (pathname === CHECKOUT_PATH && request.method === "POST") {
    if (passenger === null || !scopes.includes("checkout:intent")) return yield* outOfScope("checkout:intent");
    const data = yield* openCheckout(door, request, { clientId, passenger }, spend("checkout"));
    return Response.json({ data }, { status: 201, headers: { "cache-control": "no-store" } });
  }
  const read = READS.find(({ path }) => matchRoutePath(path, pathname));
  if (read === undefined || request.method !== "GET") return yield* notFound();
  if (!scopes.includes(read.scope)) return yield* outOfScope(read.scope);
  yield* spend("read");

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
    originFreeEdgeCache.readThrough({ url: request.url, seconds: read.seconds, ctx, hitHeader: "x-open-gbr-cache" }, () =>
      routes(onward, requestId),
    ),
  );
});

/** The path as the API's document writes it, so that a log line never holds one that a caller made up. */
const routeOf = (pathname: string): string =>
  pathname === CHECKOUT_PATH ? CHECKOUT_PATH : (READS.find(({ path }) => matchRoutePath(path, pathname))?.path ?? "other");

/** Serves one app's call within its limits, and writes down how it went. */
const answerApp = Hera.fn("Gateway.answerApp")(function* (
  door: PublicDoor,
  call: Omit<AppCall, "spend">,
  origin: RegisteredOrigin | null,
) {
  const { clientId } = call.token;
  const started = yield* Clock.currentTimeMillis;
  let quota_bucket: QuotaBucket | "minute" | null = null;
  const spend = (kind: QuotaKind) =>
    spendDay(door.clients.registry, clientId, kind).pipe(
      Effect.tap(({ bucket }) => Effect.sync(() => (quota_bucket = bucket))),
      Effect.tapError(({ httpStatus }) => Effect.sync(() => (quota_bucket = httpStatus === 429 ? "exhausted" : null))),
    );
  const minute = countApp(door.env, clientId).pipe(Effect.tapError(() => Effect.sync(() => (quota_bucket = "minute"))));
  const written = (status: number) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      log.info("gateway.governed_call", {
        client_id: clientId,
        origin,
        route: routeOf(new URL(call.request.url).pathname),
        status,
        latency_ms: now - started,
        quota_bucket,
      }),
    );
  return yield* Effect.andThen(minute, serveApp(door, { ...call, spend })).pipe(
    Effect.tap(({ status }) => written(status)),
    Effect.tapError((error) => written(HeraError.toResponse(error).status)),
  );
});

export const answerPublic = (authenticate: Authenticate) =>
  Hera.fn("Gateway.answerPublic")(function* (door: PublicDoor, { request, requestId, ctx, onOrigin }: PublicCall) {
    const { pathname } = new URL(request.url);
    const { origins } = memoryOf(door);
    // The registry refuses a loopback origin wherever this deployment does not take one.
    const learnOrigin = registeredOrigin((origin) => origins.get(origin), request, { allowLoopback: true }).pipe(
      Effect.tap((known) => Effect.sync(() => onOrigin(known))),
    );
    // This one is counted apart, and refused in the words its own standard has.
    if (pathname === TOKEN_PATH && request.method === "POST") return yield* answerToken(door, request, learnOrigin);
    yield* countNetwork(door.env, request);
    if (isOperatorPath(pathname)) {
      return Response.json({ data: yield* operate(door, request) }, { headers: { "cache-control": "no-store" } });
    }
    const origin = yield* learnOrigin;
    if (request.method === "OPTIONS") {
      if (origin !== null) return new Response(null, { status: 204, headers: preflight(pathname) });
      return yield* PublicCodes.make("origin_not_registered");
    }
    if (pathname === TOKEN_PATH) return yield* answerToken(door, request, Effect.void);
    if (isDiscoveryPath(pathname)) return yield* Effect.promise(() => makeDiscoveryRoutes(door)(request, requestId));
    if (isDocumentPath(pathname)) return yield* Effect.promise(() => makeDocumentRoutes(door.env)(request, requestId));

    const token = yield* authenticate(request, door);
    return yield* answerApp(door, { request, requestId, ctx, token }, origin);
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
    // A page may not read `retry-after` unless it is told to.
    const dressed = withCors(reply, origin, { exposeHeaders: ["retry-after"] });
    if (dressed.status === 401) dressed.headers.set("www-authenticate", challenge(env));
    return dressed;
  };
