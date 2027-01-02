import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeKey, nowSeconds, read, s256, type TestKey } from "../../apps/clients/test/support/keys.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { serviceDriver } from "./support/drivers.ts";
import { activated, type Ask, eventually, MISDIRECTED, newcomer, signedIn, siteWorkers } from "./support/site.ts";

const ISSUER = "https://rail.example";
const API = "https://api.rail.example";
const ORIGIN = "https://app.example";
const CALLBACK = `${ORIGIN}/cb`;
const PLATFORM = { kind: "oidc", jwksUri: "https://idp.example/keys", issuer: "https://idp.example", subject: "team:app:production" };
const VERIFIER = "a-verifier-long-enough-for-rfc-7636-0123456789";
const ASSERTION = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const SEARCH = "/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=09:00&limit=1";
const OPERATOR = "operator";

const contact = { contactEmail: "ops@app.example" };
const spa = { mode: "spa", name: "Cheap Trains", ...contact, origins: [ORIGIN], redirectUris: [CALLBACK] };
const bff = (auth: object) => ({ mode: "bff", name: "Server", ...contact, auth });

type Form = Readonly<Record<string, string>>;
interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly body: any;
}

/** What a refusal says, in RFC 6749's words or this API's. */
const told = ({ status, body }: Reply) => [status, body.error ?? body.code ?? "ok"];
const signed = (key: TestKey, clientId: string, over: object = {}) =>
  key.sign({ iss: clientId, sub: clientId, aud: ISSUER, exp: nowSeconds() + 60, jti: crypto.randomUUID(), ...over });

