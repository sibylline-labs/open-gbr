import "@sibylline-labs/hera/testing/bun-preload";
import { beforeEach, describe, expect, test } from "bun:test";
import type { LiveIngestEnv } from "../src/index.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { default: worker, LiveEngine } = await import("../src/index.ts");
const { createEngineHost } = await import("../src/host.ts");

interface Start {
  readonly image: string;
  readonly instance: string;
  readonly enableInternet: boolean;
  readonly env: Record<string, string>;
  readonly labels: { readonly version: string };
}

/** Follows the documented container API: `start` returns before the port answers, and a stopped one answers nothing. */
class FakeContainer {
  running = false;
  readonly images = { engine: "registry.example/engine@sha256:1" };
  readonly starts: Start[] = [];
  readonly timeouts: number[] = [];
  readonly seen: Request[] = [];
  destroyed = 0;
  refusals = 0;
  onMonitor: (() => Promise<void>) | undefined;

  start(options: Start): void {
    if (this.running) throw new Error("container is already running");
    this.running = true;
    this.starts.push(options);
  }
  async destroy(): Promise<void> {
    this.running = false;
    this.destroyed++;
  }
  readonly intercepts: { readonly host: string; readonly handler: unknown }[] = [];
  async interceptOutboundHttp(host: string, handler: unknown): Promise<void> {
    this.intercepts.push({ host, handler });
  }
  async monitor(): Promise<void> {
    if (this.onMonitor !== undefined) return this.onMonitor();
  }
  async setInactivityTimeout(ms: number): Promise<void> {
    this.timeouts.push(ms);
  }
  async inspect() {
    return this.running ? { image: this.images.engine, labels: this.starts.at(-1)!.labels } : null;
  }
  getTcpPort() {
    return {
      fetch: async (request: Request) => {
        if (!this.running || this.refusals-- > 0) throw new Error("Container is not listening to port 8080");
        this.seen.push(request);
        return Response.json({ kind: "snapshot" }, { headers: { "cache-control": "public, s-maxage=3" } });
      },
    };
  }
}

let container: FakeContainer;
const names: string[] = [];

function environment(settings: Partial<LiveIngestEnv> = {}, version = "v1"): LiveIngestEnv {
  const env = { LIVE_INGEST_ENABLED: "true", VERSION: { id: version }, ...settings } as LiveIngestEnv;
  const engine = new LiveEngine({ container } as never, env);
  const getByName = (name: string) => {
    names.push(name);
    return engine;
  };
  return Object.assign(env, { ENGINE: { getByName } });
}

// Hera's guard wraps the runtime's context, which the handler's own type leaves out.
const runtime = worker as unknown as {
  fetch(request: Request, env: LiveIngestEnv, ctx: object): Promise<Response>;
  scheduled(controller: object, env: LiveIngestEnv, ctx: object): Promise<void>;
};
const ask = (env: LiveIngestEnv, path = "/v1/live/snapshot", headers = {}): Promise<Response> =>
  runtime.fetch(new Request(`https://live${path}`, { headers }), env, {});
const everyMinute = (env: LiveIngestEnv): Promise<void> => runtime.scheduled({}, env, {});

beforeEach(() => {
  container = new FakeContainer();
  names.length = 0;
});

describe("kill switch", () => {
  // admits: integration: switching off must end the feeds and the bill, not only hide the answers.
  test.each([
    ["false", "the next read", ask],
    ["false", "the next minute", everyMinute],
    ["TRUE", "the next read", ask],
    [undefined, "the next minute", everyMinute],
  ] as const)("set to %p, stops the engine on %s", async (value, _when, trigger) => {
    await everyMinute(environment());
    expect(container.running).toBe(true);

    const off = environment({ LIVE_INGEST_ENABLED: value });
    await trigger(off);
    expect(container.running).toBe(false);

    for (const path of ["/v1/live/snapshot", "/v1/live/stream", "/v1/live/areas/D1"]) {
      const refused = await ask(off, path);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ code: "live_ingest_disabled" });
    }
    const health = await ask(off, "/v1/live/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ feed: { mode: "simulated", health: "unavailable", reason: "disabled" } });
    expect(container.starts).toHaveLength(1);
    expect(container.destroyed).toBe(1);
  });
});

