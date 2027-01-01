/**
 * Builds all 10 Open GBR Cloudflare Workers via the official `cf build` CLI
 * (`cloudflare.config.ts` + `@cloudflare/vite-plugin`, zero `wrangler` and zero `.wrangler*` writes)
 * and verifies that every Worker emitted a valid Cloudflare Build Output v1 bundle.
 *
 * Usage:
 *   bun scripts/build-workers.ts                # build and verify all 10 Workers
 *   bun scripts/build-workers.ts apps/gateway   # build and verify only the Workers named
 *   bun scripts/build-workers.ts --check        # verify existing build outputs without rebuilding
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface BuiltWorkerInfo {
  readonly appDir: string;
  readonly workerName: string;
  readonly outputDir: string;
  readonly configPath: string;
  readonly bundleDir: string;
  readonly mainModule: string;
  readonly assetsDir: string | undefined;
}

export const WORKER_APPS = [
  "apps/web",
  "apps/gateway",
  "apps/journey",
  "apps/darwin-ingest",
  "apps/tis",
  "apps/accounts",
  "apps/clients",
  "apps/campaign",
  "apps/chat",
  "apps/live-ingest",
] as const;

/** Building one of these also builds its container image, which needs a running Docker daemon. */
export const CONTAINER_APPS: readonly string[] = ["apps/live-ingest"];

const ROOT = resolve(import.meta.dir, "..");
const CF_BIN = join(ROOT, "node_modules", ".bin", "cf");

function findForbiddenWranglerEntries(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".cloudflare") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.name.startsWith(".wrangler") || /^wrangler\.(toml|json|jsonc)$/i.test(entry.name)) {
      acc.push(full);
      continue;
    }
    if (entry.isDirectory()) {
      findForbiddenWranglerEntries(full, acc);
    }
  }
  return acc;
}

export function readBuiltWorkerInfo(appRelDir: string, repoRoot: string = ROOT): BuiltWorkerInfo {
  const appDir = resolve(repoRoot, appRelDir);
  const outputDir = join(appDir, ".cloudflare", "output", "v1", "workers", "default");
  const configPath = join(outputDir, "worker.config.json");
  if (!existsSync(configPath)) {
    throw new Error(`Missing Cloudflare Build Output config for ${appRelDir}: ${configPath}`);
  }
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
    readonly name?: unknown;
    readonly manifest?: { readonly mainModule?: unknown };
  };
  if (typeof parsed.name !== "string" || parsed.name.length === 0) {
    throw new Error(`Build Output ${configPath} is missing a valid worker 'name'`);
  }
  const mainModule = parsed.manifest?.mainModule;
  if (typeof mainModule !== "string" || mainModule.length === 0) {
    throw new Error(`Build Output ${configPath} is missing 'manifest.mainModule'`);
  }
  const bundleDir = join(outputDir, "bundle");
  const mainPath = join(bundleDir, mainModule);
  if (!existsSync(mainPath)) {
    throw new Error(`Build Output for ${appRelDir} is missing bundled entry ${mainPath}`);
  }
  const candidateAssets = join(outputDir, "assets");
  const assetsDir = existsSync(candidateAssets) ? candidateAssets : undefined;
  return {
    appDir,
    workerName: parsed.name,
    outputDir,
    configPath,
    bundleDir,
    mainModule,
    assetsDir,
  };
}

export function hasAllBuiltWorkers(
  apps: readonly string[] = WORKER_APPS,
  repoRoot: string = ROOT,
): boolean {
  for (const appRelDir of apps) {
    try {
      readBuiltWorkerInfo(appRelDir, repoRoot);
    } catch {
      return false;
    }
  }
  return true;
}

export function buildWorkerApp(appRelDir: string, repoRoot: string = ROOT): BuiltWorkerInfo {
  const appDir = resolve(repoRoot, appRelDir);
  const cfConfig = join(appDir, "cloudflare.config.ts");
  if (!existsSync(cfConfig)) {
    throw new Error(`Missing ${cfConfig}`);
  }
  const bin = existsSync(CF_BIN) ? CF_BIN : "cf";
  const res = spawnSync(bin, ["build", "--quiet"], {
    cwd: appDir,
    env: { ...process.env, CI: "true" },
    encoding: "utf8",
  });
  if (res.status !== 0) {
    const details = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
    throw new Error(`cf build failed for ${appRelDir} (exit ${res.status ?? 1}):\n${details}`);
  }
  return readBuiltWorkerInfo(appRelDir, repoRoot);
}

export function buildAllWorkers(
  apps: readonly string[] = WORKER_APPS,
  repoRoot: string = ROOT,
): readonly BuiltWorkerInfo[] {
  const built: BuiltWorkerInfo[] = [];
  for (const appRelDir of apps) {
    built.push(buildWorkerApp(appRelDir, repoRoot));
  }
  const forbidden = findForbiddenWranglerEntries(repoRoot);
  if (forbidden.length > 0) {
    throw new Error(`Forbidden wrangler artifact(s) found after cf build: ${forbidden.join(", ")}`);
  }
  return built;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const named = args.filter((arg) => arg !== "--check");
  const unknown = named.filter((app) => !(WORKER_APPS as readonly string[]).includes(app));
  if (unknown.length > 0) {
    console.error(`build-workers: unknown ${unknown.join(", ")} (expected: --check or ${WORKER_APPS.join(", ")})`);
    process.exit(2);
  }
  const apps: readonly string[] = named.length > 0 ? named : WORKER_APPS;
  const t0 = performance.now();
  const built = checkOnly
    ? apps.map((app) => readBuiltWorkerInfo(app))
    : buildAllWorkers(apps);
  const elapsedMs = Math.round(performance.now() - t0);
  for (const item of built) {
    const assetsTag = item.assetsDir ? " + assets" : "";
    console.log(`  OK: ${item.workerName} (${item.mainModule}${assetsTag})`);
  }
  console.log(`  OK: cf build verified ${built.length}/${apps.length} Workers (${elapsedMs}ms, zero wrangler)`);
}
