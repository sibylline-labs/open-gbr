import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type SoftPasskey, softPasskey } from "../../apps/accounts/test/support/passkey.ts";
import { makeKey } from "../../apps/clients/test/support/keys.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { serviceDriver } from "./support/drivers.ts";
import { activated, agreedToken, type Ask, MISDIRECTED, signedIn, siteWorkers, userIdOf } from "./support/site.ts";

const ISSUER = "https://rail.example";
const API = "https://api.rail.example";
const ORIGIN = "https://cheap-trains.example";
const BOUGHT = `${ORIGIN}/bought?ref=1`;
const SITE = { origin: "http://localhost:3000", rpId: "localhost" };
const INTENTS = "/v1/checkout/intents";
const OPERATOR = "operator";
const LEDGER = "org:org_01JGBR00000000000000000000";
const spa = { mode: "spa", name: "Cheap Trains", contactEmail: "ops@app.example", origins: [ORIGIN], redirectUris: [BOUGHT] };
const TRIP = { kind: "ticket", redirectUri: BOUGHT, from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "09:00" };

/** Adds a passkey to the account that is signed in. */
async function enrolled(ask: Ask): Promise<SoftPasskey> {
  const passkey = await softPasskey(SITE);
  const { challenge } = (await ask("/api/account/passkeys/start", {})).body.data;
  expect((await ask("/api/account/passkeys/finish", await passkey.register(challenge))).status).toBe(200);
  return passkey;
}

/** The Mandate that the ceremony page asks a passkey for. */
const terms = (intentId: string, scope: string) => {
  const now = Math.floor(Date.now() / 1000);
  const principal = { _tag: "member" as const, member_id: "open_gbr_passenger" };
  return { request_id: intentId, iat: now - 30, exp: now + 600, max_depth: 0, max_uses: 1, scopes: [scope], principal };
};
const ticketScope = (maxPence: number) => `mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=${maxPence}`;

const view = async (ask: Ask, intentId: string) => ask(`/api/checkout/intents/${intentId}`);
const approve = (ask: Ask, intentId: string, mandate: unknown, shown?: string) => ask(`/api/checkout/intents/${intentId}/ceremony`, { mandate }, "POST", shown);
const told = ({ status, body }: { status: number; body: any }) => [status, body.code ?? "ok"];

