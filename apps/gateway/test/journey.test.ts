import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { JourneyBinding } from "../src/index.ts";
import type { TisBinding } from "../../tis/src/contract.ts";

const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
const { createGatewayFetch } = await import("../src/index.ts");

const fetchGateway = createGatewayFetch() as (...args: ReadonlyArray<unknown>) => Promise<Response>;

function makeEnv(overrides?: { readonly journey?: JourneyBinding | undefined }) {
  const journey =
    overrides && "journey" in overrides
      ? overrides.journey
      : new JourneyEntrypoint({} as never, {} as never);
  return {
    SESSION_SIGNING_KEY: "",
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    JOURNEY: journey as JourneyBinding,
    TIS: undefined as unknown as TisBinding,
  };
}

async function callGateway(
  path: string,
  options: { readonly method?: string; readonly env?: ReturnType<typeof makeEnv> } = {},
) {
  const response = await fetchGateway(
    new Request(`https://gateway.test${path}`, { method: options.method ?? "GET" }),
    options.env ?? makeEnv(),
    { waitUntil() {} },
  );
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as any,
  };
}

describe("gateway journey forwarding", () => {
  // admits: integration: crosses gateway HTTP routing, Hera.httpRpcClient envelope framing, JourneyEntrypoint.handle, and rail-core planner/fares on the real seed pack.
  test("forwards /v1/journeys/search for KGX to DHM on 2027-01-12 through the JourneyEntrypoint binding", async () => {
    const res = await callGateway("/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&departAfter=08:00");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(res.body).toMatchObject({
      from: { crs: "KGX", name: "LONDON KINGS CROSS" },
      to: { crs: "DHM", name: "DURHAM" },
      date: "2027-01-12",
      journeys: [
        {
          departure: { time: "08:30", dayOffset: 0 },
          arrival: { time: "11:11", dayOffset: 0 },
          durationMinutes: 161,
          changes: 1,
          legs: [
            { toc: "GR", to: { crs: "YRK" }, arrival: { time: "10:16" } },
            { toc: "XC", from: { crs: "YRK" }, departure: { time: "10:26" } },
          ],
        },
      ],
      fares: [
        { amountPence: 9190, display: "£91.90", restriction: { code: "9D" } },
        { amountPence: 19990, display: "£199.90", restriction: null },
        { amountPence: 31680 },
      ],
    });
  });

  // admits: integration: pins URL dispatch separation between exact /v1/stations (JOURNEY) and /v1/stations/:crs/* (DARWIN) plus /healthz journeyBound on one gateway instance.
  test("forwards /v1/stations and /v1/fares without shadowing /v1/stations/:crs/departures or /delay-repay", async () => {
    const env = makeEnv();

    const stations = await callGateway("/v1/stations?q=king&limit=5", { env });
    expect(stations.status).toBe(200);
    expect(stations.body.stations.length).toBeGreaterThanOrEqual(1);
    expect(stations.body.stations.length).toBeLessThanOrEqual(5);
    expect(stations.body.stations[0]).toMatchObject({ crs: "KGX" });

    const fares = await callGateway("/v1/fares?from=KGX&to=DHM&date=2027-01-12", { env });
    expect(fares.status).toBe(200);
    expect(fares.body).toMatchObject({
      from: { crs: "KGX", name: "LONDON KINGS CROSS" },
      to: { crs: "DHM", name: "DURHAM" },
      date: "2027-01-12",
      fares: [
        { amountPence: 9190, display: "£91.90" },
        { amountPence: 19990, display: "£199.90" },
        { amountPence: 31680 },
      ],
    });

    const departures = await callGateway("/v1/stations/PAD/departures?rows=2", { env });
    expect(departures.status).toBe(200);
    expect(departures.body.data).toMatchObject({ source: "fixture", crs: "PAD", stationName: "London Paddington" });
    expect(departures.body.data.services).toHaveLength(2);

    const delayRepay = await callGateway("/v1/stations/PAD/delay-repay?fare_pence=4101&scheme=dr30", { env });
    expect(delayRepay.status).toBe(200);
    expect(delayRepay.body.data.services.map((s: any) => s.delayRepay && s.delayRepay.refundPence)).toEqual([
      0, 0, 2051, 4101, 4101, null, null,
    ]);

    const health = await callGateway("/healthz", { env });
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ ok: true, service: "open-gbr-gateway", journeyBound: true });
  });

  // admits: boundary-io: proves RFC 7807 error status/headers survive HTTP-over-RPC framing and unbound or unsupported-method requests fail closed.
  test("preserves journey problem+json refusals, rejects non-GET methods with 405, and fails closed 503 when JOURNEY is unbound", async () => {
    const notFound = await callGateway("/v1/journeys/search?from=KGX&to=ZZZ&date=2027-01-12");
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("content-type")).toContain("application/problem+json");
    expect(notFound.body.code).toBe("not_found");

    const badDate = await callGateway("/v1/journeys/search?from=KGX&to=DHM&date=2027-02-30");
    expect(badDate.status).toBe(400);
    expect(badDate.headers.get("content-type")).toContain("application/problem+json");
    expect(badDate.body.code).toBe("invalid_query");

    const unknownQuery = await callGateway("/v1/fares?from=KGX&to=DHM&date=2027-01-12&unknown=1");
    expect(unknownQuery.status).toBe(400);
    expect(unknownQuery.headers.get("content-type")).toContain("application/problem+json");

    const badMethod = await callGateway("/v1/stations", { method: "POST" });
    expect(badMethod.status).toBe(405);
    expect(badMethod.headers.get("content-type")).toContain("application/problem+json");
    expect(badMethod.headers.get("allow")).toBe("GET");

    const unboundEnv = makeEnv({ journey: undefined });
    const unbound = await callGateway("/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12", {
      env: unboundEnv,
    });
    expect(unbound.status).toBe(503);
    expect(unbound.headers.get("content-type")).toContain("application/problem+json");
    expect(unbound.body.code).toBe("journey_unavailable");

    const unboundHealth = await callGateway("/healthz", { env: unboundEnv });
    expect(unboundHealth.status).toBe(200);
    expect(unboundHealth.body).toMatchObject({ ok: true, service: "open-gbr-gateway", journeyBound: false });
  });
});
