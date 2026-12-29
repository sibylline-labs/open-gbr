import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import type { Pence } from "@open-gbr/rail-core";
import type { JourneyBinding } from "../src/index.ts";

const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { default: tisWorker } = await import("../../tis/src/index.ts");
const { buildRailTicketScope, createGatewayFetch, MCP_PROTOCOL_VERSION } = await import("../src/index.ts");

const TEST_SIGNING_KEY = "test-gateway-session-signing-key-32bytes-min";
const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const FIXED_NOW = 1_767_000_000;

function makeTisSpy() {
  let callCount = 0;
  const tisFetch = tisWorker.fetch as (...args: ReadonlyArray<unknown>) => Response | Promise<Response>;
  const fetcher = {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      callCount += 1;
      const req = input instanceof Request ? input : new Request(input, init);
      return tisFetch(req, {}, { waitUntil() {} });
    },
  } as unknown as Fetcher;
  return {
    fetcher,
    get calls() {
      return callCount;
    },
  };
}

function makeEnv(tis: Fetcher) {
  return {
    SESSION_SIGNING_KEY: TEST_SIGNING_KEY,
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    JOURNEY: undefined as unknown as JourneyBinding,
    TIS: tis,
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
    const spy = makeTisSpy();
    const env = makeEnv(spy.fetcher);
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
    ]);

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

  // admits: algorithmic: verifies rail_search_split_tickets computes Condition 19 £0-fee split savings in exact integer pence across real UK corridors.
  test("rail_search_split_tickets finds £0-fee splits on GWML and ECML in exact integer pence", async () => {
    const spy = makeTisSpy();
    const env = makeEnv(spy.fetcher);
    const fetchGateway = createGatewayFetch({ now: FIXED_NOW });

    const padCdf = await rpc(fetchGateway, env, {
      id: 10,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "PAD", to: "CDF" } },
    });
    expect(padCdf.status).toBe(200);
    const gwml = padCdf.body.result.structuredContent;
    expect(padCdf.body.result.isError).toBe(false);
    expect(gwml.isSplit).toBe(true);
    expect(gwml.totalPence).toBe(5550);
    expect(gwml.throughPence).toBe(9250);
    expect(gwml.savingsPence).toBe(3700);
    expect(gwml.savingsDisplay).toBe("£37.00");
    expect(gwml.bookingFeePence).toBe(0);
    expect(gwml.legs).toHaveLength(2);

    const kgxEdb = await rpc(fetchGateway, env, {
      id: 11,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "KGX", to: "EDB" } },
    });
    expect(kgxEdb.status).toBe(200);
    const ecml = kgxEdb.body.result.structuredContent;
    expect(ecml.totalPence).toBe(8950);
    expect(ecml.throughPence).toBe(19500);
    expect(ecml.savingsPence).toBe(10550);
    expect(ecml.bookingFeePence).toBe(0);
  });

  // admits: integration: proves rail_live_departures and rail_check_delay_repay execute end to end over real DarwinEntrypoint with exact integer-pence refunds.
  test("rail_live_departures and rail_check_delay_repay execute end to end against real DarwinEntrypoint", async () => {
    const spy = makeTisSpy();
    const env = makeEnv(spy.fetcher);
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

  // admits: integration: exercises the full agent journey (search -> passkey Mandate -> rail_book_with_mandate -> TIS -> test-watermarked eTicket + Delay Repay -> rail_inspect_eticket).
  test("executes search -> passkey book -> eTicket inspect -> Delay Repay end to end", async () => {
    const spy = makeTisSpy();
    const env = makeEnv(spy.fetcher);
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // 1. Agent searches PAD -> CDF split tickets.
    const search = await rpc(fetchGateway, env, {
      id: 30,
      method: "tools/call",
      params: { name: "rail_search_split_tickets", arguments: { from: "PAD", to: "CDF" } },
    });
    const splitFarePence = search.body.result.structuredContent.totalPence as number;
    expect(splitFarePence).toBe(5550);

    // 2. Passenger approves passkey Mandate capped at 6000p for PAD-CDF.
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const proof = await auth.signRootProof({
      request_id: "req_mcp_book_001",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6000 as Pence })],
      principal: { _tag: "member", member_id: "passenger_mcp_1" },
    });

    // 3. Agent books via MCP rail_book_with_mandate.
    const book = await rpc(fetchGateway, env, {
      id: 31,
      method: "tools/call",
      params: {
        name: "rail_book_with_mandate",
        arguments: { from: "PAD", to: "CDF", couponType: "outward", scheme: "dr15", mandate: proof },
      },
    });
    expect(book.status).toBe(200);
    expect(book.body.result.isError).toBe(false);
    expect(spy.calls).toBe(1);

    const booked = book.body.result.structuredContent;
    expect(booked.farePence).toBe(5550);
    expect(booked.bookingFeePence).toBe(0);
    expect(booked.eticket.barcodeType).toBe("06");
    expect(booked.eticket.issuingSystemId).toBe("ZZ");
    expect(booked.eticket.utn).toMatch(/^ZZ[A-Z0-9]{9}$/);
    expect(booked.eticket.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(booked.eticket.validForRailTravel).toBe(false);
    expect(booked.delayRepay.status).toBe("live_assessed");
    expect(booked.delayRepay.matchingServices).toBeGreaterThan(0);
    expect(booked.delayRepay.eligibleServices).toBeGreaterThan(0);
    expect(booked.delayRepay.maxRefundPence).toBeGreaterThan(0);

    // 4. Agent inspects the issued eTicket via rail_inspect_eticket.
    const inspect = await rpc(fetchGateway, env, {
      id: 32,
      method: "tools/call",
      params: {
        name: "rail_inspect_eticket",
        arguments: { utn: booked.eticket.utn, payload: booked.eticket.payload },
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
      validForRailTravel: false,
      barrierAccepted: false,
      crsRoute: "PAD-CDF",
      couponType: "outward",
      totalPence: 5550,
      totalDisplay: "£55.50",
    });

    // Tampered eTicket payload mismatch is rejected cleanly.
    const badInspect = await rpc(fetchGateway, env, {
      id: 33,
      method: "tools/call",
      params: {
        name: "rail_inspect_eticket",
        arguments: { utn: booked.eticket.utn, payload: "ET06|ZZWRONG0001|PAD-CDF|5550|outward|TEST-UNACCREDITED" },
      },
    });
    expect(badInspect.status).toBe(200);
    expect(badInspect.body.result.isError).toBe(true);
  });

  // admits: boundary-io: proves MCP rail_book_with_mandate fails closed with HTTP 403 and zero apps/tis calls on over-budget, wrong-route, expired, or tampered Mandates.
  test("rail_book_with_mandate fails closed (403) before apps/tis on forged, expired, wrong-route, or over-budget Mandates", async () => {
    const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const underBudgetProof = await auth.signRootProof({
      request_id: "req_mcp_under",
      iat: FIXED_NOW - 10,
      exp: FIXED_NOW + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 5500 as Pence })],
      principal: { _tag: "member", member_id: "passenger_mcp_2" },
    });

    const tamperedProof = {
      ...underBudgetProof,
      root: {
        ...underBudgetProof.root,
        request: {
          ...underBudgetProof.root.request,
          scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 50000 as Pence })],
        },
      },
    };

    const spy = makeTisSpy();
    const env = makeEnv(spy.fetcher);
    const fetchGateway = createGatewayFetch({
      now: FIXED_NOW,
      expectedRpId: RP_ID,
      expectedOrigin: ORIGIN,
    });

    // Over-budget against corridor split fare (5550 > 5500).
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
        arguments: { from: "PAD", to: "CDF", farePence: 5000, mandate: underBudgetProof },
      },
    });
    expect(expired.status).toBe(403);
    expect(expired.body.error.data.reason).toBe("expired");

    expect(spy.calls).toBe(0);
  });
});
