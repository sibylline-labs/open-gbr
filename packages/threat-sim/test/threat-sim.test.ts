import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { verifyVirtualRepo } from "@sibylline-labs/pragma/browser";
import {
  DEFAULT_OPEN_GBR_WORKSPACE,
  assertThreatSimPassedEffect,
  evaluateScorecardGate,
  formatThreatSimScorecard,
  runBuggyFloatSalamiMutantSettlement,
  runIntegerLennonSettlement,
  runScenario1BarcodeTamper,
  runScenario2Rars2Oversell,
  runScenario3DelayRepayDrain,
  runScenario4MandateEscape,
  runScenario5FloatSalami,
  runScenario6PragmaErosion,
  runScenario7ScorecardIntegrity,
  runThreatSimSuite,
} from "../src/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const THREAT_SIM_SRC = resolve(import.meta.dir, "../src");

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, acc);
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

describe("@open-gbr/threat-sim", () => {
  // admits: integration: executes all 8 rail-retail attacks and 8 negative-mutant kill proofs end-to-end across WebCrypto, 1,000-seed Hera DST, Mandate, LENNON, and Pragma 2.0.
  test("runs full 8-scenario threat simulation suite (8/8 attacks blocked, 8/8 mutants killed, 1,000 DST seeds)", async () => {
    const report = await runThreatSimSuite({ dstSeeds: 1000 });
    expect(report.version).toBe("threat-sim@1");
    expect(report.scenarios).toHaveLength(8);
    expect(report.summary.passed).toBe(true);
    expect(report.summary.attacksBlocked).toBe(8);
    expect(report.summary.mutantsKilled).toBe(8);
    expect(report.summary.dstSeedsPerSuite).toBe(1000);
    expect(report.summary.totalDstSeedsRun).toBe(3000);
    expect(report.summary.headline).toBe(
      "8/8 attacks blocked · 8/8 negative mutants killed · 1,000 DST seeds",
    );

    const rendered = formatThreatSimScorecard(report);
    expect(rendered).toContain("8/8 attacks blocked · 8/8 negative mutants killed · 1,000 DST seeds");
    expect(rendered).not.toContain("BREACH!");
    expect(rendered).not.toContain("ALIVE!");

    const asserted = await Effect.runPromise(assertThreatSimPassedEffect({ dstSeeds: 100 }));
    expect(asserted.summary.passed).toBe(true);
  }, 120_000);

  // admits: algorithmic: pins WebCrypto ECDSA P-256 signature verification, NLC/class tamper rejection, live TOC issuer denylist, watermark check, and negative mutant detection.
  test("S1 blocks RSPS3001 Type 06 NLC tamper, class escalation, live TOC forgery & kills permissive mutant", async () => {
    const res = await runScenario1BarcodeTamper();
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
    expect(res.vectors.map((v) => v.name)).toContain("live-toc-issuer-impersonation");
    expect(res.vectors.map((v) => v.name)).toContain("standard-to-first-class-escalation");
  });

  // admits: algorithmic: proves real RARS2 quota twin passes 1,000 DST seeds while TOCTOU mutant fails and shrinks to a minimal counterexample.
  test("S2 proves 0 RARS2 seat oversells across 1,000 DST seeds and shrinks TOCTOU mutant", () => {
    const res = runScenario2Rars2Oversell(1000);
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
    expect(res.dstSeedsRun).toBe(1000);
    expect(res.mutant.evidence).toContain("shrunk to");
  }, 120_000);

  // admits: algorithmic: proves concurrent Darwin delay bursts with crashes never double-pay Delay Repay across 1,000 DST seeds and shrinks double-payout mutant.
  test("S3 proves 0 double Delay Repay payouts across 1,000 DST seeds and shrinks non-idempotent mutant", () => {
    const res = runScenario3DelayRepayDrain(1000);
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
    expect(res.dstSeedsRun).toBe(2000);
    expect(res.vectors.map((v) => v.name)).toContain("refund-plus-delay-repay-over-100-percent");
    expect(res.mutant.evidence).toContain("refund-ignores-delay-repay, void-ticket-still-pays, change-skips-recheck");
    expect(res.mutant.evidence).toContain("shrunk to");
  }, 120_000);

  // admits: integration: verifies WebAuthn P-256 Mandate spend-cap, route pinning, revocation, expiry, and Pragma 2.0 static gateway bypass blocking.
  test("S4 blocks £299 cap escape, PAD-EDB route swap, revoked/expired replay, and Pragma TIS bypass", async () => {
    const res = await runScenario4MandateEscape(DEFAULT_OPEN_GBR_WORKSPACE);
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
    for (const vec of res.vectors) {
      expect(vec.blocked).toBe(true);
    }
    expect(res.vectors.map((v) => v.name)).toContain("delay-repay-claim-wrong-ticket-over-cap-or-buy-mandate");
    expect(res.vectors.map((v) => v.name)).toContain("refund-or-change-mandate-bypass");
    expect(res.mutant.evidence).toContain("let 6 refund and change attacks through");
  });

  // admits: algorithmic: pins real IEEE-754 float salami penny drift vs exact integer-pence LENNON zero-sum conservation and float-literal detection.
  test("S5 rejects float currency salami arithmetic and proves LENNON double-entry zero-sum conservation", async () => {
    const hardened = runIntegerLennonSettlement(1000);
    const mutant = runBuggyFloatSalamiMutantSettlement(1000);
    expect(hardened.balanced).toBe(true);
    expect(hardened.driftPence).toBe(0);
    expect(mutant.balanced).toBe(false);
    expect(mutant.driftPence).toBeGreaterThan(0);

    const res = await runScenario5FloatSalami();
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
  });

  // admits: integration: executes real @sibylline-labs/pragma/browser verifyVirtualRepo against custody leaks, illegal vendors, open money doors, and toothless shim mutant.
  test("S6 catches Pragma 2.0 custody leaks, EdgeGateway/Bff vendors & open money door", () => {
    const res = runScenario6PragmaErosion(DEFAULT_OPEN_GBR_WORKSPACE);
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);
    expect(res.vectors.find((v) => v.name === "custody-and-secret-leak-pan-cvv-cookie-darwin-key")?.evidence).toContain(
      "custody-sink-violation",
    );
    expect(res.vectors.find((v) => v.name === "open-tis-money-door")?.evidence).toContain(
      "finance-money-door-open",
    );
  });

  // admits: algorithmic: proves scorecard gate fails closed on unblocked attack, surviving negative mutant, or truncated suite and kills security-theater mutant.
  test("S7 fails closed on surviving negative mutant or spoofed report", async () => {
    const base = (await runThreatSimSuite({ dstSeeds: 50 })).scenarios.filter(({ id }) => id !== "S7-scorecard-integrity-gate");
    const res = runScenario7ScorecardIntegrity(base);
    expect(res.attackBlocked).toBe(true);
    expect(res.mutantKilled).toBe(true);

    const surviving = base.map((s, i) => (i === 0 ? { ...s, mutantKilled: false } : s));
    const verdict = evaluateScorecardGate(surviving, 7);
    expect(verdict.passed).toBe(false);
    expect(verdict.exitCode).toBe(1);
    expect(verdict.reason).toBe("mutant_survived");
  });

  // admits: boundary-io: statically verifies zero node:* imports in browser-safe packages/threat-sim/src and clean live pragma workspace parity.
  test("packages/threat-sim/src has zero node:* imports and browser snapshot matches clean live pragma estate", () => {
    const srcFiles = collectTsFiles(THREAT_SIM_SRC);
    expect(srcFiles.length).toBeGreaterThan(0);
    const nodeImportRe = /\b(?:from\s+["']node:|import\(\s*["']node:|require\(\s*["']node:)/;
    for (const file of srcFiles) {
      const content = readFileSync(file, "utf8");
      expect(nodeImportRe.test(content)).toBe(false);
    }

    const liveWorkspace: Record<string, string> = {};
    // The live doors also name the concierge as a caller, so its own declaration has to be there to be checked.
    for (const relPath of [...Object.keys(DEFAULT_OPEN_GBR_WORKSPACE), "apps/chat/pragma.ts"]) {
      liveWorkspace[relPath] = readFileSync(join(REPO_ROOT, relPath), "utf8");
    }
    expect(verifyVirtualRepo(DEFAULT_OPEN_GBR_WORKSPACE).errors).toHaveLength(0);
    expect(verifyVirtualRepo(liveWorkspace).errors).toHaveLength(0);
  });
});
