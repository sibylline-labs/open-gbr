import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import {
  DEFAULT_DST_SEEDS,
  THREAT_SCENARIO_IDS,
  ThreatSimGateError,
  ThreatSimReportSchema,
  type ThreatScenarioResult,
  type ThreatSimOptions,
  type ThreatSimReport,
} from "./types.ts";
import { DEFAULT_OPEN_GBR_WORKSPACE } from "./workspace-snapshot.ts";
import { runScenario1BarcodeTamper } from "./scenarios/s1-barcode-tamper.ts";
import { runScenario2Rars2Oversell } from "./scenarios/s2-rars2-oversell.ts";
import { runScenario3DelayRepayDrain } from "./scenarios/s3-delay-repay-drain.ts";
import { runScenario4MandateEscape } from "./scenarios/s4-mandate-escape.ts";
import { checkFloatCurrencyPure, runScenario5FloatSalami } from "./scenarios/s5-float-salami.ts";
import { runScenario6PragmaErosion } from "./scenarios/s6-pragma-erosion.ts";
import { evaluateScorecardGate, runScenario7ScorecardIntegrity } from "./scenarios/s7-scorecard-integrity.ts";
import { runScenario8ConciergeBoundaryEscape } from "./scenarios/s8-ai-concierge-boundary-escape.ts";

/**
 * Effect/Hera runner executing all 8 Open GBR adversarial threat scenarios and their negative-mutant
 * kill proofs in pure zero-Node JavaScript + WebCrypto (runs identically in browsers and Bun CI).
 */
export const runThreatSimSuiteEffect = heraFn("ThreatSim.runSuite")(function* (
  options: ThreatSimOptions = {},
) {
  const startedAt = performance.now();
  const dstSeeds = options.dstSeeds ?? DEFAULT_DST_SEEDS;
  const workspace = options.workspace ?? DEFAULT_OPEN_GBR_WORKSPACE;
  const floatChecker = options.floatCurrencyChecker ?? checkFloatCurrencyPure;
  const runtimeMode = options.runtimeMode ?? "browser-pure";

  const s1 = yield* Effect.promise(() => runScenario1BarcodeTamper());
  const s2 = runScenario2Rars2Oversell(dstSeeds);
  const s3 = runScenario3DelayRepayDrain(dstSeeds);
  const s4 = yield* Effect.promise(() => runScenario4MandateEscape(workspace));
  const s5 = yield* Effect.promise(() => runScenario5FloatSalami(floatChecker));
  const s6 = runScenario6PragmaErosion(workspace);
  const s8 = yield* Effect.promise(() => runScenario8ConciergeBoundaryEscape());
  // S7 judges the scorecard, so it runs after everything it judges.
  const s7 = runScenario7ScorecardIntegrity([s1, s2, s3, s4, s5, s6, s8]);

  const scenarios: readonly ThreatScenarioResult[] = [s1, s2, s3, s4, s5, s6, s7, s8];
  const gate = evaluateScorecardGate(scenarios, THREAT_SCENARIO_IDS.length);
  const totalDstSeedsRun = scenarios.reduce((acc, s) => acc + s.dstSeedsRun, 0);
  const headline = `${gate.attacksBlocked}/${gate.totalScenarios} attacks blocked · ${gate.mutantsKilled}/${gate.totalScenarios} negative mutants killed · ${dstSeeds.toLocaleString("en-US")} DST seeds`;

  const report: ThreatSimReport = Schema.decodeUnknownSync(ThreatSimReportSchema)({
    version: "threat-sim@1",
    scenarios,
    summary: {
      totalScenarios: gate.totalScenarios,
      attacksBlocked: gate.attacksBlocked,
      mutantsKilled: gate.mutantsKilled,
      dstSeedsPerSuite: dstSeeds,
      totalDstSeedsRun,
      passed: gate.passed,
      headline,
      runtimeMode,
    },
    totalDurationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  });

  return report;
});

/**
 * Strict Effect gate: runs the full suite and fails closed with `ThreatSimGateError`
 * if any attack slips through or any negative mutant survives.
 */
export const assertThreatSimPassedEffect = heraFn("ThreatSim.assertPassed")(function* (
  options: ThreatSimOptions = {},
) {
  const report = yield* runThreatSimSuiteEffect(options);
  if (!report.summary.passed) {
    return yield* new ThreatSimGateError({
      attacksBlocked: report.summary.attacksBlocked,
      mutantsKilled: report.summary.mutantsKilled,
      totalScenarios: report.summary.totalScenarios,
    });
  }
  return report;
});

/**
 * Promise-friendly browser and CLI entrypoint (`apps/web` "Attack This Repo" lab & `scripts/threat-sim.ts`).
 */
export async function runThreatSimSuite(options: ThreatSimOptions = {}): Promise<ThreatSimReport> {
  return Effect.runPromise(runThreatSimSuiteEffect(options));
}
