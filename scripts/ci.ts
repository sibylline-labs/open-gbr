/**
 * Unified CI pipeline: `bun scripts/ci.ts [--all | --only <gate,...> | --skip <gate,...> | --list | --help]`.
 *
 * Offload: when `ERIS_CI_REMOTE_CMD` is set, this script runs that command
 * instead and exits with its status. The command is split on whitespace (no
 * shell) and receives this script's own arguments, run from the repository root;
 * with `ERIS_CI_REMOTE_REPO_ARG=1` it receives `--repo <repoRoot>` first. The
 * hook is inert when `ERIS_IN_REMOTE_POD=1`, `GITHUB_ACTIONS=true`, or
 * `ERIS_CI_REMOTE` is `0`/`false`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CONTAINER_APPS, WORKER_APPS } from "./build-workers.ts";

type Env = Record<string, string | undefined>;

export interface GateOutput {
  readonly exitCode: number;
  readonly text: string;
}

interface Context {
  readonly root: string;
  readonly env: Env;
  /** `--shard i/n`: which slice of the browser tests this run owns. */
  readonly shard?: { readonly index: number; readonly count: number };
}

const IGNORE = new Set(["node_modules", ".git", "dist", "dst", ".cloudflare", ".output"]);
const RETIRED_FILE_RE = /^(wrangler\.(toml|json|jsonc)|eris\.ya?ml|pragma(\.boundaries)?\.ya?ml)$/i;
/** Written in parts so this file passes its own scan. */
const PRIVATE_KEY_RE = new RegExp(`\\b(${["SKW", "FLUID", "ENG", "HYP", "SDK"].join("|")})-\\d+\\b`);

const bin = (name: string, dir: string): string => join(dir, "node_modules", ".bin", name);

/** A test file that imports the shared browser helpers boots Chrome and its own Workers. */
const BROWSER_IMPORT_RE = /^\s*(?:import|export)\b[^\n]*\bfrom "\.\/(browser|live-page)(\.ts)?"/m;

/** The files `bun test` itself picks up: `*.test.*`, `*_test.*`, `*.spec.*` and `*_spec.*` (any case) with the extensions Bun accepts: `.js .jsx .ts .tsx .mjs .cjs .mts .cts`. */
export const TEST_FILE_RE = /[._](test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;

/** Every file `bun test` would pick up under `apps`, `packages`, and `scripts`, as `./`-prefixed repo paths in a stable order. */
export function testFiles(root: string): { readonly unit: readonly string[]; readonly browser: readonly string[] } {
  const unit: string[] = [];
  const browser: string[] = [];
  for (const top of ["apps", "packages", "scripts"]) {
    const dir = join(root, top);
    if (!existsSync(dir)) continue;
    for (const full of walk(dir).toSorted()) {
      if (!TEST_FILE_RE.test(full)) continue;
      (BROWSER_IMPORT_RE.test(readFileSync(full, "utf8")) ? browser : unit).push(`./${relative(root, full)}`);
    }
  }
  return { unit, browser };
}

/** Relative runtime weights for the heaviest browser test files so shards finish close together. */
const BROWSER_SHARD_WEIGHT: Readonly<Record<string, number>> = {
  "./apps/web/test/ui-layout.test.ts": 6,
  "./apps/web/test/saved-travel.test.ts": 2,
  "./apps/web/test/pending-orders.test.ts": 2,
};

/** Shard `index` of `count` (1-based) by greedy longest-processing-time bin packing: every file falls in exactly one shard. */
export function shardOf(files: readonly string[], index: number, count: number): readonly string[] {
  const bins: { load: number; files: string[] }[] = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  const ranked = [...files].toSorted(
    (a, b) => (BROWSER_SHARD_WEIGHT[b] ?? 1) - (BROWSER_SHARD_WEIGHT[a] ?? 1) || a.localeCompare(b),
  );
  for (const file of ranked) {
    let best = 0;
    for (let i = 1; i < count; i++) {
      if (bins[i]!.load < bins[best]!.load) best = i;
    }
    bins[best]!.load += BROWSER_SHARD_WEIGHT[file] ?? 1;
    bins[best]!.files.push(file);
  }
  return bins[index - 1]?.files.toSorted() ?? [];
}

async function runTests(ctx: Context, pick: (files: ReturnType<typeof testFiles>) => readonly string[]): Promise<GateOutput> {
  const files = pick(testFiles(ctx.root));
  if (files.length === 0) return { exitCode: 1, text: "  FAIL: no test files selected\n" };
  return run(ctx, [process.execPath, "test", ...files]);
}

async function run({ root, env }: Context, cmd: readonly string[], cwd = root): Promise<GateOutput> {
  try {
    const proc = Bun.spawn([...cmd], { cwd, env: { ...env, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, text: stdout + stderr };
  } catch (error) {
    return { exitCode: 127, text: `${cmd[0]}: not runnable (${error instanceof Error ? error.message : String(error)})\n` };
  }
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.name.startsWith(".wrangler")) {
      acc.push(full);
      continue;
    }
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile()) acc.push(full);
  }
  return acc;
}

