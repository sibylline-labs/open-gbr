import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { makeKey, nowSeconds, type TestKey } from "../../apps/clients/test/support/keys.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { activated, agreedToken, type Ask, eventually, newcomer, OPERATOR_TOKEN, signedIn, siteWorkers } from "./support/site.ts";

const ISSUER = "https://rail.example";
const API = "https://api.rail.example";
const ORIGIN = "https://app.example";
const BACK = `${ORIGIN}/cb`;
const STATIONS = "/v1/stations?q=cardiff&limit=1";
const ALLOWED = "access-control-allow-origin";
const contact = { contactEmail: "ops@app.example" };
const spa = { mode: "spa", name: "Cheap Trains", ...contact, origins: [ORIGIN], redirectUris: [BACK] };
const TRIP = { kind: "ticket", redirectUri: BACK, from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "09:00" };

/** Seconds from now until the daily counts start again. */
const toMidnight = () => 86_400 - (nowSeconds() % 86_400);

describe("quotas and the operator, in workerd", () => {
  let topology: TopologyHandle;
  let ada: Ask;
  let key: TestKey;

  beforeAll(async () => {
    const signing = await makeKey("v1");
    key = await makeKey("one");
    topology = await startTopology({
      workers: [
        ...siteWorkers({ vars: { OAUTH_ISSUER: ISSUER, API_ORIGIN: API }, secrets: { OAUTH_JWT_SIGNING_KEY: `v1:${signing.pkcs8}` } }),
        { appDir: "apps/journey" },
      ],
    });
    ada = await signedIn(topology, "ada@example.com");
  });
  afterAll(() => topology.dispose());

  const api = async (path: string, { headers, ...init }: RequestInit = {}) => {
    const reply = await topology.route("open-gbr-gateway", path, { ...init, headers: { ...newcomer(), ...(headers as Record<string, string>) } });
    const text = await reply.text();
    return { status: reply.status, headers: reply.headers, body: (text === "" ? null : JSON.parse(text)) as any };
  };
  const told = ({ status, body }: Awaited<ReturnType<typeof api>>) => [status, body.code ?? "ok"];
  const read = (bearer: string, path = STATIONS, headers: Record<string, string> = {}) =>
    api(path, { headers: { authorization: `Bearer ${bearer}`, ...headers } });
  const operate = (clientId: string, action: string, bearer: string | null = OPERATOR_TOKEN) =>
    api(`/v1/operator/clients/${clientId}/${action}`, { method: "POST", headers: bearer === null ? {} : { authorization: `Bearer ${bearer}` } });
  const site = async () => (await ada("/api/stations?q=cardiff")).status;

  const serverApp = async () => {
    const clientId = await activated(ada, { mode: "bff", name: "Server", ...contact, auth: { kind: "jwk", keys: [key.jwk] } });
    const assertion = await key.sign({ iss: clientId, sub: clientId, aud: ISSUER, exp: nowSeconds() + 60, jti: crypto.randomUUID() });
    const { body } = await api("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: assertion }).toString(),
    });
    return { clientId, token: body.access_token as string };
  };
  const browserApp = async (scope: string, origin = ORIGIN) => {
    const redirectUri = `${origin}/cb`;
    const clientId = await activated(ada, { ...spa, origins: [origin], redirectUris: [redirectUri] });
    return { clientId, token: await agreedToken(topology, ada, { clientId, redirectUri, scope }) };
  };
  /** Puts an app near the end of its day. A test cannot make ten thousand reads. */
  const used = async (clientId: string, kind: string, count: number) => {
    const storage = await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-clients", "ClientRegistryDO", { name: `client:${clientId}` });
    await storage.exec(`INSERT OR REPLACE INTO quota (kind, day, used) VALUES ('${kind}', ${Math.floor(Date.now() / 86_400_000)}, ${count})`);
  };

  // admits: integration: the binding's own counting is Cloudflare's, and only the built Workers show that it stops one app alone.
  test("an app that asks too much in a minute is stopped, and nobody else is", async () => {
    const [busy, quiet] = [await serverApp(), await serverApp()];
    let served = 0;
    let last = await read(busy.token);
    // A minute may end half way, and then starts again.
    for (; last.status === 200 && served < 125; served += 1) last = await read(busy.token);
    expect(served).toBeGreaterThanOrEqual(60);
    expect(told(last)).toEqual([429, "rate_limited"]);
    expect(last.headers.get("content-type")).toContain("application/problem+json");
    expect(last.headers.get("retry-after")).toBe("60");
    expect(last.body.fields.selfHost).toContain("github.com/sibylline-labs/open-gbr");
    expect([(await read(quiet.token)).status, await site()]).toEqual([200, 200]);
  });

  // admits: integration: the last read of a day is asked for twice at once, which only the real object decides.
  test("an app's day ends exactly, for reads and for purchases, and nobody else's does", async () => {
    const [popular, quiet] = [await browserApp("rail:read checkout:intent"), await serverApp()];
    await used(popular.clientId, "read", 9_999);
    const before = toMidnight();
    const both = await Promise.all([read(popular.token), read(popular.token)]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([200, 429]);
    const over = both.find(({ status }) => status === 429)!;
    const left = Number(over.headers.get("retry-after"));
    // The wait is counted to midnight at some moment between asking and now, however long that took.
    expect(left).toBeLessThanOrEqual(before);
    expect(left).toBeGreaterThanOrEqual(toMidnight());
    expect(over.body.fields.selfHost).toContain("github.com/sibylline-labs/open-gbr");

    const buy = () => api("/v1/checkout/intents", { method: "POST", headers: { authorization: `Bearer ${popular.token}`, "content-type": "application/json" }, body: JSON.stringify(TRIP) });
    expect((await buy()).status).toBe(201);
    await used(popular.clientId, "checkout", 200);
    expect(told(await buy())).toEqual([429, "rate_limited"]);
    expect([(await read(quiet.token)).status, await site()]).toEqual([200, 200]);
  });

  // admits: integration: the caller's address reaches the count through the runtime's own header.
  test("a network that floods is stopped before its token is looked at, and another network is not", async () => {
    const from = { "cf-connecting-ip": "203.0.113.7" };
    let served = 0;
    let last = await api("/v1/nothing", { headers: from });
    for (; last.status === 401 && served < 245; served += 1) last = await api("/v1/nothing", { headers: from });
    expect(served).toBeGreaterThanOrEqual(120);
    expect(told(last)).toEqual([429, "rate_limited"]);
    expect((await api("/v1/nothing")).status).toBe(401);
  });

  // admits: integration: the switch is thrown in one Worker and felt in another, on each way in that an app has.
  test("an operator stops an app at once, lets it back and erases it, and an app can do none of that", async () => {
    const HERE = "https://switch.example";
    const [app, other] = [await browserApp("rail:read", HERE), await browserApp("rail:read", HERE)];
    const preflight = async () => (await api("/v1/stations", { method: "OPTIONS", headers: { origin: HERE } })).headers.get(ALLOWED);
    // An origin stands while any active app has it, so the second app goes first.
    expect((await operate(other.clientId, "purge")).body.data).toEqual({ clientId: other.clientId, status: "deleted_retired" });
    expect([(await read(app.token, STATIONS, { origin: HERE })).headers.get(ALLOWED), await preflight()]).toEqual([HERE, HERE]);

    for (const action of ["suspend", "reinstate", "purge"]) {
      expect(told(await operate(app.clientId, action, app.token))).toEqual([403, "operator_only"]);
      expect(told(await operate(app.clientId, action, null))).toEqual([401, "operator_token_needed"]);
    }
    expect(told(await operate(app.clientId, "suspend", `${OPERATOR_TOKEN}x`))).toEqual([403, "operator_only"]);
    expect((await read(app.token)).status).toBe(200);

    expect((await operate(app.clientId, "suspend")).body.data).toEqual({ clientId: app.clientId, status: "suspended" });
    const stopped = await read(app.token, STATIONS, { origin: HERE });
    expect([...told(stopped), stopped.headers.get(ALLOWED), await preflight()]).toEqual([403, "client_suspended", null, null]);
    await operate(app.clientId, "reinstate");
    expect((await read(app.token)).status).toBe(200);
    // Its origin is listed again by a job.
    await eventually(preflight, HERE);

    await operate(app.clientId, "purge");
    expect(told(await read(app.token))).toEqual([401, "invalid_client"]);
    expect((await operate(app.clientId, "purge")).body.data.status).toBe("deleted_retired");
    expect(told(await operate(app.clientId, "reinstate"))).toEqual([404, "no_such_app"]);
    for (const id of ["01JGBR0000000000000000000Z", "nonsense"]) expect(told(await operate(id, "suspend"))).toEqual([404, "no_such_app"]);
    const { apps } = (await ada("/api/developers")).body.data;
    expect(apps.map(({ clientId }: { clientId: string }) => clientId)).not.toContain(app.clientId);
  });
});