describe("signing in to apps, in workerd", () => {
  let topology: TopologyHandle;
  let ada: Ask;
  let [previous, current, platform, stranger]: TestKey[] = [];

  beforeAll(async () => {
    [previous, current, stranger, platform] = await Promise.all([makeKey("v1"), makeKey("v2"), makeKey("v3"), makeKey("p1", "RS256")]);
    topology = await startTopology({
      workers: [
        ...siteWorkers({
          vars: { OAUTH_ISSUER: ISSUER, API_ORIGIN: API },
          secrets: { OAUTH_JWT_SIGNING_KEY: `v1:${previous!.pkcs8},v2:${current!.pkcs8}` },
        }),
        { appDir: "apps/journey" },
      ],
      drivers: [serviceDriver(OPERATOR, { worker: "open-gbr-clients", exportName: "ClientsEntrypoint" })],
      outboundService: (request) => (request.url === PLATFORM.jwksUri ? Response.json({ keys: [platform!.jwk] }) : undefined),
    });
    ada = await signedIn(topology, "ada@example.com");
  });
  afterAll(() => topology.dispose());

  const api = async (path: string, init: RequestInit = {}): Promise<Reply> => {
    const reply = await topology.route("open-gbr-gateway", path, { ...init, headers: { ...newcomer(), ...(init.headers as Form) } });
    return { status: reply.status, headers: reply.headers, body: await reply.json() };
  };
  const token = (form: Form, origin?: string) =>
    api("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...(origin === undefined ? {} : { origin }) },
      body: new URLSearchParams(form).toString(),
    });
  const get = (path: string, bearer: string, origin?: string) =>
    api(path, { headers: { authorization: `Bearer ${bearer}`, ...(origin === undefined ? {} : { origin }) } });
  const present = (jwt: string, over: Form = {}) =>
    token({ grant_type: "client_credentials", client_assertion_type: ASSERTION, client_assertion: jwt, ...over });

  /** What `/oauth/authorize` sends the browser on with. */
  const authorize = async (clientId: string, over: Form = {}): Promise<string> => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: await s256(VERIFIER),
      code_challenge_method: "S256",
      scope: "rail:read account:read",
      state: "a+b",
      ...over,
    });
    const { status, to } = await ada(`/oauth/authorize?${query}`);
    expect([status, to?.split("=")[0]]).toEqual([302, "/oauth/consent?request"]);
    return new URL(to!, ISSUER).searchParams.get("request")!;
  };
  const allow = async (clientId: string, over: Form = {}): Promise<string> => {
    const { to } = (await ada("/api/oauth/decision", { request: await authorize(clientId, over), allow: true })).body.data;
    const back = new URL(to);
    expect([back.origin + back.pathname, back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual([CALLBACK, "a+b", ISSUER]);
    return back.searchParams.get("code")!;
  };
  const redeem = (clientId: string, code: string, over: Form = {}, origin: string | undefined = ORIGIN) =>
    token({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: VERIFIER, redirect_uri: CALLBACK, ...over }, origin);
  /** The tokens of a passenger who has just agreed to the app. */
  const held = async (clientId: string) => (await redeem(clientId, await allow(clientId))).body;
  const refresh = (clientId: string, refresh_token: string) =>
    token({ grant_type: "refresh_token", client_id: clientId, refresh_token }, ORIGIN);

  // admits: integration: seven Workers and three objects, from a browser's redirect to a journey, which no single Worker's test joins up.
  test("a browser app is agreed to, and reads journeys for its passenger", async () => {
    const clientId = await activated(ada, spa);
    const asked = await ada("/api/oauth/consent", { request: await authorize(clientId) });
    expect(asked.body.data).toEqual({ kind: "ask", name: "Cheap Trains", returnsTo: ORIGIN, scopes: ["rail:read", "account:read"] });
    // A page that still shows another passenger answers for nobody.
    const answer = { request: await authorize(clientId), allow: true };
    expect(await ada("/api/oauth/decision", answer, "POST", "01JGBR0000000000000000000B")).toMatchObject(MISDIRECTED);
    const first = await redeem(clientId, await allow(clientId));
    expect(first).toMatchObject({ status: 200, body: { token_type: "Bearer", expires_in: 300, scope: "rail:read account:read" } });
    expect([first.headers.get("cache-control"), first.headers.get("access-control-allow-origin")]).toEqual(["no-store", ORIGIN]);

    const { access_token, refresh_token } = first.body;
    const found = await get(SEARCH, access_token, ORIGIN);
    expect([found.status, found.headers.get("access-control-allow-origin")]).toEqual([200, ORIGIN]);
    expect(found.body.data.journeys).toHaveLength(1);
    expect((await get("/v1/account", access_token, ORIGIN)).body.data).toEqual({ userId: read(access_token).sub, email: "ada@example.com" });
    expect(told(await get("/v1/account/tickets", access_token, ORIGIN))[0]).toBe(403);
    expect(told(await get(SEARCH, access_token, "https://elsewhere.example"))).toEqual([403, "origin_not_allowed"]);
    expect((await get(SEARCH, (await refresh(clientId, refresh_token)).body.access_token, ORIGIN)).status).toBe(200);
  });

  // admits: integration: WebCrypto in workerd and the object's own storage decide these, and a race needs both.
  test("a server app proves itself with its key, once for each assertion, and reads journeys", async () => {
    const key = await makeKey("one");
    const clientId = await activated(ada, bff({ kind: "jwk", keys: [key.jwk] }));
    const once = await signed(key, clientId);
    const reply = await present(once);
    expect(reply).toMatchObject({ status: 200, body: { scope: "rail:read live:read" } });
    expect(reply.body).not.toHaveProperty("refresh_token");
    const found = await get(SEARCH, reply.body.access_token);
    expect([found.status, found.body.data.journeys.length]).toEqual([200, 1]);

    expect(told(await present(once))).toEqual([401, "invalid_client"]);
    const raced = await signed(key, clientId);
    expect((await Promise.all([present(raced), present(raced), present(raced)])).map(({ status }) => status).toSorted()).toEqual([200, 401, 401]);
    expect(told(await present(await signed(key, clientId, { aud: API })))).toEqual([401, "invalid_client"]);
    expect(told(await present(await signed(key, clientId), { scope: "account:read" }))).toEqual([400, "invalid_scope"]);
    expect((await get("/v1/account", reply.body.access_token)).status).toBe(403);
    // A server's token is no use to a page.
    expect((await get(SEARCH, reply.body.access_token, ORIGIN)).status).toBe(403);
  });

  // admits: integration: the platform's keys are fetched by the built Worker, out through workerd's own network.
  test("a server app proves itself with its platform's token, and reads journeys", async () => {
    const clientId = await activated(ada, bff(PLATFORM));
    const claims = { iss: PLATFORM.issuer, sub: PLATFORM.subject, aud: ISSUER, exp: nowSeconds() + 3600 };
    const reply = await present(await platform!.sign(claims), { client_id: clientId });
    expect(reply.status).toBe(200);
    expect((await get(SEARCH, reply.body.access_token)).status).toBe(200);
    for (const wrong of [{ aud: API }, { sub: "team:other:production" }]) {
      expect(told(await present(await platform!.sign({ ...claims, ...wrong }), { client_id: clientId }))).toEqual([401, "invalid_client"]);
    }
  });

  // admits: integration: two requests at once meet only in the real object, and a copied token has to end what its owner holds.
  test("a code or refresh token that is used twice ends the grant", async () => {
    const clientId = await activated(ada, spa);
    const code = await allow(clientId);
    const redeemed = await Promise.all([redeem(clientId, code), redeem(clientId, code)]);
    expect(redeemed.map(({ status }) => status).toSorted()).toEqual([200, 400]);
    const won = redeemed.find(({ status }) => status === 200)!;
    expect(told(await refresh(clientId, won.body.refresh_token))).toEqual([400, "invalid_grant"]);

    const first = (await redeem(clientId, await allow(clientId))).body.refresh_token;
    const second = (await refresh(clientId, first)).body.refresh_token;
    expect(told(await refresh(clientId, first))).toEqual([400, "invalid_grant"]);
    expect(told(await refresh(clientId, second))).toEqual([400, "invalid_grant"]);
  });

  // admits: integration: the refusals have to survive the page, the form and the gateway, each of which reads the request again.
  test("a request without S256, or from a page that is not the app's, gets no token", async () => {
    const clientId = await activated(ada, spa);
    const plain = await authorize(clientId, { code_challenge: VERIFIER, code_challenge_method: "plain" });
    const { kind, reason, back } = (await ada("/api/oauth/consent", { request: plain })).body.data;
    expect([kind, reason, new URL(back).searchParams.get("error")]).toEqual(["refused", "not_supported", "invalid_request"]);
    expect(await ada("/api/oauth/decision", { request: plain, allow: true })).toMatchObject({ status: 422, body: { code: "consent_refused" } });

    const code = await allow(clientId);
    expect(told(await redeem(clientId, code, {}, "https://app.example.evil.example"))).toEqual([400, "invalid_request"]);
    expect(told(await redeem(clientId, code, { code_verifier: await s256(VERIFIER) }))).toEqual([400, "invalid_grant"]);
    expect((await redeem(clientId, code)).status).toBe(200);
  });

  // admits: integration: the built gateway checks tokens against keys it fetched from another Worker, and serves what a library will read.
  test("the key before the current one still verifies, and an unknown one does not", async () => {
    const key = await makeKey("one");
    const clientId = await activated(ada, bff({ kind: "jwk", keys: [key.jwk] }));
    const issued = (await present(await signed(key, clientId))).body.access_token;
    expect(JSON.parse(Buffer.from(issued.split(".")[0], "base64url").toString())).toEqual({ alg: "ES256", kid: "v2", typ: "at+jwt" });
    const typ = { typ: "at+jwt" };
    expect((await get(SEARCH, await previous!.sign(read(issued), typ))).status).toBe(200);
    for (const bad of [
      await stranger!.sign(read(issued), typ),
      await stranger!.sign(read(issued), { ...typ, kid: "v2" }),
      await current!.sign({ ...read(issued), aud: ISSUER }, typ),
      await current!.sign(read(issued), { typ: "JWT" }),
    ]) {
      const refused = await get(SEARCH, bad);
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toContain(`resource_metadata="${API}/.well-known/oauth-protected-resource"`);
    }

    const metadata = (await api("/.well-known/oauth-authorization-server")).body;
    expect(metadata).toMatchObject({ issuer: ISSUER, token_endpoint: `${API}/oauth/token`, code_challenge_methods_supported: ["S256"] });
    expect((await ada("/.well-known/oauth-authorization-server")).body).toEqual(metadata);
    expect((await ada("/.well-known/openid-configuration")).body).toMatchObject({ ...metadata, subject_types_supported: ["public"] });
    expect((await api("/.well-known/oauth-protected-resource")).body).toMatchObject({ resource: API, authorization_servers: [ISSUER] });
    const { keys } = (await api("/.well-known/jwks.json")).body;
    expect(keys.map(({ kid }: { kid: string }) => kid)).toEqual(["v1", "v2"]);
    expect(JSON.stringify(keys)).not.toContain('"d"');
  });

  // admits: integration: the answer the gateway remembers is per isolate, so only the built Worker shows how long a suspended app lives on.
  test("a suspended app is refused within 5 seconds, and a deleted one loses its grants", async () => {
    const clientId = await activated(ada, spa);
    const { access_token, refresh_token } = (await redeem(clientId, await allow(clientId))).body;
    const journeys = async () => (await get(SEARCH, access_token, ORIGIN)).status;
    expect(await journeys()).toBe(200);
    const operate = (method: string) => topology.route(OPERATOR, "/", { method: "POST", body: JSON.stringify({ method, args: [{ clientId }] }) });
    await operate("suspendApp");
    const since = Date.now();
    await eventually(journeys, 403);
    expect(Date.now() - since).toBeLessThan(5000);
    expect(told(await refresh(clientId, refresh_token))).toEqual([400, "invalid_grant"]);
    await operate("reinstateApp");
    await eventually(journeys, 200);

    expect((await ada(`/api/developers/apps/${clientId}`, undefined, "DELETE")).status).toBe(200);
    expect(told(await refresh(clientId, refresh_token))).toEqual([401, "invalid_client"]);
    await eventually(journeys, 401);
    const grants = await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-clients", "OAuthGrantsDO", { name: `user:${read(access_token).sub}` });
    await eventually(async () => JSON.stringify(await grants.exec("SELECT * FROM grants")).includes(clientId), false);
  });

  // admits: integration: revoking joins the site, the gateway and the passenger's grant object, and only a real exchange shows the grant gone.
  test("a passenger sees the apps they let in, and revoking one ends its sign-in", async () => {
    const [kept, dropped] = [await activated(ada, spa), await activated(ada, spa)];
    const [first, second] = [await held(kept), await held(dropped)];
    const listed = async () => (await ada("/api/account/apps")).body.data.apps as Record<string, unknown>[];
    const ids = async () => (await listed()).map(({ clientId }) => clientId);
    expect((await listed()).find(({ clientId }) => clientId === dropped)).toEqual({
      clientId: dropped,
      name: "Cheap Trains",
      origins: [ORIGIN],
      scopes: ["rail:read", "account:read"],
      grantedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    // An app's token opens neither the list nor the revoke.
    expect((await get("/v1/account/apps", first.access_token, ORIGIN)).status).toBe(404);
    const revoked = await api(`/v1/account/apps/${kept}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${first.access_token}`, origin: ORIGIN },
    });
    expect(revoked.status).toBe(404);

    expect((await ada(`/api/account/apps/${dropped}`, undefined, "DELETE")).status).toBe(200);
    expect(told(await refresh(dropped, second.refresh_token))).toEqual([400, "invalid_grant"]);
    expect(await ids()).not.toContain(dropped);
    expect(await ids()).toContain(kept);
    expect((await refresh(kept, first.refresh_token)).status).toBe(200);
  });
});
