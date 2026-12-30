/**
 * Built-in workerd runtime tail guard for in-process multi-Worker E2E topologies.
 *
 * Attaches a local tail Worker (`open-gbr-e2e-runtime-tail`) to every Worker in the
 * topology and fails `dispose()` closed if workerd cancels a hung request, throws an
 * uncaught exception, or terminates an isolate unexpectedly.
 */

import {
  Response as MiniflareResponse,
  type Request as MiniflareRequest,
  type WorkerOptions,
} from "miniflare";

export const RUNTIME_TAIL_WORKER = "open-gbr-e2e-runtime-tail";

export interface TailLogEntry {
  readonly level: string;
  readonly message: string;
}

export interface TailEvent {
  readonly worker: string;
  readonly entrypoint: string | null;
  readonly rpcMethod: string | null;
  readonly url: string | null;
  readonly alarm: boolean;
  readonly outcome: string;
  readonly exceptions: readonly string[];
  readonly logs: readonly TailLogEntry[];
}

export type ExpectedRuntimeFailures = readonly RegExp[];

export const FATAL_TAIL_OUTCOMES: ReadonlySet<string> = new Set([
  "canceled",
  "exception",
  "exceededCpu",
  "exceededMemory",
  "internalError",
  "killSwitch",
  "loadShed",
  "daemonDown",
  "scriptNotFound",
  "unknown",
]);

export const FATAL_RUNTIME_LOG_PATTERNS: readonly RegExp[] = [
  /code had hung/i,
  /canceled this request/i,
  /IoContext timed out/i,
  /isolate (?:was )?(?:terminated|cancell?ed)/i,
];

const TAIL_SCRIPT = `
import { WorkerEntrypoint } from "cloudflare:workers";
export default class RuntimeTail extends WorkerEntrypoint {
  async tail(events) {
    const worker = this.ctx.props?.worker ?? "-";
    const items = events.map((e) => ({
      worker: e.scriptName ?? worker,
      entrypoint: e.entrypoint ?? null,
      rpcMethod: e.event !== null && typeof e.event === "object" && "rpcMethod" in e.event ? String(e.event.rpcMethod) : null,
      url: e.event !== null && typeof e.event === "object" && "request" in e.event && e.event.request ? String(e.event.request.url) : null,
      alarm: e.executionModel === "durableObject" && e.event !== null && typeof e.event === "object" && "scheduledTime" in e.event && !("cron" in e.event),
      outcome: String(e.outcome),
      exceptions: (e.exceptions ?? []).map((x) => String(x.name) + ": " + String(x.message)),
      logs: (e.logs ?? []).map((l) => ({
        level: String(l.level ?? "log"),
        message: Array.isArray(l.message) ? l.message.map(String).join(" ") : String(l.message ?? ""),
      })),
    }));
    await this.env.SINK.fetch("http://runtime-tail.local/", {
      method: "POST",
      body: JSON.stringify(items),
    });
  }
}
`;

export function runtimeTailWorker(sink: (events: readonly TailEvent[]) => void): WorkerOptions {
  return {
    config: {
      name: RUNTIME_TAIL_WORKER,
      compatibilityDate: "2026-07-01",
      env: {
        SINK: {
          type: "fetcher",
          handler: async (request: MiniflareRequest) => {
            const payload = (await request.json()) as readonly TailEvent[];
            sink(payload);
            return new MiniflareResponse(null, { status: 204 });
          },
        },
      },
      manifest: {
        mainModule: "runtime-tail.mjs",
        modules: {
          "runtime-tail.mjs": {
            type: "esm",
            contents: TAIL_SCRIPT,
          },
        },
      },
    },
  };
}

function describeEvent(event: TailEvent): string {
  const member = event.rpcMethod ?? (event.alarm ? "alarm" : null);
  const target = [event.entrypoint, member].filter((x) => x !== null).join(".");
  const where = target.length > 0 ? `${event.worker} ${target}` : event.worker;
  const detail = [event.url, ...event.exceptions].filter((x) => x !== null).join("; ");
  return `${where}: outcome ${event.outcome}${detail.length > 0 ? ` (${detail})` : ""}`;
}

function isSupersededAlarm(event: TailEvent): boolean {
  return event.alarm && event.outcome === "canceled" && event.exceptions.length === 0;
}

function isHangMessage(text: string): boolean {
  return FATAL_RUNTIME_LOG_PATTERNS.some((re) => re.test(text));
}

export function runtimeFailures(
  events: readonly TailEvent[],
  expected: ExpectedRuntimeFailures = [],
): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (isSupersededAlarm(event)) continue;
    if (FATAL_TAIL_OUTCOMES.has(event.outcome) || event.exceptions.some(isHangMessage)) {
      lines.push(`tail: ${describeEvent(event)}`);
    }
  }
  return lines.filter((line) => !expected.some((re) => re.test(line)));
}

export async function settleTail(
  lastArrival: () => number,
  quietMs = 250,
  maxMs = 3_000,
): Promise<void> {
  const start = Date.now();
  const deadline = start + maxMs;
  while (Date.now() < deadline && Date.now() - Math.max(start, lastArrival()) < quietMs) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
