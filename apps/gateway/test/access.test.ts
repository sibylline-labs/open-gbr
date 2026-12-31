import "@sibylline-labs/hera/testing/bun-preload";
import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { Effect } from "effect";
import { HeraError } from "@sibylline-labs/hera/errors";
import type { ClientStanding, QuotaBucket, SigningKeys } from "../../clients/src/contract.ts";
import { makeKey, nowSeconds, type TestKey } from "../../clients/test/support/keys.ts";

const { createPublicFetch } = await import("../src/index.ts");
const { authenticateToken } = await import("../src/access.ts");
const { ClientId } = await import("../../clients/src/contract.ts");
const { fakeClients } = await import("../../clients/test/support/fake.ts");

const [SPA, BFF, WAITING] = ["01JGBR0000000000000000000A", "01JGBR0000000000000000000B", "01JGBR0000000000000000000C"];
const PASSENGER = "01JGBR0000000000000000000D";
const ORIGIN = "https://a.example";
const SITE = { OAUTH_ISSUER: "https://rail.example", API_ORIGIN: "https://api.rail.example" };
const SECOND = 1000;

const app = (id: string, over: Partial<ClientStanding>): ClientStanding => ({
  clientId: ClientId.make(id),
  mode: "spa",
  status: "active",
  origins: [ORIGIN],
  ...over,
});

let [previous, current, next, stranger]: TestKey[] = [];
beforeAll(async () => {
  [previous, current, next, stranger] = await Promise.all(["v1", "v2", "v3", "v2"].map((kid) => makeKey(kid)));
});

const realCaches = globalThis.caches;
/** How long the edge was told to keep each reply. */
let kept: (string | null)[] = [];
beforeEach(() => {
  kept = [];
  const edge = { match: async () => undefined, put: async (_key: Request, reply: Response) => void kept.push(reply.headers.get("cache-control")) };
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: edge } });
});
afterEach(() => {
  setSystemTime();
  Object.defineProperty(globalThis, "caches", { configurable: true, value: realCaches });
});

const own = (what: string) => async ({ userId }: { userId: string }) => ({ ok: true, value: { what, userId } });

/** The public door over a clients Worker whose apps and keys a test can change. */
function door(settings: object = SITE) {
  const apps = [app(SPA!, {}), app(BFF!, { mode: "bff", origins: [] }), app(WAITING!, { status: "pending_contact" })];
  const held = { keys: [previous!, current!], down: false, asked: [] as string[], dayLeft: null as number | null, full: "", counted: [] as string[] };
  const day = (): Effect.Effect<QuotaBucket, HeraError> =>
    held.dayLeft === null ? Effect.succeed("ok") : Effect.fail(HeraError.rateLimited("all used", { retryAfter: held.dayLeft }));
  const fake = fakeClients(apps, () => ({ keys: held.keys.map(({ jwk }) => jwk) }) as unknown as SigningKeys, day);
  const limit = (name: string) => ({
    limit: async ({ key }: { key: string }) => {
      held.counted.push(`${name} ${key}`);
      return { success: held.full !== name };
    },
  });
  const clients = new Proxy(fake, {
    get: (target, method: keyof typeof fake) => (input: never, meta: never) => {
      held.asked.push(method);
      if (held.down) throw new Error("the clients Worker is down");
      return (target[method] as (...given: never[]) => unknown)(input, meta);
    },
  });
  const env = {
    PUBLIC_LIMIT: limit("network"),
    APP_LIMIT: limit("app"),
    TOKEN_LIMIT: limit("token"),
    ...settings,
    CLIENTS: clients,
    ACCOUNTS: { consentedAccount: own("account"), consentedTickets: own("tickets") },
    LIVE_INGEST: { fetch: async () => Response.json({ kind: "snapshot" }) },
  };
  const serve = createPublicFetch(authenticateToken);
  const ask = async (path: string, token?: string, headers: Record<string, string> = {}, method = "GET") => {
    const authorization: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    const reply = await serve(new Request(`https://api.rail.example${path}`, { method, headers: { ...authorization, "cf-connecting-ip": "203.0.113.9", ...headers } }), env as never, { waitUntil: () => undefined });
    const body = (reply.status === 204 ? {} : await reply.json()) as { code?: string; data?: unknown; fields?: unknown };
    return { status: reply.status, code: body.code, data: body.data, fields: body.fields, headers: reply.headers };
  };
  return { apps, held, ask };
}

