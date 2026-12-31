/**
 * Passenger sign-in for the browser, over the gateway's `/v1/auth/*` and `/v1/account*` routes.
 *
 * Invariants:
 *  - The bearer lives in one cookie that scripts cannot read. No reply holds it: a sign-in is answered with a body
 *    written here, never with the gateway's.
 *  - `__Host-` makes a browser refuse the cookie with a `Domain` or without `Secure`, so no other host gets it.
 *  - A POST from another site is refused, so nobody can sign a visitor in to an account that is not theirs.
 *  - Only a sign-in sets the cookie, and only a sign-out drops it. A read that did either could land after the session
 *    had changed, and undo that. The vault says when a session is over, so a cookie that outlives one opens nothing.
 */
import { gatewayUnbound, problemJson, proxyToGateway, readCappedBody, type WebEnv } from "./proxy.ts";

const COOKIE = "__Host-open-gbr-session";
/** The longest a browser keeps one. The vault ends a session after 30 days without use, long before this. */
const COOKIE_SECONDS = 400 * 24 * 60 * 60;
const BEARER_RE = /^gbr_[0-9A-Z]{26}_[A-Za-z0-9_-]{43}$/;

/** What a route does to the session: nothing, start one, use one, end one, or erase the account it opens. */
type Session = "none" | "starts" | "uses" | "ends" | "erases";
type Method = "GET" | "POST" | "PUT" | "DELETE";
interface Route {
  readonly methods: Readonly<Partial<Record<Method, Session>>>;
}

const READ_AND_WRITE: Route = { methods: { GET: "uses", PUT: "uses" } };

const ROUTES: Readonly<Record<string, Route>> = {
  "/api/auth/methods": { methods: { GET: "none" } },
  "/api/auth/passkey/register/start": { methods: { POST: "none" } },
  "/api/auth/passkey/register/finish": { methods: { POST: "starts" } },
  "/api/auth/passkey/start": { methods: { POST: "none" } },
  "/api/auth/passkey/verify": { methods: { POST: "starts" } },
  "/api/auth/email/start": { methods: { POST: "none" } },
  "/api/auth/email/verify": { methods: { POST: "starts" } },
  "/api/auth/sign-out": { methods: { POST: "ends" } },
  "/api/account": { methods: { GET: "uses", DELETE: "erases" } },
  "/api/account/export": { methods: { GET: "uses" } },
  "/api/account/consents": { methods: { GET: "uses", POST: "uses" } },
  "/api/account/passkeys/start": { methods: { POST: "uses" } },
  "/api/account/passkeys/finish": { methods: { POST: "uses" } },
  "/api/account/tickets": { methods: { GET: "uses" } },
  "/api/account/tickets/import": { methods: { POST: "uses" } },
  "/api/account/signers": { methods: { GET: "uses" } },
  "/api/account/railcards": READ_AND_WRITE,
  "/api/account/commutes": READ_AND_WRITE,
  "/api/account/assist-profile": READ_AND_WRITE,
  "/api/account/delay-repay": READ_AND_WRITE,
};

/** One saved Railcard or commute, named in the address. Only the shapes the gateway takes get through. */
const ITEM_ROUTE = /^\/api\/account\/(?:railcards\/[0-9A-Z]{3}|commutes\/[0-9a-f]{8}-[0-9a-f-]{27})$/;
const ITEM: Route = { methods: { DELETE: "uses" } };

const routeOf = (pathname: string): Route | null =>
  Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname]! : ITEM_ROUTE.test(pathname) ? ITEM : null;

export const isAccountRoute = (pathname: string): boolean => routeOf(pathname) !== null;

