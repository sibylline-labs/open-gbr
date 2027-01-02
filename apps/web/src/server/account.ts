/**
 * Everything a browser does with a session, over the gateway's `/v1/auth/*`, `/v1/account*`, `/v1/developers*`, `/v1/oauth/*` and
 * `/v1/checkout/*` routes.
 *
 * Invariants:
 *  - The bearer lives in one cookie that scripts cannot read. No reply holds it: a sign-in is answered with a body
 *    written here, never with the gateway's.
 *  - `__Host-` makes a browser refuse the cookie with a `Domain` or without `Secure`, so no other host gets it.
 *  - A POST from another site is refused, so nobody can sign a visitor in to an account that is not theirs.
 *  - What makes this browser known to an address is in a second cookie with the same protection. It goes to the gateway
 *    when an emailed code is asked for, and nowhere else. It outlives a sign-out, as it is for signing in again, and goes
 *    with the account.
 *  - A write in a session says which passenger the page was showing, and one that does not is refused. The gateway refuses
 *    it when the cookie is someone else's by then. GitHub's redirect is no page's: its `state` names the builder.
 *  - Only a sign-in sets the session cookie, and only a sign-out drops it. A read that did either could land after the session
 *    had changed, and undo that. The vault says when a session is over, so a cookie that outlives one opens nothing.
 */
import { PASSENGER_HEADER } from "../../../accounts/src/passenger-header.ts";
import { gatewayUnbound, problemJson, proxyToGateway, readCappedBody, type WebEnv } from "./proxy.ts";

const COOKIE = "__Host-open-gbr-session";
/** The longest a browser keeps one. The vault ends a session after 30 days without use, long before this. */
const COOKIE_SECONDS = 400 * 24 * 60 * 60;
const KNOWN_COOKIE = "__Host-open-gbr-known";
const KNOWN_SECONDS = 90 * 24 * 60 * 60;
const KNOWN_RE = /^\d{13}\.[0-9a-f]{64}$/;
const USER_ID_RE = /^[0-9A-Z]{26}$/;
const BEARER_RE = /^gbr_[0-9A-Z]{26}_[A-Za-z0-9_-]{43}$/;

/**
 * What a route does to the session: nothing, start one, use one, end one, or erase the account it opens. One that `reads`
 * uses it to answer a question and changes nothing, whatever its method.
 */
type Session = "none" | "starts" | "reads" | "uses" | "ends" | "erases";
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
interface Route {
  readonly methods: Readonly<Partial<Record<Method, Session>>>;
}

const READ_AND_WRITE: Route = { methods: { GET: "uses", PUT: "uses" } };

const EMAIL_START = "/api/auth/email/start";

const ROUTES: Readonly<Record<string, Route>> = {
  "/api/auth/methods": { methods: { GET: "none" } },
  "/api/auth/passkey/register/start": { methods: { POST: "none" } },
  "/api/auth/passkey/register/finish": { methods: { POST: "starts" } },
  "/api/auth/passkey/start": { methods: { POST: "none" } },
  "/api/auth/passkey/verify": { methods: { POST: "starts" } },
  [EMAIL_START]: { methods: { POST: "none" } },
  "/api/auth/email/verify": { methods: { POST: "starts" } },
  "/api/auth/sign-out": { methods: { POST: "ends" } },
  "/api/account": { methods: { GET: "uses", DELETE: "erases" } },
  "/api/account/export": { methods: { GET: "uses" } },
  "/api/account/apps": { methods: { GET: "uses" } },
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
  "/api/developers": { methods: { GET: "uses" } },
  "/api/developers/github": { methods: { DELETE: "uses" } },
  "/api/developers/github/start": { methods: { POST: "uses" } },
  "/api/developers/apps": { methods: { POST: "uses" } },
  "/api/oauth/consent": { methods: { POST: "reads" } },
  "/api/oauth/decision": { methods: { POST: "uses" } },
};

/** Routes that name one thing in the address: a passkey, a saved Railcard or commute, or an app. Only the shapes the gateway takes get through. */
const ITEM_ROUTES: readonly (readonly [RegExp, Route])[] = [
  [/^\/api\/account\/(?:railcards\/[0-9A-Z]{3}|commutes\/[0-9a-f]{8}-[0-9a-f-]{27})$/, { methods: { DELETE: "uses" } }],
  [/^\/api\/account\/passkeys\/[A-Za-z0-9_-]{1,1024}$/, { methods: { PATCH: "uses", DELETE: "uses" } }],
  [/^\/api\/account\/apps\/[0-9A-Z]{26}$/, { methods: { DELETE: "uses" } }],
  [/^\/api\/developers\/apps\/[0-9A-Z]{26}$/, { methods: { PUT: "uses", DELETE: "uses" } }],
  [/^\/api\/developers\/apps\/[0-9A-Z]{26}\/contact\/(?:start|verify)$/, { methods: { POST: "uses" } }],
  [/^\/api\/checkout\/intents\/[0-9A-Z]{26}$/, { methods: { GET: "uses" } }],
  [/^\/api\/checkout\/intents\/[0-9A-Z]{26}\/ceremony$/, { methods: { POST: "uses" } }],
  [/^\/api\/checkout\/intents\/[0-9A-Z]{26}\/recover$/, { methods: { POST: "uses" } }],
];

const routeOf = (pathname: string): Route | null =>
  Object.hasOwn(ROUTES, pathname)
    ? ROUTES[pathname]!
    : (ITEM_ROUTES.find(([shape]) => shape.test(pathname))?.[1] ?? null);

export const isAccountRoute = (pathname: string): boolean => routeOf(pathname) !== null;

