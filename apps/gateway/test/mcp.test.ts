import "@sibylline-labs/hera/testing/bun-preload";
import type { HeraRateLimitBinding } from "@sibylline-labs/hera";
import { describe, expect, test } from "bun:test";
import { computeProofChainDigest } from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import {
  RSPS3001_BARCODE_LENGTH,
  tamperBase26PayloadChar,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  pence,
  orderPickupSecret,
} from "@open-gbr/rail-core";
import { createRailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import type { TisBinding, TisEnv } from "../../tis/src/index.ts";
import type { JourneyBinding } from "../src/index.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
const { makeTestSignerTisPortsLayer, OPEN_GBR_DEFAULT_ORG_ID, TisEntrypoint, TisLedger } = await import("../../tis/src/index.ts");
const { buildDelayRepayScope, buildRailTicketScope, createGatewayFetch, MCP_PROTOCOL_VERSION } = await import("../src/index.ts");

const TEST_SIGNING_KEY = "test-gateway-session-signing-key-32bytes-min";
const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const FIXED_NOW = 1_767_000_000;

function makeRealTis() {
  const doHarness = HeraTest.makeTestTenantDoHarness(TisLedger, {
    orgId: OPEN_GBR_DEFAULT_ORG_ID,
    env: { TIS_ATTESTATION_KEY: "test-tis-attestation-key" } as unknown as TisEnv,
  });
  const fakeNs = {
    jurisdiction() {
      return this;
    },
    idFromName(name: string) {
      return name as unknown as DurableObjectId;
    },
    get() {
      return doHarness.instance as unknown as DurableObjectStub<InstanceType<typeof TisLedger>>;
    },
  } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;

  const realEntrypoint = Reflect.construct(TisEntrypoint, [
    {},
    { TIS_ATTESTATION_KEY: "test-tis-attestation-key", TisLedger: fakeNs },
  ]) as InstanceType<typeof TisEntrypoint>;

  let issueCallCount = 0;
  const tis: TisBinding = {
    issue(orgId, request, meta) {
      issueCallCount += 1;
      return realEntrypoint.issue(orgId, request, meta);
    },
    delayRepay(orgId, request, meta) {
      return realEntrypoint.delayRepay(orgId, request, meta);
    },
    exportNightlyLennon(orgId, request, meta) {
      return realEntrypoint.exportNightlyLennon(orgId, request, meta);
    },
    change: (...args) => realEntrypoint.change(...args),
    refund: (...args) => realEntrypoint.refund(...args),
    ticketRecord: (...args) => realEntrypoint.ticketRecord(...args),
    quoteChange: (...args) => realEntrypoint.quoteChange(...args),
    quoteRefund: (...args) => realEntrypoint.quoteRefund(...args),
    orderStatus: (...args) => realEntrypoint.orderStatus(...args),
    collectOrder: (...args) => realEntrypoint.collectOrder(...args),
    recoveryQueue: (...args) => realEntrypoint.recoveryQueue(...args),
    resolveOrder: (...args) => realEntrypoint.resolveOrder(...args),
    requestAssist: (...args) => realEntrypoint.requestAssist(...args),
    readAssist: (...args) => realEntrypoint.readAssist(...args),
    amendAssist: (...args) => realEntrypoint.amendAssist(...args),
    cancelAssist: (...args) => realEntrypoint.cancelAssist(...args),
    fulfilEticket(request, meta) {
      return realEntrypoint.fulfilEticket(request, meta);
    },
    verifyEticket(barcode233, meta) {
      return realEntrypoint.verifyEticket(barcode233, meta);
    },
  };

  return {
    tis,
    ledger: doHarness.instance,
    alarm: (after: `${number} seconds`) => doHarness.triggerAlarm(after),
    get issueCalls() {
      return issueCallCount;
    },
  };
}

function makeEnv(tis: TisBinding, journey?: JourneyBinding) {
  return {
    SESSION_SIGNING_KEY: TEST_SIGNING_KEY,
    TIS_ATTESTATION_KEY: "test-tis-attestation-key",
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    JOURNEY: journey ?? (Reflect.construct(JourneyEntrypoint, [{}, {}]) as JourneyBinding),
    TIS: tis,
    ORDER_LIMIT: { limit: async () => ({ success: true }) } as HeraRateLimitBinding,
  };
}

async function rpc(
  fetchGateway: ReturnType<typeof createGatewayFetch>,
  env: ReturnType<typeof makeEnv>,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const response = await fetchGateway(
    new Request("https://gateway.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
    }),
    env,
  );
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: text.length > 0 && (response.headers.get("content-type") ?? "").includes("json")
      ? (JSON.parse(text) as any)
      : null,
  };
}