describe("buying through another app, in workerd", () => {
  let topology: TopologyHandle;
  let [ada, eve]: Ask[] = [];
  let [adas, eves]: SoftPasskey[] = [];
  let clientId: string;
  let token: string;

  beforeAll(async () => {
    const key = await makeKey("v1");
    topology = await startTopology({
      workers: [
        ...siteWorkers({
          vars: { OAUTH_ISSUER: ISSUER, API_ORIGIN: API, PASSKEY_RP_ID: SITE.rpId, PASSKEY_ORIGIN: SITE.origin },
          secrets: { OAUTH_JWT_SIGNING_KEY: `v1:${key.pkcs8}` },
        }),
        { appDir: "apps/journey" },
        { appDir: "apps/darwin-ingest", secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
        { appDir: "apps/tis", vars: { HERA_LOCAL_WORKERD: "1" }, secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
      ],
      drivers: [serviceDriver(OPERATOR, { worker: "open-gbr-clients", exportName: "ClientsEntrypoint" })],
    });
    [ada, eve] = [await signedIn(topology, "ada@example.com"), await signedIn(topology, "eve@example.com")];
    [adas, eves] = [await enrolled(ada), await enrolled(eve)];
    clientId = await activated(ada, spa);
    token = await agreedToken(topology, ada, { clientId, redirectUri: BOUGHT, scope: "rail:read checkout:intent" });
  });
  afterAll(() => topology.dispose());

  const post = async (path: string, body: unknown, bearer = token) => {
    const headers = { authorization: `Bearer ${bearer}`, origin: ORIGIN, "content-type": "application/json" };
    const reply = await topology.route("open-gbr-gateway", path, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: reply.status, headers: reply.headers, body: (await reply.json()) as any };
  };
  const opened = async (body: object = TRIP) => {
    const { status, body: reply } = await post(INTENTS, body);
    expect(status).toBe(201);
    return reply.data as { intentId: string; ceremonyUrl: string; maxPence: number };
  };
  const ledger = async (): Promise<number> => {
    const storage = await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-tis", "TisLedger", { name: LEDGER });
    return (await storage.exec("SELECT utn FROM tis_tickets")).length;
  };

  // admits: integration: eight Workers and four objects, from an app's token to a ticket in a vault, which no single Worker's test joins up.
  test("a passenger approves the gateway's price with a passkey, once, and goes back with a ticket", async () => {
    const { intentId, ceremonyUrl, maxPence } = await opened({ ...TRIP, farePence: 800, maxPence: 800, price: 8 });
    expect([ceremonyUrl, maxPence]).toEqual([`${ISSUER}/ceremony?intent=${intentId}`, 11_200]);
    const asked = (await view(ada!, intentId)).body.data;
    expect(asked).toMatchObject({ kind: "ask", name: "Cheap Trains", returnsTo: ORIGIN, maxPence, order: { from: "PAD", to: "CDF", departs: "09:18" } });
    const fares = asked.order.legs.map(({ farePence }: { farePence: number }) => farePence);
    expect([fares.length, fares.reduce((sum: number, fare: number) => sum + fare)]).toEqual([2, maxPence]);

    const mandate = await adas!.prove(terms(intentId, ticketScope(maxPence)));
    const answers = await Promise.all([1, 2, 3].map(() => approve(ada!, intentId, mandate)));
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409, 409]);
    const { utn, saved, ticket } = answers.find(({ status }) => status === 200)!.body.data;
    expect([saved, ticket.barcode233.length, ticket.farePence]).toEqual([true, 233, maxPence]);
    expect(told(await approve(ada!, intentId, mandate))).toEqual([409, "intent_used"]);
    expect(await ledger()).toBe(1);

    const [held] = (await ada!("/api/account/tickets")).body.data;
    expect([held.utn, held.barcode233]).toEqual([utn, ticket.barcode233]);
    const inspected = JSON.parse(held.meta);
    expect(inspected.watermark).toContain("NOT VALID");
    const { status, to } = await ada!(`/ceremony/return?intent=${intentId}`);
    expect([status, to]).toEqual([302, `${BOUGHT}&intent=${intentId}&utn=${utn}`]);
    // Nobody else is told where it leads.
    expect((await eve!(`/ceremony/return?intent=${intentId}`)).to).toBe(`/ceremony?intent=${intentId}`);
  });

  // admits: integration: each refusal has to hold on the built Workers, whose settings and keys a unit test makes up.
  test("nobody else, and no other site, can approve it", async () => {
    const before = await ledger();
    const { intentId, maxPence } = await opened();
    expect(told(await view(eve!, intentId))).toEqual([404, "intent_not_found"]);
    expect(told(await approve(eve!, intentId, await eves!.prove(terms(intentId, ticketScope(maxPence)))))).toEqual([404, "intent_not_found"]);
    // A good proof from a page that shows somebody else spends nothing.
    const proof = await adas!.prove(terms(intentId, ticketScope(maxPence)));
    expect(await approve(ada!, intentId, proof, await userIdOf(eve!))).toMatchObject(MISDIRECTED);
    expect((await view(ada!, intentId)).body.data.kind).toBe("ask");
    expect((await ada!(`/ceremony/return?intent=${intentId}`)).to).toBe(`/ceremony?intent=${intentId}`);

    for (const make of [
      (id: string, fare: number) => adas!.prove(terms(id, ticketScope(fare)), { origin: ORIGIN, rpId: SITE.rpId }),
      (id: string, fare: number) => adas!.prove(terms(id, ticketScope(fare)), { origin: ORIGIN, rpId: "cheap-trains.example" }),
      (id: string, fare: number) => eves!.prove(terms(id, ticketScope(fare))),
      (id: string) => adas!.prove(terms(id, ticketScope(800))),
    ]) {
      const next = await opened();
      expect((await approve(ada!, next.intentId, await make(next.intentId, next.maxPence))).status).toBe(403);
      // It was spent before the proof was looked at.
      const good = await adas!.prove(terms(next.intentId, ticketScope(next.maxPence)));
      expect(told(await approve(ada!, next.intentId, good))).toEqual([409, "intent_used"]);
    }
    expect(await ledger()).toBe(before);
  });

  // admits: integration: the door, the scopes and the app's own list are in three Workers.
  test("an app opens a purchase only with the scope for it and an address it registered, and issues nothing itself", async () => {
    for (const redirectUri of ["https://evil.example/bought", `${ORIGIN}/bought`]) {
      expect(told(await post(INTENTS, { ...TRIP, redirectUri }))).toEqual([422, "redirect_not_registered"]);
    }
    expect(told(await post(INTENTS, { ...TRIP, redirectUri: "javascript:alert(1)" }))[0]).toBe(400);
    const reading = await agreedToken(topology, ada!, { clientId, redirectUri: BOUGHT, scope: "rail:read tickets:read" });
    expect(told(await post(INTENTS, TRIP, reading))).toEqual([403, "insufficient_scope"]);
    expect((await post(INTENTS, TRIP, "no.such.token")).status).toBe(401);
    const { headers } = await topology.route("open-gbr-gateway", INTENTS, { method: "OPTIONS", headers: { origin: ORIGIN } });
    expect([headers.get("access-control-allow-origin"), headers.get("access-control-allow-methods")]).toEqual([ORIGIN, "POST"]);

    const mandate = await adas!.prove(terms("req_direct", ticketScope(20_000)));
    for (const path of ["/v1/tickets/issue", "/v1/tickets/delay-repay", "/v1/tickets/refund", "/v1/tickets/refund/quote", "/v1/tickets/change", "/v1/tickets/change/quote"]) {
      for (const proof of [undefined, mandate]) {
        expect(told(await post(path, { ...TRIP, mandate: proof }))).toEqual([403, "ceremony_required"]);
      }
    }
    // The page's own routes are not on the public door.
    const { intentId } = await opened();
    expect((await post(`${INTENTS}/${intentId}/ceremony`, { mandate })).status).toBe(404);

    await topology.route(OPERATOR, "/", { method: "POST", body: JSON.stringify({ method: "suspendApp", args: [{ clientId }] }) });
    expect((await view(ada!, intentId)).body.data).toEqual({ kind: "closed", reason: "app_not_active", back: null });
    expect(told(await approve(ada!, intentId, mandate))).toEqual([409, "app_not_active"]);
    await topology.route(OPERATOR, "/", { method: "POST", body: JSON.stringify({ method: "reinstateApp", args: [{ clientId }] }) });
  });

  // admits: integration: how late a train is comes from Darwin and what it pays from the ledger, neither of which an app or a page is asked.
  test("a Delay Repay claim goes the same way", async () => {
    const [ticket] = (await ada!("/api/account/tickets")).body.data;
    const board = (await ada!("/api/stations/PAD/departures?to=CDF&rows=20")).body;
    const late = (board.data ?? board).services.filter(({ delay }: any) => (delay?.minutes ?? 0) >= 15);
    const [{ serviceId, delay }] = late;
    const claim = { kind: "delay_repay", redirectUri: BOUGHT, barcode233: ticket.barcode233, from: "PAD", to: "CDF", leg: "outward", serviceId };
    const { intentId, maxPence } = await opened({ ...claim, delayMinutes: 600 });
    const { order } = (await view(ada!, intentId)).body.data;
    expect(order).toMatchObject({ kind: "delay_repay", utn: ticket.utn, delayMinutes: delay.minutes });
    expect(order).not.toHaveProperty("barcode233");
    const mandate = await adas!.prove(terms(intentId, `mandate:rail:delay_repay?max_pence=${maxPence}&ticket_utn=${ticket.utn}`));
    const paid = await approve(ada!, intentId, mandate);
    expect(paid).toMatchObject({ status: 200, body: { data: { kind: "delay_repay", utn: ticket.utn, eligible: true, duplicate: false } } });
    expect((await ada!(`/ceremony/return?intent=${intentId}`)).to).toBe(`${BOUGHT}&intent=${intentId}&utn=${ticket.utn}`);
  });
});