function checkRetiredAndScrub(root: string): GateOutput {
  const files = walk(root);
  const errors: string[] = [];
  for (const full of files) {
    const rel = relative(root, full);
    const base = rel.split("/").pop() ?? "";
    if (base.startsWith(".wrangler")) {
      errors.push(`retired wrangler state directory forbidden: ${rel}`);
      continue;
    }
    if (RETIRED_FILE_RE.test(base)) {
      errors.push(`retired config forbidden: ${rel} (use pragma.ts and cloudflare.config.ts)`);
    }
    if (rel.startsWith("thoughts/")) {
      errors.push(`private planning directory forbidden in public repo: ${rel}`);
    }
    if (rel === "scripts/ci.ts" || rel === "bun.lock") continue;
    if (statSync(full).size > 250_000) continue;
    const text = readFileSync(full, "utf8");
    const match = text.match(PRIVATE_KEY_RE);
    if (match) {
      errors.push(`private tracker key "${match[0]}" found in public file: ${rel}`);
    }
  }
  if (errors.length > 0) {
    return { exitCode: 1, text: `${errors.map((err) => `  FAIL: ${err}`).join("\n")}\n` };
  }
  return { exitCode: 0, text: "  OK: retired-configs & public-scrub\n" };
}

/** `ast-grep test` exits 0 when a rule-test names a rule that does not exist, so that is read from its output. */
export async function runAstGrepGate(root: string, env: Env): Promise<GateOutput> {
  const ctx = { root, env };
  const test = await run(ctx, ["ast-grep", "test", "-c", "sgconfig.yml", "--skip-snapshot-tests"]);
  const orphan = test.text.includes("Configuration not found!");
  const scan = await run(ctx, ["ast-grep", "scan", "-c", "sgconfig.yml"]);
  return { exitCode: test.exitCode || (orphan ? 1 : scan.exitCode), text: test.text + scan.text };
}

/** Boots the live engine's image behind the gateway in workerd. Like `e2e-topology`, it needs a Docker daemon. */
async function runLiveContainerGate(ctx: Context): Promise<GateOutput> {
  const built = await run(ctx, [process.execPath, "scripts/build-workers.ts", "apps/gateway", ...CONTAINER_APPS]);
  if (built.exitCode !== 0) return built;
  const tested = await run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/live.e2e.test.ts"]);
  return { exitCode: tested.exitCode, text: built.text + tested.text };
}