const cookie = (value: string, seconds: number): string =>
  `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
const keep = (bearer: string): string => cookie(bearer, COOKIE_SECONDS);
const DROP = cookie("", 0);

function readBearer(request: Request): string | null {
  for (const pair of (request.headers.get("cookie") ?? "").split("; ")) {
    const value = pair.startsWith(`${COOKIE}=`) ? pair.slice(COOKIE.length + 1) : "";
    if (BEARER_RE.test(value)) return value;
  }
  return null;
}

function reply(response: Response, setCookie?: string): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  if (setCookie !== undefined) headers.append("set-cookie", setCookie);
  return new Response(response.body, { status: response.status, headers });
}

const signedOut = (): Response =>
  problemJson(401, "unauthenticated", "Unauthorized", "Sign in again");

/** Whether a refusal says the session is over. A refused passkey is a 401 too, and means something else. */
async function isOver(upstream: Response): Promise<boolean> {
  if (upstream.status !== 401) return false;
  const problem = (await upstream.clone().json().catch(() => null)) as { readonly code?: unknown } | null;
  return problem?.code === "unauthenticated";
}

/** The `data` of a gateway reply, or null when it cannot be read. */
async function readData(upstream: Response): Promise<Readonly<Record<string, unknown>> | null> {
  const body = (await upstream.json().catch(() => null)) as { readonly data?: Readonly<Record<string, unknown>> } | null;
  return body?.data ?? null;
}

const unreadable = (): Response =>
  reply(problemJson(502, "upstream_error", "Accounts unavailable", "The gateway's answer could not be read"));

async function openSession(upstream: Response): Promise<Response> {
  const credential = (await readData(upstream))?.credential;
  if (typeof credential !== "string" || !BEARER_RE.test(credential)) return unreadable();
  return reply(Response.json({ signedIn: true }), keep(credential));
}

/** The export as a file, with nothing around it: the passenger's copy is what the vault holds, and no envelope. */
async function download(upstream: Response): Promise<Response> {
  const data = await readData(upstream);
  if (data === null) return unreadable();
  return reply(
    new Response(JSON.stringify(data, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": 'attachment; filename="open-gbr-account-export.json"',
      },
    }),
  );
}

async function readAccount(upstream: Response): Promise<Response> {
  const account = await readData(upstream);
  return account === null ? unreadable() : reply(Response.json({ account }));
}

export async function handleAccount(request: Request, env: WebEnv, url: URL): Promise<Response> {
  const route = routeOf(url.pathname)!;
  const method = request.method as Method;
  const session = route.methods[method];
  if (session === undefined) {
    return problemJson(405, "method_not_allowed", "Method not allowed", `${Object.keys(route.methods).join(", ")} is required for ${url.pathname}`, {
      allow: Object.keys(route.methods).join(", "),
    });
  }
  if (method !== "GET" && request.headers.get("origin") !== url.origin) {
    return reply(problemJson(403, "cross_site_request", "Forbidden", "Send this from the site itself"));
  }

  const bearer = readBearer(request);
  const usesSession = session !== "none" && session !== "starts";
  if (usesSession && bearer === null) {
    if (session === "ends") return reply(Response.json({ signedOut: true }), DROP);
    // Being signed out is an answer to "who am I", not a failure.
    return reply(method === "GET" && url.pathname === "/api/account" ? Response.json({ account: null }) : signedOut());
  }
  if (!env.GATEWAY) {
    return reply(gatewayUnbound("Gateway binding required for accounts", `${url.pathname} requires the open-gbr-gateway service binding`));
  }

  const body = method === "POST" || method === "PUT" ? await readCappedBody(request) : null;
  if (body instanceof Response) return reply(body);
  const headers = new Headers({ accept: "application/json", "content-type": "application/json" });
  const address = request.headers.get("cf-connecting-ip");
  if (address !== null) headers.set("cf-connecting-ip", address);
  const asPassenger = new Headers(headers);
  asPassenger.set("authorization", `Bearer ${bearer}`);
  const upstream = await proxyToGateway(env.GATEWAY, {
    method,
    pathAndQuery: url.pathname.replace(/^\/api\//, "/v1/"),
    headers: usesSession ? asPassenger : headers,
    body: body !== null && body.byteLength > 0 ? body : null,
  });

  if (usesSession && (await isOver(upstream))) {
    if (session === "ends") return reply(Response.json({ signedOut: true }), DROP);
    return reply(method === "GET" && url.pathname === "/api/account" ? Response.json({ account: null }) : upstream);
  }
  if (!upstream.ok) return reply(upstream);
  if (session === "starts") {
    const opened = await openSession(upstream);
    // The cookie is about to forget the session it held, so that one ends here. If this fails it runs out by itself.
    if (opened.ok && bearer !== null) {
      await proxyToGateway(env.GATEWAY, { method: "POST", pathAndQuery: "/v1/auth/sign-out", headers: asPassenger });
    }
    return opened;
  }
  if (session === "ends") return reply(Response.json({ signedOut: true }), DROP);
  // Every session has ended, so the cookie holds nothing worth keeping.
  if (session === "erases") return reply(Response.json({ erasing: true }), DROP);
  if (url.pathname === "/api/account/export") return download(upstream);
  if (url.pathname === "/api/account") return readAccount(upstream);
  return reply(upstream);
}
