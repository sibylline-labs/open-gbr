import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { VirtualRepo } from "@sibylline-labs/pragma/browser";
import {
  runAftercareDst,
  runRecoveryDst,
  runReviewAlertDst,
  runDelayRepayDst,
  runLennonValueConservationDst,
  runRars2QuotaDst,
} from "../packages/rail-twins/src/index.ts";
import {
  DEFAULT_DST_SEEDS,
  formatThreatSimScorecard,
  runThreatSimSuite,
  type FloatCurrencyCheckResult,
  type FloatCurrencyMatch,
} from "../packages/threat-sim/src/index.ts";

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(["node_modules", ".git", "dist", ".cloudflare", ".output", ".claude"]);
const NODE_IMPORT_RE = /\b(?:from\s+["']node:|import\(\s*["']node:|require\(\s*["']node:)/;

interface CliFlags {
  readonly json: boolean;
  readonly dstSeeds: number;
}

function parseFlags(argv: readonly string[]): CliFlags {
  let json = false;
  let dstSeeds = DEFAULT_DST_SEEDS;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--seeds" && i + 1 < argv.length) {
      const raw = argv[++i]!;
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new RangeError(`Invalid --seeds value: ${raw}`);
      }
      dstSeeds = parsed;
      continue;
    }
    if (arg.startsWith("--seeds=")) {
      const raw = arg.slice("--seeds=".length);
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new RangeError(`Invalid --seeds value: ${raw}`);
      }
      dstSeeds = parsed;
      continue;
    }
    throw new RangeError(`Unknown flag: ${arg}`);
  }
  return { json, dstSeeds };
}

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, acc);
    else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

function loadLivePragmaWorkspace(root: string): VirtualRepo {
  const files: Record<string, string> = {};
  const rootPragma = join(root, "pragma.ts");
  if (existsSync(rootPragma)) {
    files["pragma.ts"] = readFileSync(rootPragma, "utf8");
  }
  const appsDir = join(root, "apps");
  if (existsSync(appsDir)) {
    for (const full of walkTsFiles(appsDir)) {
      const rel = relative(root, full).replace(/\\/g, "/");
      if (/(?:^|\/)(?:test|tests|__tests__)\//.test(rel) || /\.(?:test|spec)\.tsx?$/.test(rel)) {
        continue;
      }
      files[rel] = readFileSync(full, "utf8");
    }
  }
  return files;
}

function checkBrowserZeroNodePurity(root: string): readonly string[] {
  const srcRoot = join(root, "packages", "threat-sim", "src");
  const offenders: string[] = [];
  for (const full of walkTsFiles(srcRoot)) {
    const content = readFileSync(full, "utf8");
    if (NODE_IMPORT_RE.test(content)) {
      offenders.push(relative(root, full).replace(/\\/g, "/"));
    }
  }
  return offenders;
}

function runLiveAstGrepFloatCheck(source: string): FloatCurrencyCheckResult {
  const res = spawnSync(
    "ast-grep",
    ["scan", "--rule", "rules/no-float-currency-literal.yml", "--stdin", "--json=compact"],
    {
      cwd: ROOT,
      input: source,
      encoding: "utf8",
    },
  );
  if (res.error) {
    throw new Error(`ast-grep failed to execute: ${res.error.message}`);
  }
  // ast-grep exits 0 (no matches) or 1 (error-level matches found); any higher status is a tool failure.
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`ast-grep exited with unexpected status ${res.status ?? "null"}: ${res.stderr.trim()}`);
  }
  const stdout = res.stdout.trim();
  if (!stdout) {
    return { engine: "ast-grep", matches: [] };
  }
  const parsed = JSON.parse(stdout) as ReadonlyArray<{
    readonly ruleId?: string;
    readonly text?: string;
  }>;
  const matches: FloatCurrencyMatch[] = parsed.map((item) => ({
    ruleId: item.ruleId ?? "unknown",
    text: item.text ?? "",
  }));
  return { engine: "ast-grep", matches };
}

function tisObligationId(subject: string): string {
  return createHash("sha256").update(`value-conservation\nopen-gbr-tis\n${subject}`).digest("hex");
}

