import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";

const SITE = "http://localhost:3000";
const PEPPER = "open-gbr-e2e-otp-pepper-0123456789";
const ORIGIN = "https://app.example";
const OCTO = { id: 583231, login: "octocat", created_at: "2011-01-25T18:44:36Z" };

/** GitHub, as the clients Worker reaches it. Any other address is refused. */
function github(request: Request): Response | undefined {
  const { hostname, pathname } = new URL(request.url);
  if (hostname === "github.com" && pathname === "/login/oauth/access_token") return Response.json({ access_token: "ghu_e2e" });
  if (hostname === "api.github.com" && request.headers.get("authorization") === "Bearer ghu_e2e") return Response.json(OCTO);
  return undefined;
}

const boot = (secrets: Readonly<Record<string, string>> = {}): Promise<TopologyHandle> => {
  const local = { HERA_LOCAL_WORKERD: "1", PASSKEY_ORIGIN: SITE, ACCOUNTS_ALLOW_DEV_OTP: "true" };
  return startTopology({
    workers: [
      { appDir: "apps/web" },
      { appDir: "apps/gateway", secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b" } },
      { appDir: "apps/accounts", vars: { ...local, PASSKEY_RP_ID: "localhost" }, secrets: { OTP_PEPPER: PEPPER } },
      { appDir: "apps/clients", vars: local, secrets: { OTP_PEPPER: PEPPER, ...secrets } },
    ],
    outboundService: github,
  });
};

/** A signed-in browser on the site. It follows no redirect. */
async function signedIn(topology: TopologyHandle, email: string) {
  let cookie = "";
  const origin = new URL(topology.url).origin;
  const ask = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: "manual",
      headers: { origin, "content-type": "application/json", cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const [set] = response.headers.getSetCookie();
    if (set !== undefined) cookie = set.split(";")[0]!;
    const text = await response.text();
    return { status: response.status, to: response.headers.get("location"), body: (text === "" ? null : JSON.parse(text)) as any };
  };
  const { devCode } = (await ask("/api/auth/email/start", { email })).body.data;
  expect((await ask("/api/auth/email/verify", { email, code: devCode })).status).toBe(200);
  return ask;
}
type Ask = Awaited<ReturnType<typeof signedIn>>;

const spa = { mode: "spa", name: "Cheap Trains", contactEmail: "ops@app.example", origins: [ORIGIN], redirectUris: [`${ORIGIN}/cb`] };

const bff = (keys: readonly object[]) => ({ mode: "bff", name: "Server", contactEmail: "ops@app.example", auth: { kind: "jwk", keys } });
async function newKey(kid: string) {
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { x, y } = await crypto.subtle.exportKey("jwk", publicKey);
  return { kty: "EC", crv: "P-256", x, y, kid };
}

/** Registers an app and confirms its contact address. */
async function activated(ask: Ask, details: unknown): Promise<string> {
  const { clientId, status } = (await ask("/api/developers/apps", details)).body.data;
  expect(status).toBe("pending_contact");
  const contact = `/api/developers/apps/${clientId}/contact`;
  const { devCode } = (await ask(`${contact}/start`, {})).body.data;
  const active = await ask(`${contact}/verify`, { code: devCode });
  expect(active.body.data).toMatchObject({ clientId, status: "active" });
  expect(await ask(`${contact}/verify`, { code: devCode })).toMatchObject({ status: 422, body: { code: "contact_refused" } });
  return clientId;
}

/** What the public door says to a browser at `origin` before it sends a request. */
const preflight = async (topology: TopologyHandle, origin: string) => {
  const reply = await topology.route("open-gbr-gateway", "/v1/stations", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" },
  });
  return reply.headers.get("access-control-allow-origin");
};
async function eventually(read: () => Promise<string | boolean | null>, wanted: string | boolean): Promise<void> {
  for (let tries = 0; tries < 100 && (await read()) !== wanted; tries += 1) await Bun.sleep(50);
  expect(await read()).toBe(wanted);
}

