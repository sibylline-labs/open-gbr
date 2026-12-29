import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { fixtureBoard } from "../src/fixture.ts";
import type { DarwinSourceEnv } from "../src/source.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { Hera } = await import("@sibylline-labs/hera");
const { makeDelaysDoor, makeLogger, publishDelays } = await import("../src/events.ts");
const { makeBoardSource } = await import("../src/source.ts");
const { DarwinEntrypoint, default: worker } = await import("../src/index.ts");
const KEY = "rdm-consumer-key-abc123";

function readBoard(env: DarwinSourceEnv, fetchImpl: (url: string, init: RequestInit) => Response) {
  const source = makeBoardSource(env, (async (url: string, init: RequestInit) => fetchImpl(url, init)) as unknown as typeof fetch);
  return Hera.rpcMethod({ name: "read", service: "test", handler: () => source({ crs: "PAD" as never, rows: 5 }) })();
}

const boundEntrypoint = (env: object) => new DarwinEntrypoint({} as never, env as never);

function recordingQueue() {
  const sent: Array<unknown> = [];
  return { sent, send: async (body: unknown) => void sent.push(body) };
}

describe("live Darwin client", () => {
  // admits: boundary-io: the request shape is RDM's contract and only the wire shows it.
  test("asks RDM for the station with the consumer key header", async () => {
    let seen: { url: string; key: string | null } | undefined;
    const reply = await readBoard({ RDM_DARWIN_API_KEY: `${KEY}\n` }, (url, init) => {
      seen = { url, key: new Headers(init.headers).get("x-apikey") };
      return Response.json({ ...fixtureBoard({ rows: 5 }), busServices: null });
    });
    expect(seen?.key).toBe(KEY);
    expect(seen?.url).toEndWith("/GetDepBoardWithDetails/PAD?numRows=5");
    expect(reply).toMatchObject({ ok: true, value: { source: "live" } });
  });

  // admits: boundary-io: a vendor error page can echo the request, so the key could leave through an error or a log line.
  test("never lets the key out, whatever Darwin answers", async () => {
    const lines: Array<string> = [];
    const original = { log: console.log, warn: console.warn, error: console.error };
    Object.assign(console, Object.fromEntries(Object.keys(original).map((k) => [k, (...a: unknown[]) => lines.push(JSON.stringify(a))])));
    try {
      const echoed = `denied for ${KEY}`;
      const replies: Array<[() => Response, number]> = [
        [() => new Response(echoed, { status: 401 }), 502],
        [() => new Response(echoed, { status: 429 }), 503],
        [() => Response.json({ generatedAt: echoed }), 502],
        [() => new Response(null, { status: 302, headers: { location: `https://x.test/${KEY}` } }), 502],
        [() => { throw new Error(echoed); }, 502],
      ];
      for (const [answer, status] of replies) {
        const reply = await readBoard({ RDM_DARWIN_API_KEY: KEY }, answer);
        expect(reply).toMatchObject({ ok: false, status });
        lines.push(JSON.stringify(reply));
      }
    } finally {
      Object.assign(console, original);
    }
    expect(lines.join("\n")).not.toContain(KEY);
  });
});

describe("offline mode", () => {
  // admits: integration: fixture data must be marked as such, and must not stand in for stations it does not cover.
  test("serves the marked Paddington fixture only when no key is set", async () => {
    const entrypoint = boundEntrypoint({});
    expect(await entrypoint.board({ crs: "PAD" as never, to: "CDF" as never, rows: 10 })).toMatchObject({
      ok: true,
      value: { source: "fixture", services: [{ delay: { minutes: 17, basis: "arrival" } }, { delay: null }] },
    });
    expect(await entrypoint.board({ crs: "KGX" as never, rows: 10 })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("rail-events queue", () => {
  // admits: integration: poll, queue wire format, decode and rail-core must agree for each band to reach the exact pence.
  test("carries each polled delay to its exact Delay Repay amount", async () => {
    const queue = recordingQueue();
    const scheduled = worker.scheduled as (...args: ReadonlyArray<unknown>) => Promise<void>;
    await scheduled({}, { RAIL_EVENTS: queue }, { waitUntil() {} });

    const lines: Array<Record<string, unknown>> = [];
    const door = makeDelaysDoor(makeLogger((_line, entry) => void lines.push({ ...entry })));
    let acked = 0;
    const messages = queue.sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(0), attempts: 1, body }));
    await door({ queue: "rail-events", messages, ackAll: () => void acked++, retryAll: () => {} } as never, {});

    expect(acked).toBe(1);
    expect(lines.map((l) => [l["delayMinutes"], l["bandMinutes"], l["refundPence"]])).toEqual([
      [16, 15, 2_500],
      [39, 30, 5_000],
      [65, 60, 10_000],
      [124, 120, 10_000],
    ]);
  });

  // admits: integration: one station's outage must not stop the others being published.
  test("publishes the healthy stations when one fails", async () => {
    const queue = recordingQueue();
    const result = await Hera.rpcMethod({
      name: "poll",
      service: "test",
      handler: () => publishDelays(["KGX", "PAD"], makeBoardSource({}), queue, makeLogger(() => {})),
    })();
    expect(result).toMatchObject({ ok: true, value: { published: 4, failed: 1 } });
  });
});
