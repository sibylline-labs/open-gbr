/** Runs the one engine container: starts it, replaces it after a deploy, stops it when switched off. */
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { HeraError } from "@sibylline-labs/hera/errors";
import { createFeedMonitor, readFeedHealth, setFeedEnabled } from "@open-gbr/live-rail";
import {
  ENGINE_PORT,
  FEED_SECRETS,
  LIVE_PATHS,
  LiveErrors,
  TIMETABLE_HOST,
  TIMETABLE_ORIGIN_VAR,
  type LiveHealthReply,
} from "./contract.ts";

/** Well past the one-minute keep-alive, so one missed run does not stop the engine. */
const IDLE_MS = 10 * 60_000;
/** Covers cold container starts (including emulated amd64 replay warm-up) without delaying healthy probes. */
const READY_WITHIN_MS = 30_000;
const PROBE_EVERY_MS = 200;
const PROBE_TIMEOUT_MS = 1_000;

export type EngineHostEnv = { readonly [K in (typeof FEED_SECRETS)[number]]?: string } & {
  /** The kill switch. Only the exact text `true` turns the service on. */
  readonly LIVE_INGEST_ENABLED?: string | undefined;
  readonly VERSION: { readonly id: string };
};

export interface EngineHost {
  readonly fetch: (request: Request) => Promise<Response>;
  /** Starts a stopped engine and stops one that has been switched off. */
  readonly keepAlive: () => Promise<void>;
}

const log = createHeraLogger({
  service: "open-gbr-live-ingest",
  events: ["live.engine_started", "live.engine_stopped", "live.engine_exited", "live.engine_unreachable"],
});

export const isEnabled = (env: Pick<EngineHostEnv, "LIVE_INGEST_ENABLED">): boolean => env.LIVE_INGEST_ENABLED === "true";

export function createEngineHost(
  container: Container,
  env: EngineHostEnv,
  {
    readyWithinMs = READY_WITHIN_MS,
    timetable,
  }: {
    readonly readyWithinMs?: number;
    /** Answers the engine's reads of the published timetable. Without it the engine runs without one. */
    readonly timetable?: () => Fetcher;
  } = {},
): EngineHost {
  const credentials = Object.fromEntries(FEED_SECRETS.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
  const isLive = Object.keys(credentials).length > 0;
  let isCurrent = false;
  let isReady = false;
  let starting: Promise<void> | undefined;

  const probe = async (): Promise<boolean> => {
    try {
      const reply = await container
        .getTcpPort(ENGINE_PORT)
        .fetch(new Request(`http://engine${LIVE_PATHS.health}`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }));
      await reply.body?.cancel();
      return reply.ok;
    } catch {
      return false;
    }
  };

  const start = async (): Promise<void> => {
    // A deploy leaves the old container running with its old image and settings.
    if (container.running && !isCurrent && (await container.inspect())?.labels.version !== env.VERSION.id) {
      await container.destroy();
    }
    isCurrent = true;
    let bootFailed = false;
    if (!container.running) {
      isReady = false;
      container.start({
        image: container.images.engine!,
        instance: "basic",
        enableInternet: isLive,
        env: timetable ? { ...credentials, [TIMETABLE_ORIGIN_VAR]: `http://${TIMETABLE_HOST}` } : credentials,
        labels: { version: env.VERSION.id },
      });
      // An intercept lasts until the container stops, so every start registers it again.
      if (timetable) await container.interceptOutboundHttp(TIMETABLE_HOST, timetable());
      log.sync.info("live.engine_started", { version: env.VERSION.id });
      container.monitor().then(
        () => log.sync.info("live.engine_exited"),
        (error: unknown) => {
          isReady = false;
          bootFailed = true;
          log.sync.warn("live.engine_exited", { error });
        },
      );
    }
    await container.setInactivityTimeout(IDLE_MS);
    const deadline = Date.now() + readyWithinMs;
    while (!isReady) {
      if (bootFailed) throw new Error("the engine exited before it answered");
      isReady = await probe();
      if (isReady) return;
      if (bootFailed) throw new Error("the engine exited before it answered");
      if (Date.now() > deadline) throw new Error("the engine did not answer in time");
      await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS));
    }
  };

  /** Callers that arrive together share one start. */
  const ensureUp = (): Promise<void> => (starting ??= start().finally(() => (starting = undefined)));

  const stop = async (): Promise<void> => {
    if (!container.running) return;
    await container.destroy();
    isReady = false;
    log.sync.info("live.engine_stopped");
  };

  const answerWithout = (request: Request, reason: "disabled" | "starting"): Response => {
    if (new URL(request.url).pathname === LIVE_PATHS.health) {
      const at = Date.now();
      const monitor = createFeedMonitor({ mode: isLive ? "live" : "simulated" });
      setFeedEnabled(monitor, reason !== "disabled");
      const reply: LiveHealthReply = { at, feed: readFeedHealth(monitor, at) };
      return Response.json(reply, { headers: { "cache-control": "no-store" } });
    }
    return HeraError.toResponse(
      reason === "disabled"
        ? LiveErrors.make("live_ingest_disabled")
        : LiveErrors.make("live_ingest_starting", { retryAfter: 5 }),
    );
  };

  return {
    fetch: async (request) => {
      if (!isEnabled(env)) {
        await stop();
        return answerWithout(request, "disabled");
      }
      try {
        if (!isReady || !container.running) await ensureUp();
        const { pathname, search } = new URL(request.url);
        // The reply is returned as it came: an accepted WebSocket would not survive being rebuilt.
        return await container.getTcpPort(ENGINE_PORT).fetch(new Request(`http://engine${pathname}${search}`, request));
      } catch (error) {
        isReady = false;
        log.sync.warn("live.engine_unreachable", { error });
        return answerWithout(request, "starting");
      }
    },
    keepAlive: () => (isEnabled(env) ? ensureUp() : stop()),
  };
}