/** Every value the registry's object for `name` holds. */
const held = async (topology: TopologyHandle, name: string): Promise<string> =>
  JSON.stringify(
    await (await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-clients", "ClientRegistryDO", { name })).exec("SELECT * FROM app"),
  );

describe("builders in workerd, without GitHub", () => {
  let topology: TopologyHandle;
  beforeAll(async () => {
    topology = await boot();
  });
  afterAll(() => topology.dispose());

  // admits: integration: five Workers, a cookie, an alarm and the public door's own CORS answer, from sign-in to a retired id.
  test("a browser app is registered, confirmed, answered across origins, and erased", async () => {
    const ask = await signedIn(topology, "ada@example.com");
    expect((await ask("/api/developers")).body.data).toEqual({ github: { required: false, linked: null }, apps: [] });
    expect((await ask("/api/developers/apps", { ...spa, origins: ["https://*.example"] })).status).toBe(400);
    expect(await preflight(topology, ORIGIN)).toBeNull();
    const clientId = await activated(ask, spa);
    await eventually(() => preflight(topology, ORIGIN), ORIGIN);
    expect(await preflight(topology, "https://app.example.evil.example")).toBeNull();

    const stranger = await signedIn(topology, "bob@example.com");
    expect(await stranger(`/api/developers/apps/${clientId}`, undefined, "DELETE")).toMatchObject({ status: 404 });

    const moved = await ask(`/api/developers/apps/${clientId}`, { ...spa, contactEmail: "new@app.example" }, "PUT");
    expect(moved.body.data.status).toBe("pending_contact");
    expect(await preflight(topology, ORIGIN)).toBeNull();

    expect((await ask(`/api/developers/apps/${clientId}`, undefined, "DELETE")).body.data).toEqual({ deleted: true });
    expect((await ask("/api/developers")).body.data.apps).toEqual([]);
    const left = await held(topology, `client:${clientId}`);
    expect(left).toContain("deleted_retired");
    for (const secret of ["app.example", "Cheap"]) expect(left).not.toContain(secret);
  });

  // admits: integration: workerd's own WebCrypto judges the key, and account deletion crosses three Workers and a job.
  test("a server app keeps two keys while it rotates, and goes with its builder's account", async () => {
    const ask = await signedIn(topology, "grace@example.com");
    const [old, next] = [await newKey("old"), await newKey("next")];
    expect(await ask("/api/developers/apps", bff([{ ...old, x: "A".repeat(43) }]))).toMatchObject({ status: 422, body: { code: "key_refused" } });
    const clientId = await activated(ask, bff([old]));
    for (const keys of [[old, next], [next]]) {
      const { data } = (await ask(`/api/developers/apps/${clientId}`, bff(keys), "PUT")).body;
      expect(data).toMatchObject({ status: "active", details: { auth: { keys } } });
    }
    const oidc = { kind: "oidc", jwksUri: "https://idp.example/jwks", issuer: "https://idp.example", subject: "team:app:production" };
    await activated(ask, { ...bff([]), auth: oidc });

    expect((await ask("/api/account", undefined, "DELETE")).body).toEqual({ erasing: true });
    await eventually(async () => (await held(topology, `client:${clientId}`)).includes("deleted_retired"), true);
  });
});

// admits: integration: the setting changes what four Workers allow, and GitHub's redirect comes back through the web Worker.
test("where GitHub is set up, no app is registered without an account linked there", async () => {
  const topology = await boot({ GITHUB_OAUTH_CLIENT_ID: "Iv1.e2e", GITHUB_OAUTH_CLIENT_SECRET: "e2e-only-secret" });
  try {
    const ask = await signedIn(topology, "ada@example.com");
    expect(await ask("/api/developers/apps", spa)).toMatchObject({ status: 403, body: { code: "github_required" } });
    const { authorizeUrl } = (await ask("/api/developers/github/start", {})).body.data;
    const state = new URL(authorizeUrl).searchParams.get("state");
    const callback = `/api/developers/github/callback?code=good&state=${state}`;
    const stranger = await signedIn(topology, "bob@example.com");
    expect(await stranger(callback)).toMatchObject({ status: 303, to: "/developers?github=refused" });
    expect(await ask(callback)).toMatchObject({ status: 303, to: "/developers?github=linked" });
    expect(await ask(callback)).toMatchObject({ status: 303, to: "/developers?github=refused" });
    expect((await ask("/api/developers")).body.data.github).toEqual({ required: true, linked: { login: "octocat", createdAt: OCTO.created_at } });
    await activated(ask, spa);
  } finally {
    await topology.dispose();
  }
});
