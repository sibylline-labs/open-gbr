import { describe, expect, test } from "bun:test";
import { createWebFetchHandler } from "../src/server/gateway.ts";

const SITE = "https://open-gbr.example";
const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;
const COOKIE = `__Host-open-gbr-session=${BEARER}`;
const problem = (status: number, code: string) => Response.json({ code, status }, { status });

/** The web Worker over a gateway that gives one answer and notes what it was sent. */
function site(answer: () => Response) {
  const seen: Request[] = [];
  const GATEWAY = { fetch: async (request: Request) => (seen.push(request), answer()) } as unknown as Fetcher;
  const worker = createWebFetchHandler(() => new Response(null, { status: 404 }));
  const ask = (path: string, { origin = SITE, method = "POST", ...headers }: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`${SITE}${path}`, {
        method,
        headers: { ...(origin === "" ? {} : { origin }), ...headers },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      { GATEWAY },
      { waitUntil() {} },
    );
  return { ask, seen };
}

/** What a passenger with a session is answered, and what becomes of their cookie. */
const outcome = async (path: string, answer: () => Response, method = "POST") => {
  const reply = await site(answer).ask(path, { method, cookie: COOKIE });
  const [set = "kept"] = reply.headers.getSetCookie();
  return [reply.status, set === "kept" ? set : set.includes("Max-Age=0") ? "dropped" : "renewed"];
};
const over = () => problem(401, "unauthenticated");
const outage = () => problem(503, "unavailable");

describe("the session cookie", () => {
  // admits: boundary-io: the gateway's reply holds the bearer twice, at the top and under `data`, and a page that is sent either can leak it.
  test("a sign-in sets a cookie no script can read, and says nothing else", async () => {
    const signedIn = { userId: "01JGBR00000000000000000000", credential: BEARER, expiresAt: "2027-01-30T00:00:00.000Z" };
    for (const path of ["/api/auth/passkey/register/finish", "/api/auth/passkey/verify", "/api/auth/email/verify"]) {
      const { ask, seen } = site(() => Response.json({ ...signedIn, data: signedIn }));
      const reply = await ask(path, { "cf-connecting-ip": "203.0.113.9", authorization: "Bearer other", cookie: COOKIE });
      expect(reply.headers.getSetCookie()).toEqual([
        `${COOKIE}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`,
      ]);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      expect(await reply.json()).toEqual({ signedIn: true });
      // The address is what the gateway counts by. A credential the page sent is not passed on.
      expect(seen[0]!.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
      expect(seen[0]!.headers.get("authorization")).toBeNull();
      expect(seen[0]!.headers.get("cookie")).toBeNull();
    }
  });

  // admits: boundary-io: SameSite=Lax does not stop another site from signing a visitor in to its own account; only the Origin header tells.
  test("a post from another site, or from nowhere, reaches nothing", async () => {
    const { ask, seen } = site(() => Response.json({ data: {} }));
    for (const origin of ["", "null", "https://evil.example", "http://open-gbr.example"]) {
      const refused = await ask("/api/auth/passkey/verify", { origin, cookie: COOKIE });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "cross_site_request" });
    }
    expect(seen).toEqual([]);
  });

  // admits: algorithmic: a 401 means three different things here, and dropping the cookie on the wrong one signs a passenger out or strands a live session.
  test("goes when the session is over, and stays through a refusal or an outage", async () => {
    expect(await outcome("/api/account", () => Response.json({ data: { email: null } }), "GET")).toEqual([200, "renewed"]);
    expect(await outcome("/api/account", over, "GET")).toEqual([200, "dropped"]);
    expect(await outcome("/api/account", outage, "GET")).toEqual([503, "kept"]);
    expect(await outcome("/api/account/passkeys/start", over)).toEqual([401, "dropped"]);
    expect(await outcome("/api/account/passkeys/finish", () => problem(401, "sign_in_refused"))).toEqual([401, "kept"]);
    expect(await outcome("/api/auth/sign-out", () => Response.json({ data: { signedOut: true } }))).toEqual([200, "dropped"]);
    expect(await outcome("/api/auth/sign-out", over)).toEqual([200, "dropped"]);
    expect(await outcome("/api/auth/sign-out", outage)).toEqual([503, "kept"]);
  });

  // admits: boundary-io: the live routes pass every header on, so the session has to be taken out by name.
  test("is sent as a bearer to account routes and to nothing else", async () => {
    const { ask, seen } = site(() => Response.json({ data: {} }));
    await ask("/api/account", { method: "GET", cookie: `a=1; ${COOKIE}; b=2` });
    await ask("/api/live/snapshot", { method: "GET", cookie: COOKIE });
    expect(seen.map(({ headers }) => [headers.get("authorization"), headers.get("cookie")])).toEqual([
      [`Bearer ${BEARER}`, null],
      [null, null],
    ]);
    const anonymous = site(() => Response.json({ data: {} }));
    expect(await (await anonymous.ask("/api/account", { method: "GET" })).json()).toEqual({ account: null });
    expect(anonymous.seen).toEqual([]);
  });
});
