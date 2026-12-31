import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";

const { DarwinEntrypoint } = await import("../../darwin-ingest/src/index.ts");
const { createGatewayFetch } = await import("../src/index.ts");

const env = { DARWIN: new DarwinEntrypoint({} as never, {} as never) };
const fetchGateway = createGatewayFetch() as (...args: ReadonlyArray<unknown>) => Promise<Response>;
const get = async (path: string) => {
  const response = await fetchGateway(new Request(`https://gateway.test${path}`), env, { waitUntil() {} });
  return { status: response.status, body: (await response.json()) as any };
};

describe("live departures", () => {
  // admits: integration: public route, service binding and fixture source wired together, including the refusal statuses.
  test("serves a board, and refuses bad input and unknown stations", async () => {
    const board = await get("/v1/stations/PAD/departures?rows=2");
    expect(board.status).toBe(200);
    expect(board.body.data).toMatchObject({ source: "fixture", crs: "PAD", stationName: "London Paddington" });
    expect(board.body.data.services).toHaveLength(2);
    expect((await get("/v1/stations/paddington/departures")).status).toBe(400);
    expect((await get("/v1/stations/PAD/departures?rows=21")).status).toBe(400);
    expect((await get("/v1/stations/QQQ/departures")).status).toBe(404);
  });

  // admits: integration: the caller's fare, ticket and scheme must reach rail-core unrounded, and unknown delays stay null.
  test("previews Delay Repay for the caller's ticket in exact pence", async () => {
    const refunds = async (query: string) =>
      (await get(`/v1/stations/PAD/delay-repay?${query}`)).body.data.services.map(
        (s: any) => s.delayRepay && s.delayRepay.refundPence,
      );
    expect(await refunds("fare_pence=4101&ticket=return")).toEqual([0, 1026, 2051, 4101, 8202, null, null]);
    expect(await refunds("fare_pence=4101&scheme=dr30")).toEqual([0, 0, 2051, 4101, 4101, null, null]);
    expect((await get("/v1/stations/PAD/delay-repay?fare_pence=41.01")).status).toBe(400);
  });
});