const cookie = (name: string, value: string, seconds: number): string =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
const keep = (bearer: string): string => cookie(COOKIE, bearer, COOKIE_SECONDS);
const DROP = cookie(COOKIE, "", 0);
const DROP_KNOWN = cookie(KNOWN_COOKIE, "", 0);

function readCookie(request: Request, name: string, shape: RegExp): string | null {
  for (const pair of (request.headers.get("cookie") ?? "").split("; ")) {
    const value = pair.startsWith(`${name}=`) ? pair.slice(name.length + 1) : "";
    if (shape.test(value)) return value;
  }
  return null;
}
export const readBearer = (request: Request): string | null => readCookie(request, COOKIE, BEARER_RE);

function reply(response: Response, ...setCookies: readonly string[]): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  for (const setCookie of setCookies) headers.append("set-cookie", setCookie);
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
  const { credential, known } = (await readData(upstream)) ?? {};
  if (typeof credential !== "string" || !BEARER_RE.test(credential)) return unreadable();
  const remembered = typeof known === "string" && KNOWN_RE.test(known) ? [cookie(KNOWN_COOKIE, known, KNOWN_SECONDS)] : [];
  return reply(Response.json({ signedIn: true }), keep(credential), ...remembered);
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

/** What the gateway is sent: the address it counts by, and the bearer when the route uses one. */
export function onward(request: Request, bearer: string | null): Headers {
  const headers = new Headers({ accept: "application/json", "content-type": "application/json" });
  const address = request.headers.get("cf-connecting-ip");
  if (address !== null) headers.set("cf-connecting-ip", address);
  if (bearer !== null) headers.set("authorization", `Bearer ${bearer}`);
  return headers;
}

export const GITHUB_CALLBACK_PATH = "/api/developers/github/callback";

/** What `/developers` is told of a trip to GitHub, in its address. */
const RETURNED: Readonly<Record<string, string>> = {
  github_refused: "refused",
  github_in_use: "in-use",
  unauthenticated: "signed-out",
};

const back = (github: string): Response =>
  reply(new Response(null, { status: 303, headers: { location: `/developers?github=${github}` } }));

/**
 * Where GitHub sends a builder back to, by a link from its own site, so there is no `Origin` to check. The `state` stands
 * in for it: the clients Worker takes it once, and only from the builder who started.
 */
export async function handleGithubReturn(request: Request, env: WebEnv, url: URL): Promise<Response> {
  if (request.method !== "GET") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `GET is required for ${url.pathname}`, { allow: "GET" });
  }
  const [code, state] = [url.searchParams.get("code"), url.searchParams.get("state")];
  if (code === null || state === null) return back(url.searchParams.has("error") ? "cancelled" : "refused");
  const bearer = readBearer(request);
  if (bearer === null) return back("signed-out");
  if (!env.GATEWAY) return back("unavailable");
  const upstream = await proxyToGateway(env.GATEWAY, {
    method: "POST",
    pathAndQuery: "/v1/developers/github/finish",
    headers: onward(request, bearer),
    body: new TextEncoder().encode(JSON.stringify({ code, state })).buffer,
  });
  if (upstream.ok) return back("linked");
  if (upstream.status === 400) return back("refused");
  const problem = (await upstream.json().catch(() => null)) as { readonly code?: unknown } | null;
  return back(RETURNED[String(problem?.code)] ?? "unavailable");
}

const leaveTo = (location: string): Response => reply(new Response(null, { status: 302, headers: { location } }));

export const CEREMONY_RETURN_PATH = "/ceremony/return";
const INTENT_ID = /^[0-9A-Z]{26}$/;

/**
 * Sends a passenger back to the app once their purchase went through. The address is the one the clients Worker kept with the
 * purchase, so nothing a page or a link says can choose it. Anything else goes to the page, which says what happened.
 */
export async function handleCeremonyReturn(request: Request, env: WebEnv, url: URL): Promise<Response> {
  if (request.method !== "GET") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `GET is required for ${url.pathname}`, { allow: "GET" });
  }
  const intent = url.searchParams.get("intent") ?? "";
  if (!INTENT_ID.test(intent)) return leaveTo("/ceremony");
  const page = `/ceremony?intent=${intent}`;
  const bearer = readBearer(request);
  if (bearer === null || !env.GATEWAY) return leaveTo(page);
  const upstream = await proxyToGateway(env.GATEWAY, {
    method: "GET",
    pathAndQuery: `/v1/checkout/intents/${intent}`,
    headers: onward(request, bearer),
  });
  const app = upstream.ok ? (await readData(upstream))?.back : undefined;
  return leaveTo(typeof app === "string" ? app : page);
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
  const named = request.headers.get(PASSENGER_HEADER) ?? "";
  const writes = method !== "GET" && (session === "uses" || session === "erases");
  if (writes && !USER_ID_RE.test(named)) {
    return reply(problemJson(400, "passenger_required", "Passenger required", "Reload the page, then try again"));
  }
  if (!env.GATEWAY) {
    return reply(gatewayUnbound("Gateway binding required for accounts", `${url.pathname} requires the open-gbr-gateway service binding`));
  }

  const body = method !== "GET" && method !== "DELETE" ? await readCappedBody(request) : null;
  if (body instanceof Response) return reply(body);
  const headers = onward(request, null);
  const known = url.pathname === EMAIL_START ? readCookie(request, KNOWN_COOKIE, KNOWN_RE) : null;
  if (known !== null) headers.set("x-open-gbr-known", known);
  const asPassenger = onward(request, bearer);
  if (writes) asPassenger.set(PASSENGER_HEADER, named);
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
  if (session === "erases") return reply(Response.json({ erasing: true }), DROP, DROP_KNOWN);
  if (url.pathname === "/api/account/export") return download(upstream);
  if (url.pathname === "/api/account") return readAccount(upstream);
  return reply(upstream);
}
