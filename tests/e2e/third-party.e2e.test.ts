/**
 * Somebody else's app against all eight Workers: a page in Chrome on an origin of its own, and a server beside it. Both know
 * the API's address and their `client_id`, and read the rest from the API's own documents.
 */
import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import { makeKey, type TestKey } from "../../apps/clients/test/support/keys.ts";
import { DICTIONARIES } from "../../apps/web/src/lib/i18n.ts";
import { addDevice, dismissBackfill, launchBrowser } from "../../apps/web/test/browser.ts";
import { freePort, startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { SEARCH, servePage, serveServer } from "./support/cheap-trains.ts";
import { activated, eventually, newcomer, OPERATOR_TOKEN, signedIn, siteWorkers } from "./support/site.ts";

const { READS } = await import("../../apps/gateway/src/reads.ts");
const en = DICTIONARIES["en-GB"];
const [sitePort, apiPort, pagePort, serverPort, strangerPort] = [freePort(), freePort(), freePort(), freePort(), freePort()];
const at = (port: number) => `http://localhost:${port}`;
const [SITE, API, PAGE, SERVER, STRANGER] = [at(sitePort), at(apiPort), at(pagePort), at(serverPort), at(strangerPort)];
const CONTACT = "ops@cheap-trains.example";
const BUILDER = "builder@cheap-trains.example";
const LEDGER = "org:org_01JGBR00000000000000000000";

const browser = await launchBrowser();

describe.skipIf(browser === null)("somebody else's app, in Chrome and on a server", () => {
  let topology: TopologyHandle;
  let page: Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>>;
  let key: TestKey;
  const apps = { page: "", server: "" };
  const open: { stop: () => unknown }[] = [];
  /** What went over the wire that no log may repeat. */
  const secrets = new Set<string>([CONTACT, BUILDER, OPERATOR_TOKEN]);
  const keep = (text: string) => {
    for (const [, held] of text.matchAll(/"(?:access_token|refresh_token|barcode233|devCode)":"([^"]+)"/g)) secrets.add(held!);
  };

  beforeAll(async () => {
    const signing = await makeKey("v1");
    key = await makeKey("server-key");
    const vars = { OAUTH_ISSUER: SITE, API_ORIGIN: API, PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: SITE, CLIENTS_ALLOW_LOOPBACK: "true" };
    topology = await startTopology({
      port: sitePort,
      workers: [
        ...siteWorkers({ vars, secrets: { OAUTH_JWT_SIGNING_KEY: `v1:${signing.pkcs8}` } }).map((worker) =>
          worker.appDir === "apps/accounts" ? { ...worker, vars: { ...worker.vars, PASSKEY_ORIGIN: SITE } } : worker,
        ),
        { appDir: "apps/journey" },
        { appDir: "apps/darwin-ingest", secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
        { appDir: "apps/live-ingest" },
        { appDir: "apps/tis", vars: { HERA_LOCAL_WORKERD: "1" }, secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
      ],
    });
    // The public door on an address of its own, as `api.` is.
    const api = async (request: Request) => {
      const { pathname, search } = new URL(request.url);
      const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (bearer !== undefined) secrets.add(bearer);
      const body = request.method === "POST" ? await request.text() : undefined;
      for (const [name, value] of new URLSearchParams(body)) if (["code", "code_verifier", "client_assertion"].includes(name)) secrets.add(value);
      const headers = { ...Object.fromEntries(request.headers), ...newcomer() };
      const reply = await topology.route("open-gbr-gateway", `${pathname}${search}`, { method: request.method, headers, ...(body === undefined ? {} : { body }) });
      const text = await reply.text();
      keep(text);
      const sent = new Headers(reply.headers);
      for (const name of ["content-encoding", "content-length", "transfer-encoding"]) sent.delete(name);
      return new Response(text === "" ? null : text, { status: reply.status, headers: sent });
    };
    open.push(
      Bun.serve({ port: apiPort, hostname: "localhost", idleTimeout: 30, fetch: api }),
      servePage(pagePort, () => ({ api: API, clientId: apps.page })),
      servePage(strangerPort, () => ({ api: API, clientId: apps.page })),
      serveServer(serverPort, () => ({ api: API, clientId: apps.server, sign: key.sign })),
    );

    const builder = await signedIn(topology, BUILDER);
    const about = { name: "Cheap Trains", contactEmail: CONTACT };
    apps.page = await activated(builder, { mode: "spa", ...about, origins: [PAGE], redirectUris: [`${PAGE}/`] });
    apps.server = await activated(builder, { mode: "bff", ...about, auth: { kind: "jwk", keys: [key.jwk] } });

    const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
    await dismissBackfill(context);
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    await addDevice(context, page);
    await page.goto(`${SITE}/account`, { waitUntil: "networkidle" });
    await page.getByRole("main").getByRole("button", { name: en["account.create"], exact: true }).click();
    await page.getByRole("main").getByRole("heading", { name: en["account.signedIn"], exact: true }).waitFor();
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    for (const server of open) server.stop();
    await topology?.dispose();
  }, 60_000);

  const shown = async (id: string) => (await page.locator(`#${id}`).textContent()) ?? "";
  const press = async (id: string) => page.locator(`#${id}`).click();
  const ready = () => page.locator("#ready", { hasText: "yes" }).waitFor();
  /** Presses Search and says how it went. */
  const search = async () => {
    await press("search");
    await page.waitForFunction(() => !["", "asking"].includes(document.getElementById("status")!.textContent!));
    return shown("status");
  };
  const signIn = async () => {
    await page.goto(PAGE);
    await ready();
    await press("sign-in");
    await page.waitForURL(`${SITE}/oauth/consent**`);
    await page.getByRole("main").getByRole("button", { name: en["consent.allow"], exact: true }).click();
    await page.waitForURL(`${PAGE}/**`);
    await page.locator("#scope", { hasText: "rail:read" }).waitFor();
    await ready();
  };
  const latest = () => [...secrets].findLast((held) => held.split(".").length === 3)!;
  const operate = async (action: string) => {
    const reply = await fetch(`${API}/v1/operator/clients/${apps.page}/${action}`, { method: "POST", headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } });
    expect(reply.status).toBe(200);
  };

  // admits: integration: only a real browser decides whether a page may read a reply, and only the whole stack sells a ticket.
  test("a visitor signs in on this site, searches on theirs, and buys at our price with their own passkey", async () => {
    await signIn();
    expect([await search(), await shown("trains")]).toEqual(["200", "2"]);

    await press("buy");
    await page.waitForURL(`${SITE}/ceremony**`);
    await page.getByRole("main").getByText("£112.00", { exact: true }).first().waitFor();
    await page.getByRole("main").getByRole("button", { name: en["ceremony.approve"], exact: true }).click();
    await page.waitForURL(`${PAGE}/**`);
    await ready();
    const utn = await shown("bought");
    const ledger = await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-tis", "TisLedger", { name: LEDGER });
    expect((await ledger.exec("SELECT utn FROM tis_tickets")).map((row) => (row as { utn: string }).utn)).toEqual([utn]);
  }, 60_000);

  // admits: integration: the page's origin, its token and the reply's headers meet only in a browser that enforces them.
  test("a page on another origin gets nothing, even with the first page's token", async () => {
    await signIn();
    await search();
    const token = latest();
    await page.goto(STRANGER);
    const outcome = await page.evaluate(
      ([url, bearer]) => fetch(url!, { headers: { authorization: `Bearer ${bearer}` } }).then(({ status }) => String(status), () => "blocked"),
      [`${API}${SEARCH}`, token],
    );
    expect(outcome).toBe("blocked");
  }, 60_000);

  // admits: integration: a server app has no browser, no passenger and no page, and takes the other way in.
  test("a server signs in for itself and passes on trains", async () => {
    const reply = await fetch(`${SERVER}${SEARCH}`);
    const { data } = (await reply.json()) as { data: { journeys: unknown[] } };
    expect([reply.status, data.journeys.length]).toEqual([200, 2]);
    expect((await fetch(`${SERVER}/v1/account`)).status).toBe(403);
  }, 60_000);

  // admits: integration: a document is right only if the running API answers as it says, on every path and with nothing left out.
  test("the API answers as its own document says", async () => {
    const reply = await fetch(`${API}/openapi.json`);
    const document = (await reply.json()) as { openapi: string; servers: unknown; paths: Record<string, Record<string, { responses: object }>> };
    expect([reply.status, document.openapi, document.servers]).toEqual([200, "3.1.0", [{ url: API }]]);
    expect(await (await fetch(`${SITE}/openapi.json`)).json()).toEqual(document);
    const text = JSON.stringify(document);
    for (const [ref] of text.matchAll(/#\/components\/schemas\/\w+/g)) expect(text).toContain(`"${ref.split("/").at(-1)}":{`);
    // A schema that says nothing is one the generator could not read.
    expect(text).not.toContain(":{}");

    await signIn();
    await search();
    const token = latest();
    const snapshot = async () => {
      const live = await fetch(`${API}/v1/live/snapshot`, { headers: { authorization: `Bearer ${token}` } });
      return (await live.json()) as { trains: { id: string; berths?: unknown }[] };
    };
    // The feed fills the snapshot after the topology is up, so the first read can hold no train yet.
    await eventually(async () => (await snapshot()).trains.length > 0, true);
    const { trains } = await snapshot();
    const asked: Record<string, string> = {
      "/v1/stations": "/v1/stations?q=lon",
      "/v1/fares": "/v1/fares?from=PAD&to=CDF&date=2027-01-12&railcard=YNG",
      "/v1/journeys/search": "/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&returnDate=2027-01-13&adults=2&children=1&railcards=YNG",
      "/v1/stations/{crs}/departures": "/v1/stations/PAD/departures?to=CDF&rows=5",
      "/v1/live/snapshot": "/v1/live/snapshot",
      "/v1/live/areas/{areaId}": "/v1/live/areas/D1",
      "/v1/live/trains/{id}": `/v1/live/trains/${encodeURIComponent(trains[0]!.id)}`,
      "/v1/account/tickets": "/v1/account/tickets",
      "/v1/account": "/v1/account",
    };
    expect(Object.keys(document.paths).toSorted()).toEqual([...Object.keys(asked), "/v1/checkout/intents"].toSorted());
    const got: Record<string, number> = {};
    for (const { path, scope, reply: schema } of READS) {
      const documented = path.replace(/:(\w+)/g, "{$1}");
      const bare = await fetch(`${API}${asked[documented]}`);
      expect([path, bare.status]).toEqual([path, 401]);
      await bare.body?.cancel();
      const answer = await fetch(`${API}${asked[documented]}`, { headers: { authorization: `Bearer ${token}` } });
      expect(Object.keys(document.paths[documented]!.get!.responses)).toContain(String(answer.status));
      got[path] = answer.status;
      if (scope === "account:read") {
        await answer.body?.cancel();
        continue;
      }
      const body = (await answer.json()) as Record<string, unknown>;
      // The document says that these are here twice.
      if (body.ok === true) for (const member of Object.keys(body.data as object)) delete body[member];
      if (answer.status === 200) Schema.decodeUnknownSync(schema as Schema.Codec<unknown>, { onExcessProperty: "error" })(body);
    }
    // The visitor did not agree to this one.
    expect(got).toEqual({ ...Object.fromEntries(READS.map(({ path }) => [path, 200])), "/v1/account": 403 });
  }, 60_000);

  // admits: integration: an agent follows every address in these, and one that leads nowhere stops it.
  test("every address in the guides leads somewhere", async () => {
    for (const [document, type] of [[`${API}/llms.txt`, "text/plain"], [`${SITE}/llms.txt`, "text/plain"], [`${SITE}/developers/setup.md`, "text/markdown"], [`${API}/developers/setup.md`, "text/markdown"]] as const) {
      const reply = await fetch(document);
      expect([reply.status, reply.headers.get("content-type")?.split(";")[0]]).toEqual([200, type]);
      const text = await reply.text();
      expect(text).not.toMatch(/undefined|\[object/);
      const addresses = new Set([...text.matchAll(/http:\/\/localhost:\d+[^\s)`,]*/g)].map(([address]) => address.replace(/[.:]$/, "")));
      expect(addresses.size).toBeGreaterThan(3);
      for (const address of addresses) {
        const probe = await fetch(address, { redirect: "manual" });
        const { status } = probe;
        await probe.body?.cancel();
        // The API's own root serves nothing without a token, and the token endpoint wants a POST.
        expect([address, status]).toEqual([address, address === API ? 401 : address.endsWith("/oauth/token") ? 405 : address.endsWith("/oauth/authorize") ? 302 : 200]);
      }
    }
  }, 60_000);

  // admits: integration: whether the page can read why it was refused is up to the browser.
  test("a page that has used up its day is told when to come back and where to go, and this site goes on", async () => {
    await signIn();
    const app = await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-clients", "ClientRegistryDO", { name: `client:${apps.page}` });
    await app.exec("UPDATE quota SET used = 10000 WHERE kind = 'read'");
    expect(await search()).toBe("429");
    expect(Number(await shown("retry"))).toBeGreaterThan(0);
    expect(await shown("way-out")).toContain("github.com/sibylline-labs/open-gbr");
    expect([(await fetch(`${SITE}/api/stations?q=cardiff`)).status, (await fetch(`${SERVER}${SEARCH}`)).status]).toEqual([200, 200]);
    await app.exec("UPDATE quota SET used = 0 WHERE kind = 'read'");
    expect(await search()).toBe("200");
  }, 60_000);

  // admits: integration: the operator, the page's browser and the app's own object each have a part in this.
  test("a page whose app is suspended goes dark, and comes back", async () => {
    await signIn();
    expect(await search()).toBe("200");
    await operate("suspend");
    expect(await search()).toBe("blocked");
    const said = await fetch(`${API}${SEARCH}`, { headers: { authorization: `Bearer ${latest()}` } });
    expect([said.status, ((await said.json()) as { code: string }).code]).toEqual([403, "client_suspended"]);
    await operate("reinstate");
    // Its origin is listed again by a job.
    await eventually(search, "200");
  }, 60_000);

  // admits: integration: the lines are written by eight Workers and three libraries, so only all of them together show what is in them.
  test("no log line repeats an email address, a token, a code or a barcode", async () => {
    const events = await topology.waitForTail((seen) => JSON.stringify(seen).includes("client.reinstated@1"));
    const lines = JSON.stringify(events);
    for (const event of ["client.registered@1", "client.activated@1", "client.suspended@1", "gateway.governed_call", "gateway.checkout_opened"]) expect(lines).toContain(event);
    for (const id of [apps.page, apps.server]) expect(lines).toContain(id);
    expect(secrets.size).toBeGreaterThan(12);
    expect([...secrets].filter((held) => held.length > 6).filter((held) => lines.includes(held))).toEqual([]);
  }, 60_000);
});