describe("the published timetable", () => {
  // admits: integration: the container has no bucket binding, so without the intercept and the origin the engine runs with no routes and says nothing.
  test("is handed to the engine at every start, through the host and not a credential", async () => {
    const gateway = { fetch: () => Promise.resolve(new Response()) };
    const env = environment();
    const engine = new LiveEngine({ container, exports: { TimetableGateway: () => gateway } } as never, { ...env, TIMETABLE_R2: { get: async () => null } });
    await engine.keepAlive();
    container.running = false;
    await engine.keepAlive();
    expect(container.intercepts).toEqual([
      { host: "timetable.internal", handler: gateway },
      { host: "timetable.internal", handler: gateway },
    ]);
    expect(container.starts[0]!.env).toEqual({ TIMETABLE_ORIGIN: "http://timetable.internal" });
  });

  // admits: integration: without a bucket binding the engine must not be told to look for a timetable.
  test("is not offered when the Worker has no bucket", async () => {
    await everyMinute(environment());
    expect(container.intercepts).toEqual([]);
    expect(container.starts[0]!.env).toEqual({});
  });
});

describe("the one engine", () => {
  // admits: integration: a second engine would split the marketplace's single consumer group in half.
  test("every caller reaches the same engine, started once on a basic instance", async () => {
    container.refusals = 2;
    const env = environment();
    await Promise.all([ask(env), ask(env), everyMinute(env)]);
    expect(new Set(names)).toEqual(new Set(["gb"]));
    expect(container.starts).toHaveLength(1);
    expect(container.starts[0]).toMatchObject({ image: container.images.engine, instance: "basic" });
    expect(container.timeouts.every((ms) => ms >= 5 * 60_000)).toBe(true);
  });

  // admits: integration: a running container keeps its old image and settings after a deploy unless it is replaced.
  test("a new Worker version replaces the running engine once", async () => {
    await everyMinute(environment({}, "v1"));
    const next = environment({}, "v2");
    await Promise.all([ask(next), ask(next), everyMinute(next)]);
    expect(container.starts.map(({ labels }) => labels.version)).toEqual(["v1", "v2"]);
    expect(container.destroyed).toBe(1);
  });

  // admits: integration: nothing else restarts a crashed engine, so both ways back have to work.
  test("an engine that died is started again by the next caller or the next minute", async () => {
    const env = environment();
    await ask(env);
    container.running = false;
    expect((await ask(env)).status).toBe(200);
    container.running = false;
    await everyMinute(env);
    expect(container.running).toBe(true);
    expect(container.starts).toHaveLength(3);
  });

  // admits: integration: the replay needs no network, and credentials must reach the engine and nothing else.
  test("has internet access only when it has credentials to use there", async () => {
    await everyMinute(environment());
    expect(container.starts[0]).toMatchObject({ enableInternet: false, env: {} });

    const env = environment({ NROD_STOMP: "login" }, "v2");
    await everyMinute(env);
    expect(container.starts[1]).toMatchObject({ enableInternet: true, env: { NROD_STOMP: "login" } });
    expect(await (await ask(env, "/healthz")).text()).not.toContain("login");
  });

  // admits: integration: a caller must not hang while the engine boots, and health must still answer.
  test("answers `starting` when the engine does not come up in time", async () => {
    container.refusals = Number.POSITIVE_INFINITY;
    const host = createEngineHost(container as never, environment(), { readyWithinMs: 20 });
    const refused = await host.fetch(new Request("https://live/v1/live/snapshot"));
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("5");
    expect(await refused.json()).toMatchObject({ code: "live_ingest_starting" });
    const health = await host.fetch(new Request("https://live/v1/live/health"));
    expect(await health.json()).toMatchObject({
      feed: { health: "unavailable", reason: "connecting" },
    });
  });

  // admits: integration: a container that crashes during startup must fail fast instead of waiting out the readiness deadline, and a later call must restart it.
  test("answers `starting` immediately when the engine exits during startup", async () => {
    container.refusals = Number.POSITIVE_INFINITY;
    container.onMonitor = () => Promise.reject(new Error("container exited"));
    const host = createEngineHost(container as never, environment(), { readyWithinMs: 5_000 });
    const started = performance.now();
    const refused = await host.fetch(new Request("https://live/v1/live/snapshot"));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("5");
    expect(await refused.json()).toMatchObject({ code: "live_ingest_starting" });

    container.onMonitor = undefined;
    container.running = false;
    container.refusals = 0;
    expect((await host.fetch(new Request("https://live/v1/live/snapshot"))).status).toBe(200);
  });

  // admits: integration: the engine counts viewers by address, so the header has to survive the hop.
  test("passes the path, query and caller's address through, and caching with them", async () => {
    const reply = await ask(environment(), "/v1/live/snapshot?area=D1", { "cf-connecting-ip": "203.0.113.9" });
    const { url, headers } = container.seen.at(-1)!;
    expect(new URL(url).pathname + new URL(url).search).toBe("/v1/live/snapshot?area=D1");
    expect(headers.get("cf-connecting-ip")).toBe("203.0.113.9");
    expect(reply.headers.get("cache-control")).toBe("public, s-maxage=3");
  });
});
