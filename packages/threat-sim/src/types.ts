import * as Schema from "effect/Schema";
import { HeraError } from "@sibylline-labs/hera/core";
import type { VirtualRepo } from "@sibylline-labs/pragma/browser";

/** Closed set of the 8 Open GBR adversarial threat scenarios. */
export const THREAT_SCENARIO_IDS = [
  "S1-rsps3001-barcode-tamper",
  "S2-rars2-seat-oversell",
  "S3-delay-repay-double-drain",
  "S4-mandate-spend-cap-escape",
  "S5-float-salami-penny-drift",
  "S6-pragma-boundary-erosion",
  "S7-scorecard-integrity-gate",
  "S8-ai-concierge-boundary-escape",
] as const;

export const ThreatScenarioIdSchema = Schema.Literals(THREAT_SCENARIO_IDS);
export type ThreatScenarioId = typeof ThreatScenarioIdSchema.Type;

export const AttackVectorCheckSchema = Schema.Struct({
  name: Schema.String,
  blocked: Schema.Boolean,
  defenseLayer: Schema.String,
  evidence: Schema.String,
});
export type AttackVectorCheck = typeof AttackVectorCheckSchema.Type;

export const MutantKillProofSchema = Schema.Struct({
  mutantName: Schema.String,
  killed: Schema.Boolean,
  mechanism: Schema.String,
  evidence: Schema.String,
});
export type MutantKillProof = typeof MutantKillProofSchema.Type;

export const ThreatScenarioResultSchema = Schema.Struct({
  id: ThreatScenarioIdSchema,
  title: Schema.String,
  layer: Schema.String,
  attackBlocked: Schema.Boolean,
  mutantKilled: Schema.Boolean,
  dstSeedsRun: Schema.Number,
  vectors: Schema.Array(AttackVectorCheckSchema),
  mutant: MutantKillProofSchema,
  durationMs: Schema.Number,
});
export type ThreatScenarioResult = typeof ThreatScenarioResultSchema.Type;

export const ThreatSimSummarySchema = Schema.Struct({
  totalScenarios: Schema.Number,
  attacksBlocked: Schema.Number,
  mutantsKilled: Schema.Number,
  dstSeedsPerSuite: Schema.Number,
  totalDstSeedsRun: Schema.Number,
  passed: Schema.Boolean,
  headline: Schema.String,
  runtimeMode: Schema.Literals(["browser-pure", "cli-live"]),
});
export type ThreatSimSummary = typeof ThreatSimSummarySchema.Type;

export const ThreatSimReportSchema = Schema.Struct({
  version: Schema.Literal("threat-sim@1"),
  scenarios: Schema.Array(ThreatScenarioResultSchema),
  summary: ThreatSimSummarySchema,
  totalDurationMs: Schema.Number,
});
export type ThreatSimReport = typeof ThreatSimReportSchema.Type;

export interface FloatCurrencyMatch {
  readonly ruleId: string;
  readonly text: string;
}

export interface FloatCurrencyCheckResult {
  readonly engine: "ast-grep" | "browser-pure-ast";
  readonly matches: readonly FloatCurrencyMatch[];
}

/**
 * Pluggable detector for `rules/no-float-currency-literal.yml`.
 * In browsers this runs the built-in pure detector; in Bun CLI/CI `scripts/threat-sim.ts`
 * injects live `ast-grep scan --rule rules/no-float-currency-literal.yml --stdin --json=compact`.
 */
export type FloatCurrencyChecker = (source: string) => FloatCurrencyCheckResult;

export interface ThreatSimOptions {
  /** Number of Hera DST seeds per concurrency suite (default: 1000). */
  readonly dstSeeds?: number | undefined;
  /** Virtual workspace files for Pragma 2.0 mutation proofs (defaults to embedded Open GBR snapshot). */
  readonly workspace?: VirtualRepo | undefined;
  /** Optional live `ast-grep` checker (defaults to pure browser-safe detector). */
  readonly floatCurrencyChecker?: FloatCurrencyChecker | undefined;
  /** Identifies whether this run used live disk/CLI probes or pure browser defaults. */
  readonly runtimeMode?: "browser-pure" | "cli-live" | undefined;
}

export class ThreatSimGateError extends HeraError.define("ThreatSimGateError", {
  code: "precondition_failed",
  status: 412,
  publicMessage: "Adversarial threat simulation gate failed closed",
  fields: {
    attacksBlocked: Schema.Number,
    mutantsKilled: Schema.Number,
    totalScenarios: Schema.Number,
  },
}) {}

export const DEFAULT_DST_SEEDS = 1000;