const GATES = {
  "public-scrub": async (ctx) => checkRetiredAndScrub(ctx.root),
  surfaces: (ctx) => run(ctx, [process.execPath, "scripts/check-surfaces.ts"]),
  typecheck: (ctx) => run(ctx, [bin("tsc", ctx.root), "--noEmit"]),
  oxlint: (ctx) => run(ctx, [bin("oxlint", ctx.root), "--deny-warnings"]),
  "ast-grep": (ctx) => runAstGrepGate(ctx.root, ctx.env),
  "pragma-snapshot": (ctx) => run(ctx, [process.execPath, "scripts/sync-pragma-snapshot.ts", "--check"]),
  "audit-docs": (ctx) => run(ctx, [process.execPath, "scripts/audit-docs.ts", "--check"]),
  "openapi-fresh": (ctx) => run(ctx, [process.execPath, "scripts/openapi.ts", "--check"]),
  "pragma-lint": (ctx) => run(ctx, [bin("pragma", ctx.root), "lint", ".", "--strict"]),
  "cf-build": (ctx) =>
    run(ctx, [process.execPath, "scripts/build-workers.ts", ...WORKER_APPS.filter((app) => !CONTAINER_APPS.includes(app))]),
  // Every test file that does not boot Chrome.
  test: (ctx) => runTests(ctx, (files) => files.unit),
  // The Chrome page tests, each on its own Workers, so shards can run as parallel jobs.
  "test-browser": (ctx) =>
    runTests(ctx, (files) => (ctx.shard ? shardOf(files.browser, ctx.shard.index, ctx.shard.count) : files.browser)),
  // Boots every Worker, the live one included, and that one builds and starts only beside a Docker daemon.
  "e2e-topology": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/topology.e2e.test.ts"]),
  "e2e-web-meta": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/web-meta.e2e.test.ts"]),
  "e2e-accounts": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/accounts.e2e.test.ts"]),
  "e2e-public-door": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/public-door.e2e.test.ts"]),
  "e2e-developers": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/developers.e2e.test.ts"]),
  "e2e-oauth": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/oauth.e2e.test.ts"]),
  "e2e-checkout": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/checkout.e2e.test.ts"]),
  "e2e-recovery": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/recovery.e2e.test.ts"]),
  "e2e-quotas": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/quotas.e2e.test.ts"]),
  "e2e-open-letter": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/open-letter.e2e.test.ts"]),
  "e2e-chat": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/chat.e2e.test.ts"]),
  "threat-sim": (ctx) => run(ctx, [process.execPath, "scripts/threat-sim.ts"]),
  "live-container": runLiveContainerGate,
  // Another person's app against eight Workers, so it needs a Docker daemon too.
  "e2e-third-party": (ctx) => run(ctx, [process.execPath, "scripts/e2e/harness.ts", "tests/e2e/third-party.e2e.test.ts"]),
} satisfies Record<string, (ctx: Context) => Promise<GateOutput>>;

export type CiGateName = keyof typeof GATES;
export const ALL_CI_GATES = Object.keys(GATES) as readonly CiGateName[];
/** Heavy or build-dependent gates run one at a time in order after the parallel light gates. */
const SERIAL: readonly CiGateName[] = ["cf-build", "test", "test-browser", "e2e-topology", "e2e-web-meta", "e2e-accounts", "e2e-public-door", "e2e-developers", "e2e-oauth", "e2e-checkout", "e2e-recovery", "e2e-quotas", "e2e-open-letter", "e2e-chat", "threat-sim", "live-container", "e2e-third-party"];

export type ParsedCiArgs =
  | { readonly ok: true; readonly mode: "all" | "only" | "skip"; readonly gates: readonly CiGateName[] }
  | { readonly ok: true; readonly mode: "list" }
  | { readonly ok: true; readonly mode: "help" }
  | { readonly ok: false; readonly error: string };

const USAGE = "usage: bun scripts/ci.ts [--all | --only <gate,...> | --skip <gate,...> | --list | --help] [--shard <i>/<n>]";

/** Splits `--shard <i>/<n>` (or `--shard=<i>/<n>`) off the arguments. */
export function parseShard(argv: readonly string[]): { readonly rest: readonly string[]; readonly shard?: Context["shard"]; readonly error?: string } {
  const at = argv.findIndex((arg) => arg === "--shard" || arg.startsWith("--shard="));
  if (at === -1) return { rest: argv };
  const inline = argv[at]?.startsWith("--shard=") === true;
  const value = inline ? (argv[at] ?? "").slice("--shard=".length) : argv[at + 1];
  const rest = argv.filter((_, position) => position !== at && (inline || position !== at + 1));
  const match = /^(\d+)\/(\d+)$/.exec(value ?? "");
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || index < 1 || index > count) return { rest, error: `--shard wants <i>/<n> with 1 <= i <= n, got '${value ?? ""}'` };
  return { rest, shard: { index, count } };
}

export function parseCiArgs(argv: readonly string[]): ParsedCiArgs {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "--all")) {
    return { ok: true, mode: "all", gates: ALL_CI_GATES };
  }
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    return { ok: true, mode: "help" };
  }
  if (argv.length === 1 && argv[0] === "--list") {
    return { ok: true, mode: "list" };
  }
  const [flag, value, ...rest] = argv.length === 1 ? (argv[0] ?? "").split(/=(.*)/s, 2) : argv;
  if ((flag !== "--only" && flag !== "--skip") || !value || rest.length > 0) {
    return { ok: false, error: USAGE };
  }
  const names = value.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !(ALL_CI_GATES as readonly string[]).includes(name));
  if (unknown.length > 0) {
    return { ok: false, error: `unknown gate ${unknown.map((name) => `'${name}'`).join(", ")} (expected: ${ALL_CI_GATES.join(", ")})` };
  }
  const mode = flag === "--only" ? "only" : "skip";
  const gates = ALL_CI_GATES.filter((gate) => names.includes(gate) === (mode === "only"));
  return gates.length > 0 ? { ok: true, mode, gates } : { ok: false, error: "no gate left to run" };
}

