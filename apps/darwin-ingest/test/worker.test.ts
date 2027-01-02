import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { fixtureBoard } from "../src/fixture.ts";
import type { DarwinSourceEnv } from "../src/source.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { Effect } = await import("effect");
const { Hera } = await import("@sibylline-labs/hera");
const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const {
  OPEN_GBR_DEFAULT_ORG_ID,
  TisDelayRepayEntrypoint,
  TisEntrypoint,
  TisLedger,
  attestTicketRequest,
} = await import("../../tis/src/index.ts");
const { makeLogger, publishDelays } = await import("../src/events.ts");
const { makeDarwin, makeDelaysDoor } = await import("../src/service.ts");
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
  // admits: integration: every offline board must be marked as a fixture, list only trains that call where asked, and refuse a code no station has.
  test("serves a marked sample board for any station when no key is set", async () => {
    const entrypoint = boundEntrypoint({});
    expect(await entrypoint.board({ crs: "PAD" as never, to: "CDF" as never, rows: 10 })).toMatchObject({
      ok: true,
      value: { source: "fixture", services: [{ delay: { minutes: 17, basis: "arrival" } }, { delay: null }] },
    });
    for (const [crs, to] of [["MAN", "LDS"], ["PNZ", "PLY"], ["THS", undefined]] as const) {
      const reply = await entrypoint.board({ crs: crs as never, ...(to ? { to: to as never } : {}), rows: 5 });
      if (!reply.ok) throw new Error(`${crs}: ${reply.code}`);
      expect(reply.value).toMatchObject({ source: "fixture", crs });
      // The model stops overnight, so a run near midnight can have no trains left to list.
      for (const service of reply.value.services) {
        expect(service.scheduledDeparture).toMatch(/^\d\d:\d\d$/);
        if (to) expect(service.alightingCrs).toBe(to);
      }
    }
    expect(await entrypoint.board({ crs: "QQQ" as never, rows: 10 })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("rail-events queue", () => {
  // admits: integration: poll, queue wire format, decode and rail-core must agree for each band to reach the exact pence.
  test("carries each polled delay to its exact Delay Repay amount", async () => {
    const queue = recordingQueue();
    const scheduled = worker.scheduled as (...args: ReadonlyArray<unknown>) => Promise<void>;
    await scheduled({}, { RAIL_EVENTS: queue }, { waitUntil() {} });

    const lines: Array<Record<string, unknown>> = [];
    const door = makeDelaysDoor(makeDarwin(makeLogger((_line, entry) => void lines.push({ ...entry }))));
    let acked = 0;
    const messages = queue.sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(0), attempts: 1, body }));
    await door({ queue: "rail-events", messages, ackAll: () => void acked++, retryAll: () => {} } as never, { RAIL_EVENTS: queue as never });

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
      handler: () => publishDelays(["QQQ", "PAD"], makeBoardSource({}), queue, makeLogger(() => {})),
    })();
    expect(result).toMatchObject({ ok: true, value: { published: 4, failed: 1 } });
  });

  // admits: integration: proves delaysDoor invokes real TisDelayRepayEntrypoint.delayRepay into SQLite TisLedger DO, settles exact integer pence, dedupes duplicate eventId deliveries, and retries batch fail-closed on RPC outage.
  test("dispatches delayed services to TisDelayRepayEntrypoint.delayRepay idempotently and retries on RPC failure", async () => {
    const doHarness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: OPEN_GBR_DEFAULT_ORG_ID,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as never,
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

    const tisEnv = { TIS_ATTESTATION_KEY: "test-attestation-key", TisLedger: fakeNs };
    const tisIssue = Reflect.construct(TisEntrypoint, [{}, tisEnv]) as InstanceType<typeof TisEntrypoint>;
    const tisDelayRepay = Reflect.construct(TisDelayRepayEntrypoint, [{}, tisEnv]) as InstanceType<
      typeof TisDelayRepayEntrypoint
    >;

    // Issue a real PAD -> CDF £60.20 (6020p) ticket matching the fixture board date (2026-12-21)
    // and a second same-route ticket for another travel day that must not be settled.
    const issueForDate = async (sequence9: string, validDate: string) => {
      const signedIssue = await Effect.runPromise(
        attestTicketRequest(tisEnv.TIS_ATTESTATION_KEY, "issue", OPEN_GBR_DEFAULT_ORG_ID, {
          quote: {
            reconcileKey: `rk-darwin-e2e-${sequence9}`,
            sequence9,
            couponType: "single",
            validDate,
            fulfilmentMethod: "eticket",
            retailerId: "open-gbr-gateway",
            isReturnTicket: false,
            delayRepayScheme: "dr15",
            legs: [
              {
                originCrs: "PAD",
                destinationCrs: "CDF",
                farePence: 6020,
                ticketType: "SSS",
                tocShares: [{ tocCode: "GW", weight: 1 }],
              },
            ],
          },
          mandate: {
            mandateId: "mnd_darwin_e2e",
            maxPence: 6500,
            allowedOriginCrs: "PAD",
            allowedDestinationCrs: "CDF",
          },
        }),
      );
      const issued = await tisIssue.issue(OPEN_GBR_DEFAULT_ORG_ID, signedIssue);
      expect(issued.ok).toBe(true);
    };
    await issueForDate("DRW000001", "2026-12-21");
    await issueForDate("DRW000002", "2027-01-12");

    // Poll fixture PAD departures onto rail-events queue.
    const queue = recordingQueue();
    const scheduled = worker.scheduled as (...args: ReadonlyArray<unknown>) => Promise<void>;
    await scheduled({}, { RAIL_EVENTS: queue }, { waitUntil() {} });
    expect(queue.sent.length).toBe(4);

    // Deliver the batch to delaysDoor with real TisDelayRepayEntrypoint bound.
    const settledLogs: Array<Record<string, unknown>> = [];
    const door = makeDelaysDoor(
      makeDarwin(
        makeLogger((_line, entry) => {
          if (entry.event === "darwin.delay_repay_settled") settledLogs.push({ ...entry });
        }),
      ),
    );

    let acked = 0;
    let retried = 0;
    const messages = queue.sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(0), attempts: 1, body }));
    await door(
      { queue: "rail-events", messages, ackAll: () => void acked++, retryAll: () => void retried++ } as never,
      { RAIL_EVENTS: queue as never, TIS: tisDelayRepay, TIS_ATTESTATION_KEY: tisEnv.TIS_ATTESTATION_KEY },
    );

    expect(acked).toBe(1);
    expect(retried).toBe(0);
    expect(settledLogs).toHaveLength(4);

    // Only the 2026-12-21 PAD -> CDF fixture train (16 min late = 15m band = 25% of 6020p = 1505p) settles; the 2027-01-12 ticket does not.
    const summaryAfterFirst = await doHarness.instance.getLedgerSummary();
    expect(summaryAfterFirst.ticketCount).toBe(2);
    expect(summaryAfterFirst.claimCount).toBe(1);
    expect(summaryAfterFirst.balanced).toBe(true);
    expect(summaryAfterFirst.totalDebitPence).toBe(6020 * 2 + 1505);

    // Replay the exact same queue batch (at-least-once delivery, identical eventIds): zero double-payout.
    settledLogs.length = 0;
    await door(
      { queue: "rail-events", messages, ackAll: () => void acked++, retryAll: () => void retried++ } as never,
      { RAIL_EVENTS: queue as never, TIS: tisDelayRepay, TIS_ATTESTATION_KEY: tisEnv.TIS_ATTESTATION_KEY },
    );
    expect(acked).toBe(2);
    expect(settledLogs.reduce((sum, l) => sum + Number(l["totalDeltaPence"] ?? 0), 0)).toBe(0);
    expect(settledLogs.reduce((sum, l) => sum + Number(l["duplicateCount"] ?? 0), 0)).toBe(1);

    const summaryAfterReplay = await doHarness.instance.getLedgerSummary();
    expect(summaryAfterReplay.claimCount).toBe(1);
    expect(summaryAfterReplay.totalDebitPence).toBe(6020 * 2 + 1505);

    // Fail-closed: if TisDelayRepayEntrypoint returns 503, queueDoor retries the batch instead of acking.
    let failAck = 0;
    let failRetry = 0;
    await door(
      { queue: "rail-events", messages, ackAll: () => void failAck++, retryAll: () => void failRetry++ } as never,
      {
        RAIL_EVENTS: queue as never,
        TIS_ATTESTATION_KEY: tisEnv.TIS_ATTESTATION_KEY,
        TIS: {
          delayRepay: async () => ({
            ok: false as const,
            status: 503 as const,
            code: "tis_unavailable" as const,
            error: "tis_unavailable" as const,
            message: "Simulated TIS outage",
          }),
        },
      },
    );
    expect(failAck).toBe(0);
    expect(failRetry).toBe(1);
  });

  // admits: integration: proves queue consumer never acks unattested or rejected Delay Repay batches and aligns /healthz with isAttestationKeyConfigured.
  test("retries rail-events batch fail-closed when TIS_ATTESTATION_KEY is missing or mismatched and reports attestationConfigured on /healthz", async () => {
    const queue = recordingQueue();
    const scheduled = worker.scheduled as (...args: ReadonlyArray<unknown>) => Promise<void>;
    await scheduled({}, { RAIL_EVENTS: queue }, { waitUntil() {} });
    const messages = queue.sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(0), attempts: 1, body }));
    const door = makeDelaysDoor(makeDarwin(makeLogger(() => {})));

    let tisCalls = 0;
    const spyTis = {
      delayRepay: async () => {
        tisCalls += 1;
        return { ok: false as const, status: 503 as const, code: "tis_unavailable" as const, error: "tis_unavailable" as const, message: "should not be called" };
      },
    };
    for (const weak of [undefined, "", "short", " ".repeat(32)]) {
      let acked = 0;
      let retried = 0;
      await door(
        { queue: "rail-events", messages, ackAll: () => void acked++, retryAll: () => void retried++ } as never,
        { RAIL_EVENTS: queue as never, TIS: spyTis, ...(weak === undefined ? {} : { TIS_ATTESTATION_KEY: weak }) },
      );
      expect([acked, retried, tisCalls]).toEqual([0, 1, 0]);
    }

    // Mismatched key reaches real TisDelayRepayEntrypoint, which refuses 403 and causes queueDoor to retry.
    const realTis = Reflect.construct(TisDelayRepayEntrypoint, [{}, { TIS_ATTESTATION_KEY: "test-attestation-key" }]) as InstanceType<typeof TisDelayRepayEntrypoint>;
    let wrongAck = 0;
    let wrongRetry = 0;
    await door(
      { queue: "rail-events", messages, ackAll: () => void wrongAck++, retryAll: () => void wrongRetry++ } as never,
      { RAIL_EVENTS: queue as never, TIS: realTis, TIS_ATTESTATION_KEY: "different-attestation-key" },
    );
    expect([wrongAck, wrongRetry]).toEqual([0, 1]);

    for (const [key, expected] of [[undefined, false], ["", false], ["short", false], [" ".repeat(32), false], ["test-attestation-key", true]] as const) {
      const response = await (Reflect.apply(worker.fetch, worker, [
        new Request("https://open-gbr-darwin-ingest/healthz"),
        { TIS_ATTESTATION_KEY: key },
        { waitUntil() {}, passThroughOnException() {} },
      ]) as Promise<Response>);
      expect(((await response.json()) as { attestationConfigured: boolean }).attestationConfigured).toBe(expected);
    }
  });
});
