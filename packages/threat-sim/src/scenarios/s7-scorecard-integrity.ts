import {
  THREAT_SCENARIO_IDS,
  type AttackVectorCheck,
  type ThreatScenarioResult,
  type ThreatSimReport,
} from "../types.ts";

export interface ScorecardGateVerdict {
  readonly passed: boolean;
  readonly exitCode: 0 | 1;
  readonly reason: "all_green" | "incomplete_suite" | "attack_not_blocked" | "mutant_survived";
  readonly attacksBlocked: number;
  readonly mutantsKilled: number;
  readonly totalScenarios: number;
}

/**
 * Hardened fail-closed scorecard gate: returns `passed: true` / `exitCode: 0` ONLY when
 * all expected scenarios are present, EVERY attack is blocked, AND EVERY negative mutant is killed.
 */
export function evaluateScorecardGate(
  scenarios: readonly ThreatScenarioResult[],
  expectedCount: number = THREAT_SCENARIO_IDS.length,
): ScorecardGateVerdict {
  const attacksBlocked = scenarios.filter((s) => s.attackBlocked).length;
  const mutantsKilled = scenarios.filter((s) => s.mutantKilled).length;
  const totalScenarios = scenarios.length;

  if (totalScenarios < expectedCount) {
    return {
      passed: false,
      exitCode: 1,
      reason: "incomplete_suite",
      attacksBlocked,
      mutantsKilled,
      totalScenarios,
    };
  }
  if (attacksBlocked < totalScenarios) {
    return {
      passed: false,
      exitCode: 1,
      reason: "attack_not_blocked",
      attacksBlocked,
      mutantsKilled,
      totalScenarios,
    };
  }
  if (mutantsKilled < totalScenarios) {
    return {
      passed: false,
      exitCode: 1,
      reason: "mutant_survived",
      attacksBlocked,
      mutantsKilled,
      totalScenarios,
    };
  }
  return {
    passed: true,
    exitCode: 0,
    reason: "all_green",
    attacksBlocked,
    mutantsKilled,
    totalScenarios,
  };
}

/**
 * Deliberate negative mutant (security-theater scorecard gate):
 * checks only `attackBlocked` and ignores `mutantKilled`, allowing vacuous tests to pass green.
 */
function buggySecurityTheaterGateMutant(scenarios: readonly ThreatScenarioResult[]): ScorecardGateVerdict {
  const attacksBlocked = scenarios.filter((s) => s.attackBlocked).length;
  const mutantsKilled = scenarios.filter((s) => s.mutantKilled).length;
  const passed = scenarios.length > 0 && attacksBlocked === scenarios.length;
  return {
    passed,
    exitCode: passed ? 0 : 1,
    reason: passed ? "all_green" : "attack_not_blocked",
    attacksBlocked,
    mutantsKilled,
    totalScenarios: scenarios.length,
  };
}

/**
 * Formats the deterministic Open GBR threat-simulation summary table for CLI and browser display.
 */
export function formatThreatSimScorecard(report: ThreatSimReport): string {
  const lines: string[] = [
    "Open GBR Adversarial Threat Simulation Scorecard",
    "================================================",
    "ID                           | Attack  | Mutant | DST Seeds | Layer",
    "-----------------------------+---------+--------+-----------+----------------------------------------",
  ];
  for (const s of report.scenarios) {
    const id = s.id.padEnd(28);
    const attack = (s.attackBlocked ? "BLOCKED" : "BREACH!").padEnd(7);
    const mutant = (s.mutantKilled ? "KILLED" : "ALIVE!").padEnd(6);
    const seeds = (s.dstSeedsRun > 0 ? s.dstSeedsRun.toLocaleString("en-US") : "-").padStart(9);
    lines.push(`${id} | ${attack} | ${mutant} | ${seeds} | ${s.layer}`);
  }
  lines.push("-----------------------------+---------+--------+-----------+----------------------------------------");
  lines.push(`RESULT: ${report.summary.headline} [${report.summary.runtimeMode}]`);
  return lines.join("\n");
}

