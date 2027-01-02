import { describe, expect, test } from "bun:test";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import { createWebFetchHandler } from "../src/server/gateway.ts";

const SITE = "https://open-gbr.example";
const USER = "01JGBR00000000000000000000";
const BEARER = `gbr_${USER}_${"s".repeat(43)}`;
const COOKIE = `__Host-open-gbr-session=${BEARER}`;
const problem = (status: number, code: string) => Response.json({ code, status }, { status });

/** The web Worker over a gateway that gives one answer and notes what it was sent. */
function site(answer: () => Response) {
  const seen: Request[] = [];
  const GATEWAY = { fetch: async (request: Request) => (seen.push(request), answer()) } as unknown as Fetcher;
  const worker = createWebFetchHandler(() => new Response(null, { status: 404 }));
  const ask = (path: string, { origin = SITE, method = "POST", label = "Old phone", shown = USER, ...headers }: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`${SITE}${path}`, {
        method,
        headers: { ...(origin === "" ? {} : { origin }), ...(shown === "" ? {} : { [PASSENGER_HEADER]: shown }), ...headers },
        ...(method === "POST" ? { body: "{}" } : method === "PATCH" ? { body: JSON.stringify({ label }) } : {}),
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
  return [reply.status, set === "kept" ? set : set.includes("Max-Age=0") ? "dropped" : "set"];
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
        `${COOKIE}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`,
      ]);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      expect(await reply.json()).toEqual({ signedIn: true });
      // The address is what the gateway counts by. A credential the page sent is not passed on.
      expect(seen[0]!.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
      expect(seen[0]!.headers.get("authorization")).toBeNull();
      expect(seen[0]!.headers.get("cookie")).toBeNull();
      // The session that the cookie held until now is ended, or nothing would point to it.
      expect(seen.slice(1).map(({ url, headers }) => [new URL(url).pathname, headers.get("authorization")])).toEqual([
        ["/v1/auth/sign-out", `Bearer ${BEARER}`],
      ]);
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

  // admits: boundary-io: this token is a second secret in the same replies, and it tells whoever reads it that the address was signed in to here.
  test("what makes the browser known stays from scripts, goes only where a code is asked for, and goes with the account", async () => {
    const known = `1799999999999.${"a".repeat(64)}`;
    const held = `__Host-open-gbr-known=${known}`;
    const signIn = site(() => Response.json({ data: { credential: BEARER, known } }));
    const reply = await signIn.ask("/api/auth/email/verify");
    expect(reply.headers.getSetCookie()[1]).toBe(`${held}; Path=/; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax`);
    expect(await reply.json()).toEqual({ signedIn: true });
    for (const broken of [`${known}; Domain=evil.example`, `${known}0`, "", 7]) {
      const other = await site(() => Response.json({ data: { credential: BEARER, known: broken } })).ask("/api/auth/email/verify");
      expect(other.headers.getSetCookie().map((set) => set.split("=")[0])).toEqual(["__Host-open-gbr-session"]);
    }

    const { ask, seen } = site(() => Response.json({ data: {} }));
    const cookie = `${COOKIE}; ${held}`;
    for (const path of ["/api/auth/email/start", "/api/auth/email/verify", "/api/auth/sign-out"]) {
      await ask(path, { cookie, "x-open-gbr-known": "from the page" });
    }
    await ask("/api/auth/email/start", { cookie: "__Host-open-gbr-known=nonsense", "x-open-gbr-known": "from the page" });
    expect(seen.map(({ headers }) => headers.get("x-open-gbr-known"))).toEqual([known, null, null, null]);

    const dropped = async (path: string, method: string) =>
      (await site(() => Response.json({ data: {} })).ask(path, { method, cookie })).headers.getSetCookie().map((set) => set.split("=")[0]);
    expect(await dropped("/api/auth/sign-out", "POST")).toEqual(["__Host-open-gbr-session"]);
    expect(await dropped("/api/account", "DELETE")).toEqual(["__Host-open-gbr-session", "__Host-open-gbr-known"]);
  });

  // admits: algorithmic: a 401 means three different things here, and a read that touched the cookie could undo a sign-in or a sign-out it raced.
  test("changes hands only when a passenger signs in or out", async () => {
    expect(await outcome("/api/account", () => Response.json({ data: { email: null } }), "GET")).toEqual([200, "kept"]);
    expect(await outcome("/api/account", over, "GET")).toEqual([200, "kept"]);
    expect(await outcome("/api/account", () => new Response("<html>"), "GET")).toEqual([502, "kept"]);
    expect(await outcome("/api/account", outage, "GET")).toEqual([503, "kept"]);
    expect(await outcome("/api/account/passkeys/start", over)).toEqual([401, "kept"]);
    expect(await outcome("/api/account/passkeys/finish", () => problem(401, "sign_in_refused"))).toEqual([401, "kept"]);
    expect(await outcome("/api/auth/sign-out", () => Response.json({ data: { signedOut: true } }))).toEqual([200, "dropped"]);
    expect(await outcome("/api/auth/sign-out", over)).toEqual([200, "dropped"]);
    expect(await outcome("/api/auth/sign-out", outage)).toEqual([503, "kept"]);
  });

  // admits: boundary-io: the site answers on plain HTTP too, where a browser drops the cookie and has no passkeys.
  test("is asked for over HTTPS only, except on a development server", async () => {
    const worker = createWebFetchHandler(() => new Response("page"));
    const visit = async (url: string) => {
      const reply = await worker.fetch(new Request(url), {}, { waitUntil() {} });
      return reply.headers.get("location") ?? reply.status;
    };
    expect(await visit("http://open-gbr.example/account?skin=gbr")).toBe("https://open-gbr.example/account?skin=gbr");
    expect(await visit("https://open-gbr.example/account")).toBe(200);
    expect(await visit("http://192.168.0.7:3000/account")).toBe(200);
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

describe("the ticket routes", () => {
  // admits: boundary-io: a signed-out read is a refusal, not "nobody", and a session that ended must not look like an empty wallet.
  test("refuse a visitor with no session or an ended one, and pass a bearer on", async () => {
    for (const [path, method] of [
      ["/api/account/tickets", "GET"],
      ["/api/account/signers", "GET"],
      ["/api/account/tickets/import", "POST"],
    ] as const) {
      const none = site(() => Response.json({ data: [] }));
      const refused = await none.ask(path, { method });
      expect(refused.status).toBe(401);
      expect(none.seen).toEqual([]);
      expect(await outcome(path, over, method)).toEqual([401, "kept"]);
      const live = site(() => Response.json({ data: [] }));
      expect((await live.ask(path, { method, cookie: COOKIE })).status).toBe(200);
      expect(live.seen[0]!.headers.get("authorization")).toBe(`Bearer ${BEARER}`);
      expect(new URL(live.seen[0]!.url).pathname).toBe(path.replace("/api/", "/v1/"));
    }
  });
});

describe("the profile, the export and the deletion", () => {
  const exported = { exportedAt: "2027-01-04T09:00:00.000Z", railcards: [] };

  // admits: boundary-io: the cookie is the only session, so it must go exactly when the account does, and not when the gateway refused.
  test("deleting the account drops the cookie only when the gateway agreed", async () => {
    expect(await outcome("/api/account", () => Response.json({ data: { erasing: true } }), "DELETE")).toEqual([200, "dropped"]);
    expect(await outcome("/api/account", () => problem(403, "reauth_required"), "DELETE")).toEqual([403, "kept"]);
    expect(await outcome("/api/account", over, "DELETE")).toEqual([401, "kept"]);
    const { ask, seen } = site(() => Response.json({ data: { erasing: true } }));
    expect((await ask("/api/account", { method: "DELETE", origin: "https://elsewhere.example", cookie: COOKIE })).status).toBe(403);
    expect((await ask("/api/account", { method: "DELETE" })).status).toBe(401);
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: this is the passenger's copy of their data, so it must be a file of the data alone, and never cached.
  test("the export is a download of the vault's data without the gateway's envelope", async () => {
    const { ask, seen } = site(() => Response.json({ data: exported }));
    const reply = await ask("/api/account/export", { method: "GET", cookie: COOKIE });
    expect(reply.headers.get("content-disposition")).toBe('attachment; filename="open-gbr-account-export.json"');
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(await reply.text())).toEqual(exported);
    expect(new URL(seen[0]!.url).pathname).toBe("/v1/account/export");
    expect((await site(() => Response.json({})).ask("/api/account/export", { method: "GET" })).status).toBe(401);
  });

  // admits: boundary-io: a write from another site would change a passenger's saved data, and an unknown item address must not reach the gateway.
  test("saves and removes items for a session, from the site only, at known addresses only", async () => {
    const { ask, seen } = site(() => Response.json({ data: [] }));
    const put = (path: string, headers: Record<string, string>) =>
      ask(path, { method: "PUT", cookie: COOKIE, ...headers });
    expect((await put("/api/account/railcards", { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await put("/api/account/railcards", {})).status).toBe(200);
    expect((await ask("/api/account/railcards/YNG", { method: "DELETE", cookie: COOKIE })).status).toBe(200);
    expect((await ask("/api/account/commutes/0b6f1c64-3b0d-4a0e-9d57-2f6a1d6c9a11", { method: "DELETE", cookie: COOKIE })).status).toBe(200);
    expect((await ask("/api/account/passkeys/AQID-_9", { method: "DELETE", cookie: COOKIE })).status).toBe(200);
    expect((await ask("/api/account/passkeys/AQID-_9", { method: "PATCH", cookie: COOKIE })).status).toBe(200);
    expect((await ask("/api/account/passkeys/AQID-_9", { method: "PATCH", cookie: COOKIE, origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await ask("/api/account/passkeys/AQID-_9", { method: "PATCH", cookie: COOKIE, label: "x".repeat(65_536) })).status).toBe(413);
    expect((await ask("/api/account/passkeys/AQID.9", { method: "DELETE", cookie: COOKIE })).status).not.toBe(200);
    expect(await seen.at(-1)!.text()).toBe('{"label":"Old phone"}');
    expect((await ask("/api/account/railcards/yng", { method: "DELETE", cookie: COOKIE })).status).not.toBe(200);
    expect((await ask("/api/account/railcards", { method: "PATCH", cookie: COOKIE })).status).toBe(405);
    expect(seen.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
      "PUT /v1/account/railcards",
      "DELETE /v1/account/railcards/YNG",
      "DELETE /v1/account/commutes/0b6f1c64-3b0d-4a0e-9d57-2f6a1d6c9a11",
      "DELETE /v1/account/passkeys/AQID-_9",
      "PATCH /v1/account/passkeys/AQID-_9",
    ]);
  });
});

describe("the passenger a page was showing", () => {
  // admits: boundary-io: the gateway is sent only the headers copied by hand, so a name that is not copied, or not asked for, lets a write land in whichever account the cookie opens by then.
  test("is asked of every write the session opens and passed on, and of nothing else", async () => {
    const { ask, seen } = site(() => Response.json({ data: [] }));
    for (const [path, method] of [
      ["/api/account", "DELETE"],
      ["/api/account/railcards", "PUT"],
      ["/api/account/apps/01JGBR0000000000000000000A", "DELETE"],
      ["/api/account/passkeys/start", "POST"],
      ["/api/oauth/decision", "POST"],
      ["/api/developers/apps", "POST"],
      ["/api/developers/apps/01JGBR0000000000000000000A", "PUT"],
      ["/api/developers/apps/01JGBR0000000000000000000A", "DELETE"],
      ["/api/developers/apps/01JGBR0000000000000000000A/contact/start", "POST"],
      ["/api/developers/apps/01JGBR0000000000000000000A/contact/verify", "POST"],
      ["/api/developers/github/start", "POST"],
      ["/api/developers/github", "DELETE"],
      ["/api/checkout/intents/01JGBR0000000000000000000A/ceremony", "POST"],
      ["/api/checkout/intents/01JGBR0000000000000000000A/recover", "POST"],
    ] as const) {
      for (const shown of ["", "someone"]) {
        const refused = await ask(path, { method, cookie: COOKIE, shown });
        expect([path, refused.status, ((await refused.json()) as { code: string }).code]).toEqual([path, 400, "passenger_required"]);
      }
    }
    expect(seen).toEqual([]);
    expect((await ask("/api/account/railcards", { method: "PUT", cookie: COOKIE })).status).toBe(200);
    expect((await ask("/api/account/railcards", { method: "GET", cookie: COOKIE, shown: "" })).status).toBe(200);
    expect((await ask("/api/auth/sign-out", { cookie: COOKIE, shown: "" })).status).toBe(200);
    // What an app asks for is read by a POST, since it is too long for an address. It changes nothing.
    expect((await ask("/api/oauth/consent", { cookie: COOKIE, shown: "" })).status).toBe(200);
    for (const path of [
      "/api/oauth/decision",
      "/api/developers/apps",
      "/api/checkout/intents/01JGBR0000000000000000000A/ceremony",
      "/api/checkout/intents/01JGBR0000000000000000000A/recover",
    ]) {
      expect((await ask(path, { cookie: COOKIE })).status).toBe(200);
    }
    expect(seen.map(({ headers }) => headers.get(PASSENGER_HEADER))).toEqual([USER, null, null, null, USER, USER, USER, USER]);
  });
});

/** Where a builder who comes back from GitHub is sent, and what the gateway was asked. */
const trip = async (query: string, answer: () => Response, cookie = COOKIE) => {
  const { ask, seen } = site(answer);
  const reply = await ask(`/api/developers/github/callback${query}`, { method: "GET", origin: "", cookie });
  expect([reply.status, reply.headers.get("cache-control"), reply.headers.getSetCookie()]).toEqual([303, "no-store", []]);
  return { to: reply.headers.get("location"), seen };
};

describe("coming back from GitHub", () => {
  const state = "s".repeat(43);

  // admits: boundary-io: GitHub's redirect is the one session route with no Origin to check, and what it says goes into an address.
  test("hands the code on once for the session's builder, and always lands on the page", async () => {
    const good = `?code=abc&state=${state}`;
    const linked = await trip(good, () => Response.json({ data: { login: "octocat" } }));
    expect(linked.to).toBe("/developers?github=linked");
    const [sent] = linked.seen;
    expect([sent!.method, new URL(sent!.url).pathname, sent!.headers.get("authorization")]).toEqual(["POST", "/v1/developers/github/finish", `Bearer ${BEARER}`]);
    expect(await sent!.json()).toEqual({ code: "abc", state });

    for (const [query, answer, to] of [
      [good, () => problem(422, "github_refused"), "refused"],
      [good, () => problem(400, "invalid_request_body"), "refused"],
      [good, () => problem(409, "github_in_use"), "in-use"],
      [good, over, "signed-out"],
      [good, outage, "unavailable"],
      [good, () => problem(500, "//evil.example"), "unavailable"],
      ["?error=access_denied&state=x", outage, "cancelled"],
      ["", outage, "refused"],
    ] as const) {
      expect((await trip(query, answer)).to).toBe(`/developers?github=${to}`);
    }
    const nobody = await trip(good, outage, "other=1");
    expect([nobody.to, nobody.seen]).toEqual(["/developers?github=signed-out", []]);
  });
});

const packed = (query: string) => Buffer.from(query).toString("base64url");

describe("the addresses other apps' sign-in uses here", () => {
  // admits: boundary-io: what an app sends is attacker-chosen text that goes into an address, and must arrive byte for byte.
  test("carry an app's request to the consent page unread, and never leave this site", async () => {
    const { ask, seen } = site(outage);
    const long = `state=${"x".repeat(7000)}`;
    for (const [query, request] of [
      ["client_id=a&state=a+b%20c&redirect_uri=https%3A%2F%2Fapp.example", packed("client_id=a&state=a+b%20c&redirect_uri=https%3A%2F%2Fapp.example")],
      ["redirect_uri=//evil.example&a=1&a=2", packed("redirect_uri=//evil.example&a=1&a=2")],
      ["", ""],
      [long, ""],
    ] as const) {
      const reply = await ask(`/oauth/authorize?${query}`, { method: "GET" });
      expect([reply.status, reply.headers.get("location"), reply.headers.get("cache-control")]).toEqual([302, `/oauth/consent?request=${request}`, "no-store"]);
    }
    expect((await ask("/oauth/authorize")).status).toBe(405);
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: the session cookie must reach the consent routes as a bearer, and the public documents not at all.
  test("ask the gateway with the session for a consent, and without it for discovery", async () => {
    const { ask, seen } = site(() => Response.json({ data: { kind: "ask" } }));
    expect((await ask("/api/oauth/decision", { origin: "https://app.example", cookie: COOKIE })).status).toBe(403);
    expect((await ask("/api/oauth/consent")).status).toBe(401);
    expect((await ask("/api/oauth/consent", { method: "GET", cookie: COOKIE })).status).toBe(405);
    for (const [path, method] of [
      ["/api/oauth/consent", "POST"],
      ["/api/oauth/decision", "POST"],
      ["/.well-known/oauth-authorization-server", "GET"],
      ["/.well-known/openid-configuration", "GET"],
      ["/.well-known/jwks.json", "GET"],
    ] as const) {
      expect((await ask(path, { method, cookie: COOKIE })).status).toBe(200);
    }
    expect(seen.map(({ url, headers }) => [new URL(url).pathname, headers.get("authorization")])).toEqual([
      ["/v1/oauth/consent", `Bearer ${BEARER}`],
      ["/v1/oauth/decision", `Bearer ${BEARER}`],
      ["/.well-known/oauth-authorization-server", null],
      ["/.well-known/openid-configuration", null],
      ["/.well-known/jwks.json", null],
    ]);
  });
});
