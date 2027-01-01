import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { driverFrom } from "./support/drivers.ts";

const [A, B, C, SUSPENDED] = ["https://a.example", "https://b.example", "https://c.example", "https://suspended.example"];
const GOVERNED = "governed-gateway";
const ALLOWED = "access-control-allow-origin";

describe("the gateway's public door in workerd", () => {
  let topology: TopologyHandle;
  beforeAll(async () => {
    const root = new URL("../../", import.meta.url).pathname;
    topology = await startTopology({
      workers: [
        { appDir: "apps/gateway" },
        { appDir: "apps/journey" },
        { appDir: "apps/clients", vars: { HERA_LOCAL_WORKERD: "1" } },
      ],
      drivers: [
        await driverFrom("registered-clients", `${root}apps/clients/test/support/fake-worker.ts`),
        await driverFrom(GOVERNED, `${root}apps/gateway/test/support/governed-gateway.ts`, {
          CLIENTS: { type: "worker", worker: "registered-clients", exportName: "ClientsEntrypoint" },
          JOURNEY: { type: "worker", worker: "open-gbr-journey", exportName: "JourneyEntrypoint" },
          PUBLIC_LIMIT: { type: "rate-limit", namespace: "1", simple: { limit: 1000, period: 60 } },
          APP_LIMIT: { type: "rate-limit", namespace: "2", simple: { limit: 1000, period: 60 } },
        }),
      ],
    });
  });
  afterAll(() => topology.dispose());

  const ask = async (worker: string, path: string, headers: Record<string, string>, method = "GET") => {
    const reply = await topology.route(worker, path, { method, headers });
    const body = await reply.text();
    return { status: reply.status, headers: reply.headers, allowed: reply.headers.get(ALLOWED), body };
  };

  // admits: integration: the built Worker, bound to the real clients Worker, is what a hostname will serve.
  test("the built gateway refuses everyone, and names no origin", async () => {
    const seen: Record<string, number> = {};
    for (const origin of [A, B, C]) {
      for (const [name, path, headers, method] of [
        ["bare", "/v1/stations?q=cardiff", {}, "GET"],
        ["cookie", "/v1/account", { cookie: "__Host-open-gbr-session=gbr_x" }, "GET"],
        ["token", "/v1/fares?from=PAD&to=CDF&date=2027-01-12", { authorization: "Bearer good" }, "GET"],
        ["write", "/v1/tickets/issue", {}, "POST"],
        ["refund", "/v1/tickets/refund", {}, "POST"],
        ["health", "/healthz", {}, "GET"],
        ["mcp", "/mcp", {}, "POST"],
        ["discovery", "/.well-known/jwks.json", {}, "GET"],
        ["document", "/openapi.json", {}, "GET"],
        ["operator", "/v1/operator/clients/01JGBR0000000000000000000A/suspend", {}, "POST"],
        ["preflight", "/v1/stations", { "access-control-request-method": "GET" }, "OPTIONS"],
      ] as const) {
        const reply = await ask("open-gbr-gateway", path, { ...headers, origin }, method);
        seen[name] = reply.status;
        expect({ name, allowed: reply.allowed, vary: reply.headers.get("vary") }).toEqual({ name, allowed: null, vary: "Origin" });
      }
    }
    expect(seen).toEqual({ bare: 401, cookie: 401, token: 401, write: 401, refund: 401, health: 401, mcp: 401, discovery: 503, document: 200, operator: 401, preflight: 403 });
  });

  // admits: integration: only the real edge cache shows one origin's header reaching another.
  test("a warm reply is dressed for each origin that asks, and for no other", async () => {
    const path = "/v1/stations?q=cardiff&limit=3";
    const read = (origin?: string) =>
      ask(GOVERNED, path, { authorization: "Bearer good", cookie: "seen=1", ...(origin === undefined ? {} : { origin }) });
    const cold = await read(A);
    expect({ status: cold.status, allowed: cold.allowed, cache: cold.headers.get("x-open-gbr-cache") }).toEqual({ status: 200, allowed: A, cache: "miss" });

    let warm = await read(B);
    for (let tries = 0; tries < 20 && warm.headers.get("x-open-gbr-cache") !== "hit"; tries += 1) warm = await read(B);
    for (const [origin, allowed] of [[B, B], [A, A], [C, null], [SUSPENDED, null], [undefined, null], ["null", null], [`${A}.evil.example`, null]] as const) {
      const reply = await read(origin);
      expect({ origin, status: reply.status, cache: reply.headers.get("x-open-gbr-cache"), allowed: reply.allowed }).toEqual({ origin, status: 200, cache: "hit", allowed });
      expect(reply.body).toBe(cold.body);
      expect(reply.headers.get("set-cookie")).toBeNull();
      expect(reply.headers.get("x-request-id")).not.toBe(cold.headers.get("x-request-id"));
    }
    // The same address asks again with no token: a warm reply is still not given away.
    expect((await ask(GOVERNED, path, { origin: A })).status).toBe(401);
  });

  // admits: integration: a refusal and a fault leave by other exits than a reply does, and a fault never reaches the route's own code.
  test("every refusal names a registered origin and no other", async () => {
    const good = { authorization: "Bearer good" };
    for (const [status, path, headers, method] of [
      [401, "/v1/stations?q=cardiff", {}, "GET"],
      [404, "/v1/nothing", good, "GET"],
      [403, "/v1/tickets/issue", good, "POST"],
      [404, "/v1/chat/stream", good, "POST"],
      [403, "/v1/tickets/change", good, "POST"],
      [500, "/v1/stations?q=cardiff", { authorization: "Bearer broken" }, "GET"],
      // What Hera answers for a throw it did not expect.
      [503, "/v1/stations?q=cardiff", { authorization: "Bearer throws" }, "GET"],
    ] as const) {
      const [a, c] = [await ask(GOVERNED, path, { ...headers, origin: A }, method), await ask(GOVERNED, path, { ...headers, origin: C }, method)];
      expect([a.status, a.allowed, c.status, c.allowed]).toEqual([status, A, status, null]);
    }
    const asking = { "access-control-request-method": "GET" };
    const [a, c] = [
      await ask(GOVERNED, "/v1/stations", { ...asking, origin: A }, "OPTIONS"),
      await ask(GOVERNED, "/v1/stations", { ...asking, origin: C }, "OPTIONS"),
    ];
    expect([a.status, a.allowed, c.status, c.allowed]).toEqual([204, A, 403, null]);
  });
});
