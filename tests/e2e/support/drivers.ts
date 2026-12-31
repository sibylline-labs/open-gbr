/** Test-only Workers that stand beside the built ones. Reach one with `topology.route(name, …)`. */
import type { WorkerOptions } from "miniflare";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";

const DATE = "2026-07-01";
type Env = Readonly<Record<string, unknown>>;

const worker = (name: string, contents: string, env: Env): WorkerOptions =>
  ({
    config: {
      name,
      compatibilityDate: DATE,
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents } } },
      env,
    },
  }) as WorkerOptions;

export const INTERNAL_GATEWAY = "internal-gateway-driver";

/** Stands where the web Worker does: it passes each request, upgrades too, to the gateway's internal entrypoint. */
export const internalGateway: WorkerOptions = worker(
  INTERNAL_GATEWAY,
  "export default { fetch: (request, env) => env.GATEWAY.fetch(request) };",
  { GATEWAY: { type: "worker", worker: "open-gbr-gateway", exportName: "InternalGatewayEntrypoint" } },
);

/** The gateway as the web Worker reaches it. The topology must hold `internalGateway`. */
export const insideGateway = (topology: TopologyHandle) => ({
  fetch: (path: string, init?: RequestInit) => topology.route(INTERNAL_GATEWAY, path, init),
});

/** Bundles a Worker written in TypeScript from its source file. */
export async function driverFrom(name: string, entry: string, env: Env = {}): Promise<WorkerOptions> {
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm", external: ["cloudflare:*", "node:*"] });
  return worker(name, await built.outputs[0]!.text(), env);
}
