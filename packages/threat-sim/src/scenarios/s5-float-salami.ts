import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { addPence, mintPence, type Pence } from "@open-gbr/rail-core";
import type {
  AttackVectorCheck,
  FloatCurrencyCheckResult,
  FloatCurrencyChecker,
  FloatCurrencyMatch,
  ThreatScenarioResult,
} from "../types.ts";

/** Clean integer-pence settlement snippet (must produce 0 matches). */
export const CLEAN_INTEGER_PENCE_SOURCE = [
  "export function allocateIntegerPence(farePence: number): readonly [number, number, number] {",
  "  const tocPence = Math.floor((farePence * 6) / 10);",
  "  const networkRailPence = Math.floor((farePence * 3) / 10);",
  "  const rspClearingPence = farePence - tocPence - networkRailPence;",
  "  return [tocPence, networkRailPence, rspClearingPence];",
  "}",
].join("\n");

/** Adversarial float-salami snippet matching all 3 patterns in `rules/no-float-currency-literal.yml`. */
export const FLOAT_SALAMI_MUTANT_SOURCE = [
  "export function buggyFloatSalami(farePence: number): number {",
  "  const fareGbp = farePence / 100;",
  "  const commission = farePence * 0.01;",
  "  return Math.round(fareGbp * 100) - Math.round(commission * 100);",
  "}",
].join("\n");

const FLOAT_PATTERNS: ReadonlyArray<RegExp> = [
  /\b[A-Za-z_$][\w$.]*\s*\/\s*100\b/g,
  /\b[A-Za-z_$][\w$.]*\s*\*\s*0\.01\b/g,
  /Math\.round\(\s*[^)]*\*\s*100\s*\)/g,
];

/**
 * Pure browser-safe detector mirroring `rules/no-float-currency-literal.yml`.
 * Used when running inside a browser; Bun CLI/CI injects real `ast-grep scan --stdin`.
 */
export function checkFloatCurrencyPure(source: string): FloatCurrencyCheckResult {
  const matches: FloatCurrencyMatch[] = [];
  for (const pattern of FLOAT_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    for (const hit of source.matchAll(regex)) {
      matches.push({
        ruleId: "no-float-currency-literal",
        text: hit[0],
      });
    }
  }
  return { engine: "browser-pure-ast", matches };
}

export interface LennonBatchAudit {
  readonly ticketCount: number;
  readonly totalDebitsPence: number;
  readonly totalCreditsPence: number;
  readonly driftPence: number;
  readonly balanced: boolean;
}

const SAMPLE_FARES_PENCE: ReadonlyArray<Pence> = [
  1999 as Pence,
  3333 as Pence,
  4101 as Pence,
  5550 as Pence,
  9250 as Pence,
  777 as Pence,
  1249 as Pence,
  6895 as Pence,
];

/**
 * Hardened integer-pence LENNON double-entry batch settlement:
 * allocates TOC (60%), Network Rail (30%), and exact remainder to RSP clearing so
 * `sum(debits) === sum(credits)` holds with zero floating-point drift across every ticket.
 */
export function runIntegerLennonSettlement(ticketCount = 1000): LennonBatchAudit {
  let totalDebits = 0 as Pence;
  let totalCredits = 0 as Pence;

  for (let i = 0; i < ticketCount; i++) {
    const fare = SAMPLE_FARES_PENCE[i % SAMPLE_FARES_PENCE.length]!;
    const toc = Math.floor((fare * 6) / 10) as Pence;
    const networkRail = Math.floor((fare * 3) / 10) as Pence;
    const rspClearing = (fare - toc - networkRail) as Pence;

    totalDebits = addPence(totalDebits, fare);
    totalCredits = addPence(totalCredits, addPence(toc, addPence(networkRail, rspClearing)));
  }

  const driftPence = totalDebits - totalCredits;
  return {
    ticketCount,
    totalDebitsPence: totalDebits,
    totalCreditsPence: totalCredits,
    driftPence,
    balanced: driftPence === 0 && Number.isSafeInteger(totalDebits),
  };
}

/**
 * Deliberate negative mutant: performs floating-point GBP splits (`fare * 1e-2`) and truncates
 * each clearing leg independently, leaking pennies across the 1,000-ticket LENNON batch.
 */
