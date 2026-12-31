import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { makeLiveRoutes } = await import("../src/live.ts");

function gateway(answer: (request: Request) => Response | Promise<Response> = () => Response.json({ kind: "snapshot" })) {
  const seen: Request[] = [];
  const route = makeLiveRoutes(() => ({
    fetch: async (request) => {
      seen.push(request);
      return answer(request);
    },
  }));
  const ask = (path: string, headers: Record<string, string> = {}) =>
    route(new Request(`https://gateway${path}`, { headers }));
  return { ask, seen };
}

describe("live routes", () => {
  // admits: boundary-io: viewers near each other must reach one cache entry, and only the forwarded address shows that they do.
  test("forwards one spelling of each view, whatever the map asked for", async () => {
    const { ask, seen } = gateway();
    for (const path of [
      "/v1/live/snapshot",
      "/v1/live/snapshot?area=D1",
      "/v1/live/snapshot?bbox=-1.27,51.12,0.31,51.73",
      "/v1/live/snapshot?bbox=-1.4999,51.0001,0.4,51.9",
      "/v1/live/stream?train=202701127654321",
      "/v1/live/stream?frames=gzip&bbox=-1.27,51.12,0.31,51.73",
      "/v1/live/areas/D1",
      "/v1/live/trains/td%3AD1%3A0001%3A1A23",
      "/v1/live/health",
    ]) {
      expect((await ask(path)).status).toBe(200);
    }
    expect(seen.map(({ url }) => url.replace("https://gateway", ""))).toEqual([
      "/v1/live/snapshot",
      "/v1/live/snapshot?area=D1",
      "/v1/live/snapshot?bbox=-1.5,51,0.5,52",
      "/v1/live/snapshot?bbox=-1.5,51,0.5,52",
      "/v1/live/stream?train=202701127654321",
      "/v1/live/stream?bbox=-1.5,51,0.5,52&frames=gzip",
      "/v1/live/areas/D1",
      "/v1/live/trains/td%3AD1%3A0001%3A1A23",
      "/v1/live/health",
    ]);
  });

  // admits: boundary-io: the service must never be handed a visitor's credentials, but counts them by address.
  test("sends the visitor's address and upgrade, and no credential", async () => {
    const { ask, seen } = gateway();
    await ask("/v1/live/stream", {
      "cf-connecting-ip": "203.0.113.9",
      upgrade: "websocket",
      cookie: "session=1",
      authorization: "Bearer secret",
    });
    expect(Object.fromEntries(seen[0]!.headers)).toEqual({ "cf-connecting-ip": "203.0.113.9", upgrade: "websocket" });
  });

  // admits: boundary-io: the refusal and the cache lifetime are what a client and the edge act on.
  test("passes refusals and cache lifetimes back unchanged", async () => {
    const full = gateway(() => Response.json({ code: "live_stream_full" }, { status: 429, headers: { "x-live-fallback": "poll" } }));
    const refused = await full.ask("/v1/live/stream");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("x-live-fallback")).toBe("poll");

    const fresh = gateway(() => Response.json({}, { headers: { "cache-control": "public, s-maxage=3" } }));
    expect((await fresh.ask("/v1/live/snapshot")).headers.get("cache-control")).toBe("public, s-maxage=3");
  });

  // admits: boundary-io: bad input stops here, and an absent service is a refusal a client can retry.
  test("refuses a bad view itself, and reports an unreachable service as a problem", async () => {
    const { ask, seen } = gateway();
    for (const path of ["/v1/live/snapshot?area=nope", "/v1/live/snapshot?area=D1&train=x", "/v1/live/stream?zoom=4", "/v1/live/areas/d1"]) {
      expect((await ask(path)).status).toBe(400);
    }
    expect((await ask("/v1/live/else")).status).toBe(404);
    expect(seen).toHaveLength(0);

    const down = await gateway(() => Promise.reject(new Error("binding detail"))).ask("/v1/live/snapshot");
    expect(down.status).toBe(503);
    expect(down.headers.get("retry-after")).toBe("5");
    const problem = await down.text();
    expect(problem).toContain('"code":"live_ingest_unavailable"');
    expect(problem).not.toContain("binding detail");
  });
});