function writeDstAttestation(root: string, seeds: number): void {
  const rev = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  if (rev.status !== 0) return;
  const commitSha = rev.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(commitSha)) return;

  const rars2 = runRars2QuotaDst({ startSeed: 1, count: seeds });
  const delayRepay = runDelayRepayDst({ startSeed: 1, count: seeds });
  const lennon = runLennonValueConservationDst({ startSeed: 1, count: seeds });
  const aftercare = runAftercareDst({ startSeed: 1, count: seeds });
  const recovery = runRecoveryDst({ startSeed: 1, count: seeds });
  const reviewAlert = runReviewAlertDst({ startSeed: 1, count: seeds });

  const railTicketPassed = rars2.status === "pass" && delayRepay.status === "pass";
  const railTicketCounterexample = rars2.shrunkCounterexample ?? delayRepay.shrunkCounterexample;
  const suiteHash = createHash("sha256")
    .update(`open-gbr-rail-twins-dst@1|seeds=${seeds}`)
    .digest("hex");

  const attestation = {
    schema: "dst-attestation@1",
    commitSha,
    suiteHash,
    results: [
      {
        obligationId: tisObligationId("RailTicket"),
        kind: "value-conservation",
        status: railTicketPassed ? "pass" : "fail",
        seedsRun: Math.min(rars2.seedsRun, delayRepay.seedsRun),
        seedRange: { start: 1, count: seeds },
        regressionSeedsPassed: [],
        durationMs: Math.max(0, Math.round(rars2.durationMs + delayRepay.durationMs)),
        ...(railTicketCounterexample === undefined
          ? {}
          : { shrunkCounterexample: railTicketCounterexample }),
      },
      {
        obligationId: tisObligationId("TisSettlement"),
        kind: "value-conservation",
        status: lennon.status,
        seedsRun: lennon.seedsRun,
        seedRange: { start: lennon.seedRange.start, count: lennon.seedRange.count },
        regressionSeedsPassed: [...lennon.regressionSeedsPassed],
        durationMs: Math.max(0, Math.round(lennon.durationMs)),
        ...(lennon.shrunkCounterexample === undefined
          ? {}
          : { shrunkCounterexample: lennon.shrunkCounterexample }),
      },
      ...[
        { subject: "TisRefund", run: aftercare },
        { subject: "TisExchange", run: aftercare },
        { subject: "TisRecovery", run: recovery },
        { subject: "TisReviewAlert", run: reviewAlert },
      ].map(({ subject, run }) => ({
        obligationId: tisObligationId(subject),
        kind: "value-conservation",
        status: run.status,
        seedsRun: run.seedsRun,
        seedRange: { start: run.seedRange.start, count: run.seedRange.count },
        regressionSeedsPassed: [...run.regressionSeedsPassed],
        durationMs: Math.max(0, Math.round(run.durationMs)),
        ...(run.shrunkCounterexample === undefined ? {} : { shrunkCounterexample: run.shrunkCounterexample }),
      })),
    ],
  };

  const dstDir = join(root, "dst");
  mkdirSync(dstDir, { recursive: true });
  writeFileSync(join(dstDir, "attestation.json"), `${JSON.stringify(attestation, null, 2)}\n`, "utf8");
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const nodeOffenders = checkBrowserZeroNodePurity(ROOT);
  const liveWorkspace = loadLivePragmaWorkspace(ROOT);

  const report = await runThreatSimSuite({
    dstSeeds: flags.dstSeeds,
    workspace: liveWorkspace,
    floatCurrencyChecker: runLiveAstGrepFloatCheck,
    runtimeMode: "cli-live",
  });

  writeDstAttestation(ROOT, flags.dstSeeds);

  const browserPure = nodeOffenders.length === 0;
  const ok = report.summary.passed && browserPure;

  if (flags.json) {
    process.stdout.write(
      `${JSON.stringify({ ...report, browserPurity: { ok: browserPure, nodeOffenders } }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(`${formatThreatSimScorecard(report)}\n`);
    if (!browserPure) {
      process.stderr.write(
        `FAIL: node:* imports forbidden in browser-safe packages/threat-sim/src: ${nodeOffenders.join(", ")}\n`,
      );
    }
    if (!report.summary.passed) {
      for (const s of report.scenarios) {
        if (!s.attackBlocked || !s.mutantKilled) {
          process.stderr.write(
            `FAIL: ${s.id} attackBlocked=${String(s.attackBlocked)} mutantKilled=${String(s.mutantKilled)}\n`,
          );
        }
      }
    }
  }

  process.exit(ok ? 0 : 1);
}

main().catch((err: unknown) => {
  const name = err instanceof Error ? err.name : "Error";
  const message = err instanceof Error ? err.message : String(err);
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { name, message } })}\n`);
  } else {
    process.stderr.write(`threat-sim fatal (${name}): ${message}\n`);
  }
  process.exit(1);
});