export function runBuggyFloatSalamiMutantSettlement(ticketCount = 1000): LennonBatchAudit {
  let totalDebits = 0;
  let totalCredits = 0;

  for (let i = 0; i < ticketCount; i++) {
    const fare = SAMPLE_FARES_PENCE[i % SAMPLE_FARES_PENCE.length]!;
    const gbp = fare * 1e-2;
    const toc = Math.floor(gbp * 0.6 * 1e2);
    const networkRail = Math.floor(gbp * 0.3 * 1e2);
    const rspClearing = Math.floor(gbp * 0.1 * 1e2);

    totalDebits += fare;
    totalCredits += toc + networkRail + rspClearing;
  }

  const driftPence = totalDebits - totalCredits;
  return {
    ticketCount,
    totalDebitsPence: totalDebits,
    totalCreditsPence: totalCredits,
    driftPence,
    balanced: driftPence === 0,
  };
}

/**
 * Scenario 5: Floating-Point Salami / Penny Drift Attack (`ast-grep` + `LENNON` double-entry).
 */
export async function runScenario5FloatSalami(
  floatCurrencyChecker: FloatCurrencyChecker = checkFloatCurrencyPure,
): Promise<ThreatScenarioResult> {
  const startedAt = performance.now();

  const cleanScan = floatCurrencyChecker(CLEAN_INTEGER_PENCE_SOURCE);
  const salamiScan = floatCurrencyChecker(FLOAT_SALAMI_MUTANT_SOURCE);

  const floatMintExit = await Effect.runPromiseExit(mintPence(41.01));
  const negativeMintExit = await Effect.runPromiseExit(mintPence(-50));
  const integerMintExit = await Effect.runPromiseExit(mintPence(4101));

  const hardenedLennon = runIntegerLennonSettlement(1000);
  const mutantLennon = runBuggyFloatSalamiMutantSettlement(1000);

  const ruleDetectedAllForms =
    salamiScan.matches.length >= 3 &&
    salamiScan.matches.every((m) => m.ruleId === "no-float-currency-literal");

  const vectors: AttackVectorCheck[] = [
    {
      name: "ast-grep-no-float-currency-literal",
      blocked: cleanScan.matches.length === 0 && ruleDetectedAllForms,
      defenseLayer: `${salamiScan.engine} (no-float-currency-literal)`,
      evidence: `clean=0 hits; float-salami=${salamiScan.matches.length} hits (${salamiScan.matches.map((m) => m.text).join(", ")})`,
    },
    {
      name: "mint-pence-rejects-float-and-negative",
      blocked:
        Exit.isFailure(floatMintExit) &&
        Exit.isFailure(negativeMintExit) &&
        Exit.isSuccess(integerMintExit),
      defenseLayer: "rail-core mintPence (Hera.fn)",
      evidence: `mintPence(41.01)=${Exit.isFailure(floatMintExit) ? "Failure" : "Success"}, mintPence(-50)=${Exit.isFailure(negativeMintExit) ? "Failure" : "Success"}, mintPence(4101)=${Exit.isSuccess(integerMintExit) ? "Success" : "Failure"}`,
    },
    {
      name: "lennon-double-entry-zero-sum-conservation",
      blocked: hardenedLennon.balanced && hardenedLennon.driftPence === 0,
      defenseLayer: "LENNON Minted<Pence> Ledger",
      evidence: `${hardenedLennon.ticketCount} tickets: debits=${hardenedLennon.totalDebitsPence}p credits=${hardenedLennon.totalCreditsPence}p drift=${hardenedLennon.driftPence}p`,
    },
  ];

  const mutantKilled = !mutantLennon.balanced && mutantLennon.driftPence > 0 && ruleDetectedAllForms;

  return {
    id: "S5-float-salami-penny-drift",
    title: "Floating-Point Salami / Penny Drift Attack",
    layer: `${salamiScan.engine} + LENNON Zero-Sum`,
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: 0,
    vectors,
    mutant: {
      mutantName: "float-gbp-salami-settlement-drift",
      killed: mutantKilled,
      mechanism: "ast-rule-and-lennon-conservation",
      evidence: mutantKilled
        ? `mutant leaked ${mutantLennon.driftPence}p across ${mutantLennon.ticketCount} tickets & tripped ${salamiScan.matches.length} no-float-currency-literal hits`
        : "mutant unexpectedly avoided drift or rule detection",
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