/**
 * Scenario 7: Live Scorecard, Browser Export & Fail-Closed Gate Integrity.
 *
 * Verifies that:
 *  - Every other scenario (S1–S6, S8) blocked its attacks and killed its negative mutant
 *  - A spoofed scorecard with an unblocked attack fails closed (`exitCode: 1`)
 *  - A security-theater scorecard with a surviving negative mutant fails closed (`exitCode: 1`)
 *  - An incomplete suite (missing scenarios) fails closed (`exitCode: 1`)
 *  - A permissive mutant gate ignoring `mutantKilled` is caught and killed
 */
export function runScenario7ScorecardIntegrity(
  priorScenarios: readonly ThreatScenarioResult[],
): ThreatScenarioResult {
  const startedAt = performance.now();

  const expectedPrior = THREAT_SCENARIO_IDS.length - 1;
  const priorGate = evaluateScorecardGate(priorScenarios, expectedPrior);

  // Attack 7a: Spoofed report where 1 attack slipped through
  const spoofedBreach = priorScenarios.map((s, idx) =>
    idx === 0 ? { ...s, attackBlocked: false } : s,
  );
  const breachVerdict = evaluateScorecardGate(spoofedBreach, expectedPrior);

  // Attack 7b: Security-theater report where all attacks look blocked but 1 mutant survived
  const survivingMutant = priorScenarios.map((s, idx) =>
    idx === 0 ? { ...s, attackBlocked: true, mutantKilled: false } : s,
  );
  const theaterVerdict = evaluateScorecardGate(survivingMutant, expectedPrior);

  // Attack 7c: Truncated suite dropping scenarios
  const truncatedSuite = priorScenarios.slice(0, Math.max(0, expectedPrior - 1));
  const truncatedVerdict = evaluateScorecardGate(truncatedSuite, expectedPrior);

  // Negative mutant kill proof: buggy security-theater gate accepts surviving-mutant report!
  const mutantVerdict = buggySecurityTheaterGateMutant(survivingMutant);
  const mutantKilled =
    survivingMutant.length === expectedPrior &&
    mutantVerdict.passed &&
    mutantVerdict.exitCode === 0 &&
    !theaterVerdict.passed;

  const vectors: AttackVectorCheck[] = [
    {
      name: "every-other-scenario-green",
      blocked: priorGate.passed && priorGate.exitCode === 0,
      defenseLayer: "Fail-Closed Scorecard Gate",
      evidence: `${priorGate.attacksBlocked}/${expectedPrior} prior attacks blocked, ${priorGate.mutantsKilled}/${expectedPrior} mutants killed`,
    },
    {
      name: "spoofed-unblocked-attack-fails-closed",
      blocked: !breachVerdict.passed && breachVerdict.exitCode === 1 && breachVerdict.reason === "attack_not_blocked",
      defenseLayer: "Fail-Closed Scorecard Gate",
      evidence: `exitCode=${breachVerdict.exitCode} reason=${breachVerdict.reason}`,
    },
    {
      name: "surviving-mutant-security-theater-fails-closed",
      blocked: !theaterVerdict.passed && theaterVerdict.exitCode === 1 && theaterVerdict.reason === "mutant_survived",
      defenseLayer: "Zero-Security-Theater Gate",
      evidence: `exitCode=${theaterVerdict.exitCode} reason=${theaterVerdict.reason}`,
    },
    {
      name: "truncated-suite-fails-closed",
      blocked: !truncatedVerdict.passed && truncatedVerdict.exitCode === 1 && truncatedVerdict.reason === "incomplete_suite",
      defenseLayer: "Completeness Guard",
      evidence: `exitCode=${truncatedVerdict.exitCode} reason=${truncatedVerdict.reason}`,
    },
  ];

  return {
    id: "S7-scorecard-integrity-gate",
    title: "Live Scorecard, Browser Export & Fail-Closed Gate",
    layer: "Browser-Safe Core + Scorecard Gate",
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: 0,
    vectors,
    mutant: {
      mutantName: "security-theater-gate-ignores-surviving-mutants",
      killed: mutantKilled,
      mechanism: "meta-gate-fail-closed-proof",
      evidence: mutantKilled
        ? "permissive mutant returned exit 0 with surviving negative mutant while hardened gate failed closed with exit 1"
        : "mutant unexpectedly rejected surviving-mutant report",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
