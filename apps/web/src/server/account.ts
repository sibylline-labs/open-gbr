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

/** What a route does to the session: nothing, start one, use one or end one. */
type Session = "none" | "starts" | "uses" | "ends";

const ROUTES: Readonly<Record<string, { readonly method: "GET" | "POST"; readonly session: Session }>> = {
  "/api/auth/methods": { method: "GET", session: "none" },
  "/api/auth/passkey/register/start": { method: "POST", session: "none" },
  "/api/auth/passkey/register/finish": { method: "POST", session: "starts" },
  "/api/auth/passkey/start": { method: "POST", session: "none" },
  "/api/auth/passkey/verify": { method: "POST", session: "starts" },
  "/api/auth/email/start": { method: "POST", session: "none" },
  "/api/auth/email/verify": { method: "POST", session: "starts" },
  "/api/auth/sign-out": { method: "POST", session: "ends" },
  "/api/account": { method: "GET", session: "uses" },
  "/api/account/passkeys/start": { method: "POST", session: "uses" },
  "/api/account/passkeys/finish": { method: "POST", session: "uses" },
  "/api/account/tickets": { method: "GET", session: "uses" },
  "/api/account/tickets/import": { method: "POST", session: "uses" },
  "/api/account/signers": { method: "GET", session: "uses" },
};

export const isAccountRoute = (pathname: string): boolean => Object.hasOwn(ROUTES, pathname);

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

async function readAccount(upstream: Response): Promise<Response> {
  const account = await readData(upstream);
  return account === null ? unreadable() : reply(Response.json({ account }));
}

export async function handleAccount(request: Request, env: WebEnv, url: URL): Promise<Response> {
  const { method, session } = ROUTES[url.pathname]!;
  if (request.method !== method) {
    return problemJson(405, "method_not_allowed", "Method not allowed", `${method} is required for ${url.pathname}`, {
      allow: method,
    });
  }
  if (method === "POST" && request.headers.get("origin") !== url.origin) {
    return reply(problemJson(403, "cross_site_request", "Forbidden", "Send this from the site itself"));
  }

  const bearer = readBearer(request);
  const usesSession = session === "uses" || session === "ends";
  if (usesSession && bearer === null) {
    if (session === "ends") return reply(Response.json({ signedOut: true }), DROP);
    // Being signed out is an answer to "who am I", not a failure.
    return reply(url.pathname === "/api/account" ? Response.json({ account: null }) : signedOut());
  }
  if (!env.GATEWAY) {
    return reply(gatewayUnbound("Gateway binding required for accounts", `${url.pathname} requires the open-gbr-gateway service binding`));
  }

  const body = method === "POST" ? await readCappedBody(request) : null;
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
    return reply(url.pathname === "/api/account" ? Response.json({ account: null }) : upstream);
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
  if (url.pathname === "/api/account") return readAccount(upstream);
  return reply(upstream);
}