describe("gateway Streamable HTTP MCP server (/mcp)", () => {
  // admits: boundary-io: verifies MCP 2025-03-26 Streamable HTTP lifecycle, headers, 405 GET, 204 DELETE, SSE framing, and tool catalog.
  test("handles initialize, notifications, ping, tools/list, SSE framing, GET 405, and DELETE 204", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });

    const init = await rpc(fetchGateway, env, {
      id: 1,
      method: "initialize",
      params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: "test-agent", version: "1.0.0" } },
    });
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    expect(init.body.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.body.result.serverInfo.name).toBe("open-gbr-gateway");

    const notif = await rpc(
      fetchGateway,
      env,
      { method: "notifications/initialized" },
      { "mcp-session-id": sessionId! },
    );
    expect(notif.status).toBe(202);
    expect(notif.text).toBe("");

    const ping = await rpc(fetchGateway, env, { id: 2, method: "ping" }, { "mcp-session-id": sessionId! });
    expect(ping.status).toBe(200);
    expect(ping.body.result).toEqual({});

    const list = await rpc(
      fetchGateway,
      env,
      { id: 3, method: "tools/list" },
      { "mcp-session-id": sessionId! },
    );
    expect(list.status).toBe(200);
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).toEqual([
      "rail_search_split_tickets",
      "rail_live_departures",
      "rail_book_with_mandate",
      "rail_inspect_eticket",
      "rail_check_delay_repay",
      "rail_search_stations",
      "rail_get_fares",
      "rail_live_trains",
      "rail_live_train_detail",
      "rail_live_signals",
      "rail_check_order_status",
      "rail_claim_delay_repay",
      "rail_quote_refund",
      "rail_refund_ticket",
      "rail_quote_change",
      "rail_change_ticket",
      "rail_request_assist",
      "rail_get_assist_status",
    ]);

    const resources = await rpc(
      fetchGateway,
      env,
      { id: 5, method: "resources/list" },
      { "mcp-session-id": sessionId! },
    );
    expect(resources.body.result.resources.map((r: any) => r.uri)).toEqual([
      "open-gbr://live/health",
      "open-gbr://railcards",
      "open-gbr://capabilities",
    ]);
    expect(init.body.result.capabilities.resources).toEqual({ listChanged: false, subscribe: false });

    const sse = await rpc(
      fetchGateway,
      env,
      { id: 4, method: "ping" },
      { accept: "text/event-stream", "mcp-session-id": sessionId! },
    );
    expect(sse.status).toBe(200);
    expect(sse.headers.get("content-type")).toContain("text/event-stream");
    expect(sse.text).toContain('event: message\ndata: {"jsonrpc":"2.0","id":4,"result":{}}\n\n');

    const getRes = await fetchGateway(new Request("https://gateway.test/mcp", { method: "GET" }), env);
    expect(getRes.status).toBe(405);

    const delRes = await fetchGateway(new Request("https://gateway.test/mcp", { method: "DELETE" }), env);
    expect(delRes.status).toBe(204);
  });

  // admits: integration: verifies rail_search_split_tickets routes through real env.JOURNEY (RSPS5045/5046/5047) and fails closed if JOURNEY is unbound.
  test("rail_search_split_tickets queries real JourneyEntrypoint for £0-fee splits on GWML and ECML", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });

    const padCdfPeak = await rpc(fetchGateway, env, {
      id: 10,
      method: "tools/call",
      params: {
        name: "rail_search_split_tickets",
        arguments: { from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "08:00", limit: 2 },
      },
    });
    expect(padCdfPeak.status).toBe(200);
    const gwml = padCdfPeak.body.result.structuredContent;
    expect(padCdfPeak.body.result.isError).toBe(false);
    expect(gwml.source).toBe("open-gbr-journey");
    expect(gwml.isSplit).toBe(true);
    expect(gwml.splitStations).toEqual(["SWI"]);
    expect(gwml.totalPence).toBe(11200);
    expect(gwml.throughPence).toBe(14950);
    expect(gwml.savingsPence).toBe(3750);
    expect(gwml.savingsDisplay).toBe("£37.50");
    expect(gwml.bookingFeePence).toBe(0);
    expect(gwml.legs).toHaveLength(2);

    const kgxEdb = await rpc(fetchGateway, env, {
      id: 11,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "KGX", to: "EDB", date: "2027-01-12" } },
    });
    expect(kgxEdb.status).toBe(200);
    const ecml = kgxEdb.body.result.structuredContent;
    expect(ecml.source).toBe("open-gbr-journey");
    expect(ecml.isSplit).toBe(true);
    expect(ecml.splitStations).toEqual(["PBO"]);
    expect(ecml.totalPence).toBe(19200);
    expect(ecml.throughPence).toBe(20480);
    expect(ecml.savingsPence).toBe(1280);
    expect(ecml.bookingFeePence).toBe(0);

    // Unbound JOURNEY must fail closed (isError=true, 503 journey_unavailable), never fall back to local data.
    const unboundEnv = { ...env, JOURNEY: undefined as unknown as JourneyBinding };
    const unbound = await rpc(fetchGateway, unboundEnv, {
      id: 12,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "PAD", to: "CDF" } },
    });
    expect(unbound.status).toBe(200);
    expect(unbound.body.result.isError).toBe(true);
    expect(unbound.body.result.structuredContent.error.status).toBe(503);
  });

  // admits: integration: an agent books with what the search returns, so a search for a city has to come back with real stations through both Workers.
  test("a search for a city answers with the stations of its cheapest journey, and a booking refuses a city", async () => {
    const env = makeEnv(makeRealTis().tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      rpc(fetchGateway, env, { id, method: "tools/call", params: { name, arguments: args } });
    const found = (await call(13, "rail_search_split_tickets", { from: "GRP:GLASGOW", to: "GRP:LONDON", date: "2027-01-12" })).body.result.structuredContent;
    expect(found).toMatchObject({ from: "GLC", fromName: "Glasgow Central", to: "EUS", crsRoute: "GLC-EUS" });
    const stations = (await call(14, "rail_search_stations", { q: "glasgow", limit: 2 })).body.result.structuredContent;
    expect(JSON.stringify(stations)).toContain('"crs":"GRP:GLASGOW"');
    const fares = (await call(15, "rail_get_fares", { from: "GRP:GLASGOW", to: "EUS", date: "2027-01-12" })).body.result;
    expect(fares.isError).toBe(false);
    const booking = await call(16, "rail_book_with_mandate", { from: "GRP:GLASGOW", to: "EUS" });
    expect(booking.body.error?.code).toBe(-32602);
  });

  // admits: integration: proves rail_live_departures and rail_check_delay_repay execute end to end over real DarwinEntrypoint with exact integer-pence refunds.
  test("rail_live_departures and rail_check_delay_repay execute end to end against real DarwinEntrypoint", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });

    const deps = await rpc(fetchGateway, env, {
      id: 20,
      method: "tools/call",
      params: { name: "rail_live_departures", arguments: { crs: "PAD", rows: 3 } },
    });
    expect(deps.status).toBe(200);
    expect(deps.body.result.isError).toBe(false);
    expect(deps.body.result.structuredContent).toMatchObject({
      source: "fixture",
      crs: "PAD",
      stationName: "London Paddington",
    });
    expect(deps.body.result.structuredContent.services).toHaveLength(3);

    const dr = await rpc(fetchGateway, env, {
      id: 21,
      method: "tools/call",
      params: {
        name: "rail_check_delay_repay",
        arguments: { crs: "PAD", farePence: 4101, ticket: "return", scheme: "dr15" },
      },
    });
    expect(dr.status).toBe(200);
    expect(dr.body.result.isError).toBe(false);
    const refunds = dr.body.result.structuredContent.services.map(
      (s: any) => s.delayRepay && s.delayRepay.refundPence,
    );
    expect(refunds).toEqual([0, 1026, 2051, 4101, 8202, null, null]);
  });

  // admits: integration: exercises the full agent journey (JourneyEntrypoint search -> passkey Mandate -> TisEntrypoint.issue + fulfilEticket into TisLedger DO -> TisEntrypoint.verifyEticket).
  test("executes search -> passkey book -> real RSPS3001 eTicket inspect -> Delay Repay end to end", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // 1. Agent searches PAD -> CDF split tickets via real JourneyEntrypoint.
    const search = await rpc(fetchGateway, env, {
      id: 30,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "PAD", to: "CDF", date: "2027-01-12" } },
    });
    const farePence = search.body.result.structuredContent.totalPence as number;
    expect(farePence).toBe(6020);

    // 2. Passenger approves passkey Mandate capped at 6500p for PAD-CDF.
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_mcp_book_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6500) })],
      principal: { _tag: "member", member_id: "passenger_mcp_1" },
    });

    // 3. Agent books via MCP rail_book_with_mandate -> real TisEntrypoint.issue + fulfilEticket.
    const book = await rpc(fetchGateway, env, {
      id: 31,
      method: "tools/call",
      params: {
        name: "rail_book_with_mandate",
        arguments: {
          from: "PAD",
          to: "CDF",
          date: "2027-01-12",
          couponType: "outward",
          scheme: "dr15",
          mandate: proof,
        },
      },
    });
    expect(book.status).toBe(200);
    expect(book.body.result.isError).toBe(false);
    expect(spy.issueCalls).toBe(1);

    const booked = book.body.result.structuredContent;
    expect(booked.farePence).toBe(6020);
    expect(booked.bookingFeePence).toBe(0);
    expect(booked.eticket.barcodeType).toBe("06");
    expect(booked.eticket.issuingSystemId).toBe("ZZ");
    expect(booked.eticket.utn).toMatch(/^ZZ[A-Z0-9]{9}$/);
    expect(booked.eticket.barcode233).toHaveLength(RSPS3001_BARCODE_LENGTH);
    expect(booked.eticket.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(booked.eticket.watermarkBanner).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(booked.eticket.validForRailTravel).toBe(false);
    expect(booked.eticket.rsps3030.pdfByteLength).toBeGreaterThan(1000);
    expect(booked.eticket.rsps3030.pkpassByteLength).toBeGreaterThan(500);
    expect(booked.delayRepay.status).toBe("live_assessed");
    expect(booked.delayRepay.matchingServices).toBeGreaterThan(0);
    expect(booked.delayRepay.eligibleServices).toBeGreaterThan(0);
    expect(booked.delayRepay.maxRefundPence).toBeGreaterThan(0);

    // Confirm persistence in real SQLite TisLedger DO.
    const ledgerSummary = await spy.ledger.getLedgerSummary();
    expect(ledgerSummary.ticketCount).toBe(1);
    expect(ledgerSummary.balanced).toBe(true);
    expect(ledgerSummary.totalDebitPence).toBe(6020);

    // 4. Agent cryptographically verifies the real 233-char RSPS3001 barcode via TisEntrypoint.verifyEticket.
    const inspect = await rpc(fetchGateway, env, {
      id: 32,
      method: "tools/call",
      params: {
        name: "rail_inspect_eticket",
        arguments: { utn: booked.eticket.utn, barcode: booked.eticket.barcode233 },
      },
    });
    expect(inspect.status).toBe(200);
    expect(inspect.body.result.isError).toBe(false);
    expect(inspect.body.result.structuredContent).toMatchObject({
      validFormat: true,
      barcodeType: "06",
      utn: booked.eticket.utn,
      issuingSystemId: "ZZ",
      isUnaccreditedTestKey: true,
      unaccreditedTestWatermark: "TEST / UNACCREDITED ISSUER",
      watermarkBanner: TEST_UNACCREDITED_WATERMARK_BANNER,
      validForRailTravel: false,
      barrierAccepted: false,
      originNlc: "1072",
      destinationNlc: "3087",
      totalPence: 6020,
      totalDisplay: "£60.20",
    });

    // Tampered 233-char RSPS3001 barcode is rejected fail-closed by TisEntrypoint.verifyEticket.
    const tamperedBarcode = tamperBase26PayloadChar(booked.eticket.barcode233, 17);
    const badInspect = await rpc(fetchGateway, env, {
      id: 33,
      method: "tools/call",
      params: {
        name: "rail_inspect_eticket",
        arguments: { utn: booked.eticket.utn, barcode: tamperedBarcode },
      },
    });
    expect(badInspect.status).toBe(200);
    expect(badInspect.body.result.isError).toBe(true);
  });

  // admits: integration: the key leaves with the failure and has to open the same order at the ledger.
  test("tells an agent what to ask about when a booking has no clear answer, and answers it", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const asked = {
      request_id: "req_mcp_held",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(20_000) })],
      principal: { _tag: "member", member_id: "passenger_mcp_3" },
    } as const;
    const mandate = await auth.signRootProof(asked);
    const spy = makeRealTis();
    const twins = createRailTwinSuite({});
    Reflect.set(spy.ledger, "defaultPortsLayer", makeTestSignerTisPortsLayer(twins));
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const call = async (name: string, args: object) =>
      (await rpc(fetchGateway, env, { id: 1, method: "tools/call", params: { name, arguments: args } })).body;

    twins.rars2.setFault({ transientUnavailable: true });
    const held = (await call("rail_book_with_mandate", { from: "PAD", to: "CDF", mandate })).result;
    expect(held).toMatchObject({ isError: true, structuredContent: { error: { code: "order_reconciling", status: 409 } } });
    const { reconcileKey, pickupSecret } = held.structuredContent.error;
    const status = async () => (await call("rail_check_order_status", { reconcileKey })).result.structuredContent;
    expect(await status()).toMatchObject({ status: "reconciling" });
    twins.rars2.resetFaults();
    await spy.alarm("5 seconds");
    expect(await status()).toEqual({ reconcileKey, status: "issued", updatedAt: expect.any(String) });
    const collected = (await call("rail_check_order_status", { reconcileKey, pickupSecret })).result.structuredContent;
    expect(collected).toMatchObject({ status: "issued", ticket: { totalPence: 6020 } });
    // Read before it is matched: Bun 1.4 writes a matcher over the value that `toMatchObject` was given.
    const { barcode233 } = collected.ticket;
    expect(barcode233).toMatch(/^.{233}$/);
    // Whoever opened the purchase knows all of the request. Signed by another key it is good, has the same key, and gets nothing.
    const copied = await (await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN })).signRootProof(asked);
    expect(await computeProofChainDigest(copied)).toBe(await computeProofChainDigest(mandate));
    expect(await orderPickupSecret(mandate, reconcileKey)).toBe(pickupSecret);
    const copiedSecret = await orderPickupSecret(copied, reconcileKey);
    const robbed = (await call("rail_check_order_status", { reconcileKey, pickupSecret: copiedSecret })).result;
    expect(robbed).toMatchObject({ isError: true, structuredContent: { error: { code: "order_not_found" } } });
    const resold = (await call("rail_book_with_mandate", { from: "PAD", to: "CDF", mandate: copied })).result;
    expect(resold.isError).toBe(true);
    expect(JSON.stringify(resold)).not.toContain(barcode233);
    const repeated = (await call("rail_book_with_mandate", { from: "PAD", to: "CDF", mandate })).result;
    expect(repeated.structuredContent.eticket.barcode233).toBe(barcode233);
    const guessed = (await call("rail_check_order_status", { reconcileKey, pickupSecret: "A".repeat(43) })).result;
    expect(guessed).toMatchObject({ isError: true, structuredContent: { error: { code: "order_not_found" } } });

    const unknown = (await call("rail_check_order_status", { reconcileKey: `${reconcileKey}x` })).result;
    expect(unknown).toMatchObject({ isError: true, structuredContent: { error: { code: "order_not_found" } } });
    expect((await call("rail_check_order_status", { reconcileKey: "short" })).error.code).toBe(-32602);
  });

  // admits: integration: both routes and the tool have to share one count for a network, whatever order they name.
  test("counts every question about an order by network, and refuses what it cannot count", async () => {
    const counts = new Map<string, number>();
    const limiter: HeraRateLimitBinding = {
      limit: async ({ key }) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        return { success: counts.get(key)! <= 3 };
      },
    };
    const env = { ...makeEnv(makeRealTis().tis), ORDER_LIMIT: limiter };
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const headers = { "content-type": "application/json", "cf-connecting-ip": "192.0.2.7" };
    const ask = (id: string, bound = env) => fetchGateway(new Request(`https://gateway.test/v1/orders/sale:unknown-order-${id}/status`, { headers }), bound);
    const collect = (body: object, bound = env) =>
      fetchGateway(new Request("https://gateway.test/v1/orders/pickup", { method: "POST", headers, body: JSON.stringify(body) }), bound);
    const tool = (bound = env) =>
      rpc(fetchGateway, bound, { id: 1, method: "tools/call", params: { name: "rail_check_order_status", arguments: { reconcileKey: "sale:unknown-order-3" } } }, { "cf-connecting-ip": "192.0.2.7" });
    const pickup = { reconcileKey: "sale:unknown-order-2", pickupSecret: "A".repeat(43) };

    expect((await collect({ ...pickup, pickupSecret: "short" })).status).toBe(400);
    expect([(await ask("1")).status, (await collect(pickup)).status]).toEqual([404, 404]);
    expect((await tool()).body.result.structuredContent.error.code).toBe("order_not_found");
    expect([(await ask("4")).status, (await collect(pickup)).status]).toEqual([429, 429]);
    expect((await tool()).body.result.structuredContent.error.status).toBe(429);
    expect(counts.size).toBe(1);

    const unset = { ...env };
    Reflect.deleteProperty(unset, "ORDER_LIMIT");
    expect([(await ask("1", unset)).status, (await collect(pickup, unset)).status]).toEqual([503, 503]);
    expect((await tool(unset)).body.result.structuredContent.error.status).toBe(503);
  });

  // admits: boundary-io: proves MCP rail_book_with_mandate fails closed with HTTP 403 and zero TisEntrypoint calls on over-budget, wrong-route, expired, or tampered Mandates.
  test("rail_book_with_mandate fails closed (403) before TisEntrypoint on forged, expired, wrong-route, or over-budget Mandates", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const underBudgetProof = await auth.signRootProof({
      request_id: "req_mcp_under",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(6000) })],
      principal: { _tag: "member", member_id: "passenger_mcp_2" },
    });

    const tamperedProof = {
      ...underBudgetProof,
      root: {
        ...underBudgetProof.root,
        request: {
          ...underBudgetProof.root.request,
          scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: pence(50000) })],
        },
      },
    };

    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // Over-budget against JourneyEntrypoint fare (6020 > 6000).
    const overBudget = await rpc(fetchGateway, env, {
      id: 40,
      method: "tools/call",
      params: { name: "rail_book_with_mandate", arguments: { from: "PAD", to: "CDF", mandate: underBudgetProof } },
    });
    expect(overBudget.status).toBe(403);
    expect(overBudget.body.error.code).toBe(-32003);
    expect(overBudget.body.error.data.reason).toBe("not_covered");

    // Wrong corridor (PAD-BRI vs signed PAD-CDF).
    const wrongRoute = await rpc(fetchGateway, env, {
      id: 41,
      method: "tools/call",
      params: { name: "rail_book_with_mandate", arguments: { from: "PAD", to: "BRI", mandate: underBudgetProof } },
    });
    expect(wrongRoute.status).toBe(403);
    expect(wrongRoute.body.error.data.reason).toBe("not_covered");

    // Tampered spend cap fails WebAuthn challenge verification.
    const tampered = await rpc(fetchGateway, env, {
      id: 42,
      method: "tools/call",
      params: { name: "rail_book_with_mandate", arguments: { from: "PAD", to: "CDF", mandate: tamperedProof } },
    });
    expect(tampered.status).toBe(403);
    expect(tampered.body.error.data.reason).toBe("challenge_mismatch");

    // Expired mandate.
    const expiredGateway = createGatewayFetch({
      now: FIXED_NOW + 601,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });
    const expired = await rpc(expiredGateway, env, {
      id: 43,
      method: "tools/call",
      params: {
        name: "rail_book_with_mandate",
        arguments: { from: "PAD", to: "CDF", farePence: 6020, mandate: underBudgetProof },
      },
    });
    expect(expired.status).toBe(403);
    expect(expired.body.error.data.reason).toBe("expired");

    expect(spy.issueCalls).toBe(0);
    expect(spy.ledger.isInitialized()).toBe(false);
  });

  // admits: integration: stations and fares tools return the real JourneyEntrypoint answer, and a split search forwards the full passenger and return options.
  test("rail_search_stations and rail_get_fares read the real Journey Worker; the split search forwards passengers and return options", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const call = (id: number, name: string, args: unknown, e: typeof env = env) =>
      rpc(fetchGateway, e, { id, method: "tools/call", params: { name, arguments: args } });

    const stations = await call(50, "rail_search_stations", { q: "paddington", limit: 3 });
    expect(stations.body.result.isError).toBe(false);
    expect(JSON.stringify(stations.body.result.structuredContent.stations)).toContain("PAD");

    const fares = await call(51, "rail_get_fares", { from: "PAD", to: "CDF", date: "2027-01-12", railcards: ["YNG"], adults: 2 });
    expect(fares.body.result.isError).toBe(false);
    expect(fares.body.result.structuredContent.fares.length).toBeGreaterThan(0);

    const seen: string[] = [];
    const journey: JourneyBinding = {
      async handle(input) {
        seen.push(input.url);
        return Reflect.construct(JourneyEntrypoint, [{}, {}]).handle(input);
      },
    };
    await call(52, "rail_search_split_tickets", {
      from: "PAD",
      to: "CDF",
      date: "2027-01-12",
      adults: 2,
      children: 1,
      railcards: ["YNG", "2TR"],
      ticketType: "return",
      returnDate: "2027-01-14",
    }, makeEnv(spy.tis, journey));
    const query = new URL(seen[0]!).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({
      adults: "2",
      children: "1",
      railcards: "YNG,2TR",
      ticketType: "return",
      returnDate: "2027-01-14",
    });

    const bad = await call(53, "rail_search_split_tickets", { from: "PAD", to: "CDF", adults: 10 });
    expect(bad.body.error.code).toBe(-32602);
  });

  // admits: boundary-io: live tools must ask the live Worker for exactly the documented paths, send no caller identity, and fail closed when it is unbound.
  test("live tools and the live health resource reach LIVE_INGEST, and fail closed without it", async () => {
    const spy = makeRealTis();
    const requested: Request[] = [];
    const live = {
      async fetch(request: Request) {
        requested.push(request);
        return Response.json({ at: 1, feed: { state: "replay" } });
      },
    };
    const env = { ...makeEnv(spy.tis), LIVE_INGEST: live };
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const call = (id: number, name: string, args: unknown, e: typeof env | ReturnType<typeof makeEnv> = env) =>
      rpc(fetchGateway, e as never, { id, method: "tools/call", params: { name, arguments: args } }, { cookie: "s=1" });

    expect((await call(60, "rail_live_trains", {})).body.result.isError).toBe(false);
    await call(61, "rail_live_trains", { area: "D1" });
    await call(62, "rail_live_trains", { bbox: "-1.27,51.12,0.31,51.73" });
    await call(63, "rail_live_train_detail", { train: "td:D1:0001:1A23" });
    await call(64, "rail_live_signals", { areaId: "D1" });
    expect(requested.map((r) => r.url.replace("https://open-gbr-live.internal", ""))).toEqual([
      "/v1/live/snapshot",
      "/v1/live/snapshot?area=D1",
      "/v1/live/snapshot?bbox=-1.5,51,0.5,52",
      "/v1/live/trains/td%3AD1%3A0001%3A1A23",
      "/v1/live/areas/D1",
    ]);
    expect(requested.every((r) => !r.headers.has("cookie"))).toBe(true);

    expect((await call(65, "rail_live_trains", { area: "D1", train: "x" })).body.result.isError).toBe(true);
    expect((await call(66, "rail_live_signals", { areaId: "nope" })).body.error.code).toBe(-32602);

    const unbound = makeEnv(spy.tis);
    const down = await call(67, "rail_live_trains", {}, unbound);
    expect(down.body.result.isError).toBe(true);
    expect(down.body.result.structuredContent.error.status).toBe(503);

    const health = await rpc(fetchGateway, env as never, {
      id: 68,
      method: "resources/read",
      params: { uri: "open-gbr://live/health" },
    });
    expect(JSON.parse(health.body.result.contents[0].text)).toEqual({ at: 1, feed: { state: "replay" } });
  });

  // admits: boundary-io: static resources and the unknown-URI refusal are what an agent reads before choosing a tool.
  test("railcards and capabilities resources read, and an unknown resource is refused", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });
    const read = (uri: string) => rpc(fetchGateway, env, { id: 70, method: "resources/read", params: { uri } });

    const cards = JSON.parse((await read("open-gbr://railcards")).body.result.contents[0].text);
    expect(cards.railcards.map((c: any) => c.code)).toEqual(["YNG", "TSU", "2TR", "NEW", "SRN", "FAM", "DIS"]);

    const caps = JSON.parse((await read("open-gbr://capabilities")).body.result.contents[0].text);
    expect(caps.tools).toHaveLength(18);
    expect(caps.resources).toHaveLength(3);
    expect(caps.backends).toEqual({ journey: true, darwin: true, tis: true, liveIngest: false });

    const missing = await read("open-gbr://nope");
    expect(missing.body.error.code).toBe(-32002);
  });

  // admits: integration: the claim tool pays through the real TisLedger on a Darwin-read delay, and refuses every unauthorised or delay-supplied claim before the ledger moves.
  test("rail_claim_delay_repay pays from the Darwin delay, fails closed without a valid Mandate, and takes no delay input", async () => {
    const spy = makeRealTis();
    const env = makeEnv(spy.tis);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    let n = 0;
    const sign = (scope: string) =>
      auth.signRootProof({
        request_id: `req_mcp_claim_${n++}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_mcp_claim" },
      });
    const call = (id: number, name: string, args: unknown) =>
      rpc(fetchGateway, env, { id, method: "tools/call", params: { name, arguments: args } });

    const issueScope = buildRailTicketScope({ crsRoute: "PAD-PNZ", maxPence: pence(30_380) });
    const booked = await call(80, "rail_book_with_mandate", {
      from: "PAD",
      to: "PNZ",
      farePence: 30_380,
      mandate: await sign(issueScope),
    });
    expect(booked.body.result.isError).toBe(false);
    const { barcode233, utn } = booked.body.result.structuredContent.eticket;

    const claim = { barcode233, from: "PAD", to: "PNZ", leg: "outward", serviceId: "1000003PADTON__" };
    const claimScope = buildDelayRepayScope({ utn, maxPence: pence(30_380) });
    const otherTicket = await sign(buildDelayRepayScope({ utn: "ZZ000000000", maxPence: pence(30_380) }));

    const refused: ReadonlyArray<readonly [string, unknown]> = [
      ["no Mandate", claim],
      ["a Mandate to buy, not to claim", { ...claim, mandate: await sign(issueScope) }],
      ["a Mandate for another ticket", { ...claim, mandate: otherTicket }],
      ["a Mandate capped below the fare", { ...claim, mandate: await sign(buildDelayRepayScope({ utn, maxPence: pence(100) })) }],
    ];
    for (const [label, args] of refused) {
      const res = await call(81, "rail_claim_delay_repay", args);
      expect({ label, status: res.status }).toEqual({ label, status: 403 });
    }

    const supplied = await call(82, "rail_claim_delay_repay", { ...claim, delayMinutes: 120, mandate: await sign(claimScope) });
    expect(supplied.body.error.code).toBe(-32602);
    expect((await spy.ledger.getLedgerSummary()).totalDebitPence).toBe(30_380);

    const mandate = await sign(claimScope);
    const paid = await call(83, "rail_claim_delay_repay", { ...claim, mandate });
    expect(paid.body.result.isError).toBe(false);
    expect(paid.body.result.structuredContent).toMatchObject({
      utn,
      service: { delayMinutes: 39 },
      eligible: true,
      deltaPence: 15_190,
      duplicate: false,
    });

    const replay = await call(84, "rail_claim_delay_repay", { ...claim, mandate });
    expect(replay.body.result.structuredContent).toMatchObject({ duplicate: true, cumulativePaidPence: 15_190 });
  });

  // admits: boundary-io: proves MCP rail_claim_delay_repay accepts linked boardAt/alightAt, fails closed with 400 station_not_linked on unlinked terminals before touching TisLedger, and still rejects stray keys with -32602.
  test("rail_claim_delay_repay supports linked diverted terminals and refuses unlinked stations or stray keys", async () => {
    const spy = makeRealTis();
    const darwin = {
      async board(query: { readonly crs: string; readonly to?: string }) {
        return {
          ok: true as const,
          value: {
            source: "fixture" as const,
            generatedAt: "2027-01-08T12:00:00Z",
            crs: query.crs,
            stationName: query.crs,
            services:
              query.crs === "EUS" && query.to === "BGN"
                ? [
                    {
                      serviceId: "MCP_DIVERTED_EUS_BGN",
                      operatorCode: "GW",
                      scheduledDeparture: "10:36",
                      delay: { minutes: 40, basis: "arrival" as const },
                      alightingCrs: "BGN",
                      cancelled: false,
                    },
                  ]
                : [],
          },
        };
      },
    };
    const env = { ...makeEnv(spy.tis), DARWIN: darwin as never };
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW, expectedRpId: RP_ID, expectedOrigin: ORIGIN });
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    let n = 0;
    const sign = (scope: string) =>
      auth.signRootProof({
        request_id: `req_mcp_div_${n++}`,
        iat: FIXED_NOW - 10,
        exp: FIXED_NOW + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_mcp_div" },
      });
    const call = (id: number, name: string, args: unknown) =>
      rpc(fetchGateway, env, { id, method: "tools/call", params: { name, arguments: args } });

    const booked = await call(90, "rail_book_with_mandate", {
      from: "PAD",
      to: "BGN",
      date: "2027-01-12",
      mandate: await sign(buildRailTicketScope({ crsRoute: "PAD-BGN", maxPence: pence(50_000) })),
    });
    expect(booked.body.result.isError).toBe(false);
    const { barcode233, utn, totalPence } = booked.body.result.structuredContent.eticket;
    const claimScope = buildDelayRepayScope({ utn, maxPence: pence(totalPence) });

    // Unlinked station fails closed with 400 station_not_linked and zero Delay Repay ledger movement.
    const unlinked = await call(91, "rail_claim_delay_repay", {
      barcode233,
      from: "PAD",
      to: "BGN",
      boardAt: "MAN",
      leg: "outward",
      serviceId: "MCP_DIVERTED_EUS_BGN",
      mandate: await sign(claimScope),
    });
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.result.isError).toBe(true);
    expect(unlinked.body.result.structuredContent.error).toMatchObject({ status: 400, code: "station_not_linked" });
    expect((await spy.ledger.getLedgerSummary()).totalDebitPence).toBe(totalPence);

    // Stray delayMinutes alongside boardAt is still refused with -32602.
    const stray = await call(92, "rail_claim_delay_repay", {
      barcode233,
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      leg: "outward",
      serviceId: "MCP_DIVERTED_EUS_BGN",
      delayMinutes: 90,
      mandate: await sign(claimScope),
    });
    expect(stray.body.error.code).toBe(-32602);

    // Linked boardAt EUS settles once and replays idempotently.
    const mandate = await sign(claimScope);
    const paid = await call(93, "rail_claim_delay_repay", {
      barcode233,
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      leg: "outward",
      serviceId: "MCP_DIVERTED_EUS_BGN",
      mandate,
    });
    expect(paid.body.result.isError).toBe(false);
    expect(paid.body.result.structuredContent).toMatchObject({
      utn,
      eligible: true,
      bandMinutes: 30,
      duplicate: false,
      service: { serviceId: "MCP_DIVERTED_EUS_BGN", delayMinutes: 40 },
    });

    const replay = await call(94, "rail_claim_delay_repay", {
      barcode233,
      from: "PAD",
      to: "BGN",
      boardAt: "EUS",
      leg: "outward",
      serviceId: "MCP_DIVERTED_EUS_BGN",
      mandate,
    });
    expect(replay.body.result.structuredContent).toMatchObject({
      duplicate: true,
      cumulativePaidPence: paid.body.result.structuredContent.deltaPence,
    });
  });
});