/**
 * The command the offload hook runs, or null when this run stays local: the hook
 * is unset, opted out via `ERIS_CI_REMOTE=0|false`, or the run is already on the
 * far side (`ERIS_IN_REMOTE_POD=1`) or in GitHub Actions (`GITHUB_ACTIONS=true`).
 */
export function remoteDelegation(
  env: Env,
  argv: readonly string[],
  repoRoot: string,
): { readonly cmd: string; readonly args: readonly string[]; readonly cwd: string } | null {
  const raw = env.ERIS_CI_REMOTE_CMD?.trim();
  const optOut = env.ERIS_CI_REMOTE?.trim().toLowerCase();
  if (!raw || env.ERIS_IN_REMOTE_POD === "1" || env.GITHUB_ACTIONS === "true" || optOut === "0" || optOut === "false") {
    return null;
  }
  const [cmd, ...head] = raw.split(/\s+/);
  if (!cmd) return null;
  const repo = env.ERIS_CI_REMOTE_REPO_ARG === "1" ? ["--repo", repoRoot] : [];
  return { cmd, args: [...head, ...repo, ...argv], cwd: repoRoot };
}

const gitStatus = (root: string): string =>
  spawnSync("git", ["status", "--porcelain", "-uall"], { cwd: root, encoding: "utf8" }).stdout;

const seconds = (since: number): string => `${((performance.now() - since) / 1000).toFixed(2)}s`;

async function runPipeline(gates: readonly CiGateName[], ctx: Context): Promise<number> {
  const before = gitStatus(ctx.root);
  const started = performance.now();
  const failed: CiGateName[] = [];
  const runGate = async (gate: CiGateName): Promise<void> => {
    const start = performance.now();
    const { exitCode, text } = await GATES[gate](ctx);
    if (exitCode !== 0) failed.push(gate);
    console.log(`\n━━━ ${gate} (${exitCode === 0 ? "pass" : `FAIL exit=${exitCode}`}, ${seconds(start)})\n${text.trimEnd()}`);
  };
  await Promise.all(gates.filter((name) => !SERIAL.includes(name)).map(runGate));
  for (const gate of gates.filter((name) => SERIAL.includes(name))) await runGate(gate);

  const dirtied = gitStatus(ctx.root) !== before;
  if (dirtied) console.log("\nci: a gate changed the working tree");
  const notRun = ALL_CI_GATES.filter((gate) => !gates.includes(gate));
  if (notRun.length > 0) console.log(`\nci: not run: ${notRun.join(", ")}`);
  const ok = failed.length === 0 && !dirtied;
  console.log(`\nci: ${ok ? "PASSED" : "FAILED"} (${gates.length} gate(s) in ${seconds(started)}${failed.length > 0 ? `; failed: ${failed.join(", ")}` : ""})`);
  return ok ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const { rest, shard, error } = parseShard(argv);
  if (error) {
    console.error(`ci: ${error}`);
    return 2;
  }
  const parsed = parseCiArgs(rest);
  if (!parsed.ok) {
    console.error(`ci: ${parsed.error}`);
    return 2;
  }
  if (parsed.mode === "help" || parsed.mode === "list") {
    console.log(
      parsed.mode === "help"
        ? `${USAGE}\n\ngates:\n${ALL_CI_GATES.map((gate) => `  ${gate}${SERIAL.includes(gate) ? " (serial)" : ""}`).join("\n")}`
        : ALL_CI_GATES.join("\n"),
    );
    return 0;
  }
  if (shard && !parsed.gates.includes("test-browser")) {
    console.error("ci: --shard only applies to the test-browser gate");
    return 2;
  }
  const root = join(import.meta.dir, "..");
  const remote = remoteDelegation(process.env, argv, root);
  if (remote) {
    const r = spawnSync(remote.cmd, [...remote.args], { cwd: remote.cwd, stdio: "inherit" });
    if (r.error) {
      console.error(`ci: ERIS_CI_REMOTE_CMD: ${r.error.message}`);
      return 1;
    }
    return r.status ?? 1;
  }
  return runPipeline(parsed.gates, { root, env: process.env, ...(shard ? { shard } : {}) });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