const claims = (over: object = {}) => ({
  iss: SITE.OAUTH_ISSUER,
  aud: SITE.API_ORIGIN,
  client_id: SPA,
  sub: PASSENGER,
  scope: "live:read account:read",
  iat: nowSeconds(),
  exp: nowSeconds() + 300,
  jti: "one",
  ...over,
});
const token = (key: TestKey, over: object = {}, header: object = {}) => key.sign(claims(over), { typ: "at+jwt", ...header });
const forServer = { client_id: BFF, sub: undefined, scope: "rail:read live:read" };
const READ = "/v1/live/snapshot";

describe("an access token at the public door", () => {
  // admits: boundary-io: the token comes from outside, and each member that is not looked at is a way in.
  test("is good only as the clients Worker made it", async () => {
    const { ask } = door();
    expect((await ask(READ, await token(current!))).status).toBe(200);
    expect((await ask(READ, await token(current!, forServer))).status).toBe(200);
    const good = await token(current!);
    for (const [name, bad] of [
      ["for the site", await token(current!, { aud: SITE.OAUTH_ISSUER })],
      ["from somebody else", await token(current!, { iss: "https://evil.example" })],
      ["run out", await token(current!, { exp: nowSeconds() - 1 })],
      ["without an end", await token(current!, { exp: undefined })],
      ["another key", await token(stranger!)],
      ["another kind of token", await token(current!, {}, { typ: "JWT" })],
      ["unsigned", (await token(current!, {}, { alg: "none" })).replace(/[^.]+$/, "AA")],
      ["changed", good.replace(/\.[^.]+\./, `.${Buffer.from(JSON.stringify(claims({ scope: "tickets:read" }))).toString("base64url")}.`)],
      ["a server app with a passenger", await token(current!, { client_id: BFF })],
      ["a browser app with none", await token(current!, { sub: undefined })],
      ["nobody's app", await token(current!, { client_id: PASSENGER })],
    ] as const) {
      expect({ name, status: (await ask(READ, bad)).status }).toEqual({ name, status: 401 });
    }
    const bare = await ask(READ);
    expect(bare.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://api.rail.example/.well-known/oauth-protected-resource"');
    expect((await door({}).ask(READ, good)).status).toBe(503);
  });

  // admits: algorithmic: two keys, a held set and a waiting time decide together whether a token survives a rotation.
  test("outlives a change of signing key, and a new key works without a restart", async () => {
    const { ask, held } = door();
    for (const key of [previous!, current!]) expect((await ask(READ, await token(key))).status).toBe(200);
    expect(held.asked.filter((method) => method === "signingKeys")).toHaveLength(1);

    held.keys = [current!, next!];
    // Too soon to ask again, so a made-up key id costs nothing.
    expect((await ask(READ, await token(next!))).status).toBe(401);
    expect(held.asked.filter((method) => method === "signingKeys")).toHaveLength(1);
    setSystemTime(Date.now() + 5 * SECOND);
    expect((await ask(READ, await token(next!))).status).toBe(200);
    expect((await ask(READ, await token(previous!))).status).toBe(401);
  });

  // admits: algorithmic: how long an answer is held is the kill switch's promise, and it is clock arithmetic.
  test("stops working within 5 seconds of its app being suspended", async () => {
    const { ask, held, apps } = door();
    const good = await token(current!);
    expect((await ask(READ, good, { origin: ORIGIN })).headers.get("access-control-allow-origin")).toBe(ORIGIN);
    held.asked = [];
    expect((await ask(READ, good, { origin: ORIGIN })).status).toBe(200);
    expect(held.asked).toEqual(["spendQuota"]);

    apps[0] = app(SPA!, { status: "suspended" });
    setSystemTime(Date.now() + 5 * SECOND);
    const stopped = await ask(READ, good, { origin: ORIGIN });
    expect(stopped).toMatchObject({ status: 403, code: "client_suspended" });
    expect(stopped.headers.get("access-control-allow-origin")).toBeNull();
    expect(await ask(READ, await token(current!, { client_id: WAITING }))).toMatchObject({ status: 403, code: "contact_unverified" });

    held.down = true;
    setSystemTime(Date.now() + 5 * SECOND);
    expect((await ask(READ, good)).status).toBe(503);
  });

  // admits: algorithmic: the table of reads, the scopes and the origin are matched here and nowhere else.
  test("opens what its scopes name, from its own app's pages", async () => {
    const { ask } = door();
    const good = await token(current!);
    expect(await ask("/v1/account", good)).toMatchObject({ status: 200, data: { what: "account", userId: PASSENGER } });
    expect((await ask("/v1/account", good)).headers.get("cache-control")).toBe("private, no-store");
    expect((await ask(READ, good)).status).toBe(200);
    // Its own time, not another read's. The passenger's own data was never kept.
    expect(kept).toEqual(["public, s-maxage=3"]);
    expect(await ask("/v1/account/tickets", good)).toMatchObject({ status: 403, code: "insufficient_scope" });
    expect(await ask("/v1/stations?q=cardiff", good)).toMatchObject({ status: 403, code: "insufficient_scope" });
    const tickets = await token(current!, { scope: "tickets:read" });
    expect(await ask("/v1/account/tickets", tickets)).toMatchObject({ status: 200, data: { what: "tickets", userId: PASSENGER } });
    // A server app's token cannot name its way to a passenger's data.
    const greedy = await token(current!, { ...forServer, scope: "live:read account:read" });
    expect(await ask("/v1/account", greedy)).toMatchObject({ status: 403, code: "insufficient_scope" });
    for (const path of ["/v1/account/export", "/v1/developers", "/v1/live/stream", "/mcp", "/healthz"]) {
      expect({ path, status: (await ask(path, good)).status }).toEqual({ path, status: 404 });
    }
    // Whatever its scopes, a token buys and claims nothing.
    const buying = await token(current!, { scope: "checkout:intent" });
    for (const path of ["/v1/tickets/issue", "/v1/tickets/delay-repay"]) {
      expect(await ask(path, buying)).toMatchObject({ status: 403, code: "ceremony_required" });
      expect((await ask(path)).status).toBe(401);
    }
    expect(await ask(READ, good, { origin: "https://b.example" })).toMatchObject({ status: 403, code: "origin_not_allowed" });
    expect(await ask(READ, await token(current!, forServer), { origin: ORIGIN })).toMatchObject({ status: 403, code: "origin_not_allowed" });
  });
});

describe("the limits at the public door", () => {
  const ALLOWED = "access-control-allow-origin";
  const page = { origin: ORIGIN };

  // admits: algorithmic: which count comes first decides what a flood costs, and who is told what.
  test("count a network before anything is looked up, then the app, then its day", async () => {
    const { ask, held } = door();
    const good = await token(current!);
    expect((await ask(READ, good, page)).status).toBe(200);
    expect(held.counted).toEqual(["network public:203.0.113.9", `app ${SPA}`]);
    expect(held.asked.at(-1)).toBe("spendQuota");

    held.asked = [];
    held.full = "network";
    const flood = await ask(READ, good, { origin: "https://made-up.example" });
    expect(flood).toMatchObject({ status: 429, code: "rate_limited" });
    expect(flood.headers.get("retry-after")).toBe("60");
    expect((await ask("/v1/operator/clients/x/suspend", good, {}, "POST")).status).toBe(429);
    held.full = "token";
    expect((await ask("/oauth/token", undefined, { origin: "https://made-up.example" }, "POST")).status).toBe(429);
    expect(held.asked).toEqual([]);

    held.full = "app";
    const busy = await ask(READ, good, page);
    expect(busy).toMatchObject({ status: 429, code: "rate_limited", fields: { selfHost: expect.stringContaining("open-gbr") } });
    expect([busy.headers.get(ALLOWED), busy.headers.get("access-control-expose-headers"), busy.headers.get("retry-after")]).toEqual([ORIGIN, "retry-after", "60"]);
    expect(held.asked).not.toContain("spendQuota");

    held.full = "";
    held.dayLeft = 5000;
    const spent = await ask(READ, good, page);
    expect(spent).toMatchObject({ status: 429, code: "rate_limited", fields: { selfHost: expect.stringContaining("open-gbr") } });
    expect([spent.headers.get("retry-after"), spent.headers.get(ALLOWED)]).toEqual(["5000", ORIGIN]);
  });

  // admits: algorithmic: a preflight or a refused call that used up an app's quota would cut off the app or let others do it.
  test("charge an app for its own reads and nothing else", async () => {
    const { ask, held } = door();
    expect((await ask(READ, undefined, page, "OPTIONS")).status).toBe(204);
    expect(held.counted).toEqual(["network preflight:203.0.113.9"]);
    expect((await ask(READ, await token(stranger!))).status).toBe(401);
    expect(held.counted.filter((counted) => counted.startsWith("app"))).toEqual([]);
    const good = await token(current!);
    for (const path of ["/v1/account/tickets", "/v1/nothing", "/v1/tickets/issue"]) await ask(path, good);
    expect(held.asked).not.toContain("spendQuota");
  });

  // admits: boundary-io: an absent binding is `undefined` at run time, whatever its type says.
  test("refuse everyone when there is nothing to count with", async () => {
    const good = await token(current!);
    expect((await door({ ...SITE, PUBLIC_LIMIT: undefined }).ask(READ, good)).status).toBe(503);
    expect((await door({ ...SITE, APP_LIMIT: undefined }).ask(READ, good)).status).toBe(503);
  });
});
