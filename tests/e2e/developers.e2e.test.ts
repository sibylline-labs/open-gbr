import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { activated, eventually, MISDIRECTED, signedIn, siteWorkers, userIdOf } from "./support/site.ts";

const ORIGIN = "https://app.example";
const OCTO = { id: 583231, login: "octocat", created_at: "2011-01-25T18:44:36Z" };

/** GitHub, as the clients Worker reaches it. Any other address is refused. */
function github(request: Request): Response | undefined {
  const { hostname, pathname } = new URL(request.url);
  if (hostname === "github.com" && pathname === "/login/oauth/access_token") return Response.json({ access_token: "ghu_e2e" });
  if (hostname === "api.github.com" && request.headers.get("authorization") === "Bearer ghu_e2e") return Response.json(OCTO);
  return undefined;
}

const boot = (secrets: Readonly<Record<string, string>> = {}): Promise<TopologyHandle> =>
  startTopology({ workers: siteWorkers({ secrets }), outboundService: github });

const spa = { mode: "spa", name: "Cheap Trains", contactEmail: "ops@app.example", origins: [ORIGIN], redirectUris: [`${ORIGIN}/cb`] };

const bff = (keys: readonly object[]) => ({ mode: "bff", name: "Server", contactEmail: "ops@app.example", auth: { kind: "jwk", keys } });
async function newKey(kid: string) {
  const { publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { x, y } = await crypto.subtle.exportKey("jwk", publicKey);
  return { kty: "EC", crv: "P-256", x, y, kid };
}

/** What the public door says to a browser at `origin` before it sends a request. */
const preflight = async (topology: TopologyHandle, origin: string) => {
  const reply = await topology.route("open-gbr-gateway", "/v1/stations", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "GET" },
  });
  return reply.headers.get("access-control-allow-origin");
};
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
    // A page that still shows the stranger, in a browser where the builder has signed in since.
    const shown = await userIdOf(stranger);
    expect(await ask("/api/developers/apps", spa, "POST", shown)).toMatchObject(MISDIRECTED);
    expect(await ask(`/api/developers/apps/${clientId}`, undefined, "DELETE", shown)).toMatchObject(MISDIRECTED);
    expect((await ask("/api/developers")).body.data.apps).toMatchObject([{ clientId, status: "active" }]);

    const moved = await ask(`/api/developers/apps/${clientId}`, { ...spa, contactEmail: "new@app.example" }, "PUT");
    expect(moved.body.data.status).toBe("pending_contact");
    await eventually(() => preflight(topology, ORIGIN), null);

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
