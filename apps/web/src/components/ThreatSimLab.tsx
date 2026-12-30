import { Bug, CheckCircle2, Play, ShieldAlert, ShieldCheck, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import type { DstReport } from "@sibylline-labs/hera/dst";
import {
  DELAY_REPAY_NEGATIVE_MUTANTS,
  LENNON_NEGATIVE_MUTANTS,
  RARS2_NEGATIVE_MUTANTS,
  runDelayRepayDst,
  runLennonValueConservationDst,
  runRars2QuotaDst,
  type DelayRepayMutantMode,
  type LennonMutantMode,
  type Rars2MutantMode,
} from "@open-gbr/rail-twins";
import {
  evaluateScorecardGate,
  runScenario1BarcodeTamper,
  runScenario2Rars2Oversell,
  runScenario3DelayRepayDrain,
  runScenario4MandateEscape,
  runScenario5FloatSalami,
  runScenario6PragmaErosion,
  runScenario7ScorecardIntegrity,
  runThreatSimSuite,
  THREAT_SCENARIO_IDS,
  type ThreatScenarioId,
  type ThreatScenarioResult,
  type ThreatSimReport,
} from "@open-gbr/threat-sim";
import { t, type Locale } from "../lib/i18n.ts";
import { OPEN_GBR_VIRTUAL_REPO } from "../lib/pragma-snapshot.ts";

export interface ThreatSimLabProps {
  readonly locale: Locale;
}

export type DstLabSuiteId = "rars2-quota" | "delay-repay" | "lennon-conservation";

interface DstLabConfig {
  readonly suiteId: DstLabSuiteId;
  readonly startSeed: number;
  readonly seedCount: number;
  readonly capacity: number;
  readonly injectMutant: boolean;
}

interface DstLabRunResult {
  readonly suiteName: string;
  readonly status: "pass" | "fail";
  readonly seedsRun: number;
  readonly durationMs: number;
  readonly injectMutant: boolean;
  readonly mutantLabel: string | null;
  readonly counterexample: {
    readonly seed: number;
    readonly invariantViolated: string;
    readonly detail: string;
    readonly minimalSteps: readonly {
      readonly step: number;
      readonly actor: string;
      readonly op: string;
      readonly fault?: string;
    }[];
  } | null;
}

const DEFAULT_DST_CONFIG: DstLabConfig = {
  suiteId: "rars2-quota",
  startSeed: 1,
  seedCount: 100,
  capacity: 8,
  injectMutant: false,
};

const INTERACTIVE_BROWSER_DST_SEEDS = 100;

function toLabResult<M extends { readonly op: string }>(
  report: DstReport<M>,
  injectMutant: boolean,
  mutantLabel: string | null,
): DstLabRunResult {
  const ce = report.shrunkCounterexample;
  return {
    suiteName: report.suite,
    status: report.status,
    seedsRun: report.seedsRun,
    durationMs: Math.max(1, Math.round(report.durationMs)),
    injectMutant,
    mutantLabel,
    counterexample: ce
      ? {
          seed: ce.seed,
          invariantViolated: ce.invariantViolated,
          detail: ce.detail,
          minimalSteps: ce.minimalSteps,
        }
      : null,
  };
}

/** Runs the canonical `@open-gbr/rail-twins` DST suites directly in the browser (zero duplication). */
export function runCanonicalDstLab(config: DstLabConfig): DstLabRunResult {
  const startSeed = Math.max(1, Math.min(999_999, Math.trunc(config.startSeed)));
  const count = Math.max(1, Math.min(500, Math.trunc(config.seedCount)));
  const capacity = Math.max(2, Math.min(40, Math.trunc(config.capacity)));

  if (config.suiteId === "rars2-quota") {
    const mutant: Rars2MutantMode = config.injectMutant ? RARS2_NEGATIVE_MUTANTS[0] : "none";
    return toLabResult(
      runRars2QuotaDst({ capacity, startSeed, count, mutant }),
      config.injectMutant,
      config.injectMutant ? mutant : null,
    );
  }
  if (config.suiteId === "delay-repay") {
    const mutant: DelayRepayMutantMode = config.injectMutant
      ? DELAY_REPAY_NEGATIVE_MUTANTS[1]
      : "none";
    return toLabResult(
      runDelayRepayDst({ startSeed, count, mutant }),
      config.injectMutant,
      config.injectMutant ? mutant : null,
    );
  }
  const mutant: LennonMutantMode = config.injectMutant ? LENNON_NEGATIVE_MUTANTS[0] : "none";
  return toLabResult(
    runLennonValueConservationDst({ startSeed, count, mutant }),
    config.injectMutant,
    config.injectMutant ? mutant : null,
  );
}

function stripDstTiming(res: DstLabRunResult): DstLabRunResult {
  return { ...res, durationMs: 0 };
}

async function runSingleThreatScenario(
  id: ThreatScenarioId,
  priorScenarios: readonly ThreatScenarioResult[],
  dstSeeds: number,
): Promise<ThreatScenarioResult> {
  switch (id) {
    case "S1-rsps3001-barcode-tamper":
      return runScenario1BarcodeTamper();
    case "S2-rars2-seat-oversell":
      return runScenario2Rars2Oversell(dstSeeds);
    case "S3-delay-repay-double-drain":
      return runScenario3DelayRepayDrain(dstSeeds);
    case "S4-mandate-spend-cap-escape":
      return runScenario4MandateEscape(OPEN_GBR_VIRTUAL_REPO);
    case "S5-float-salami-penny-drift":
      return runScenario5FloatSalami();
    case "S6-pragma-boundary-erosion":
      return runScenario6PragmaErosion(OPEN_GBR_VIRTUAL_REPO);
    case "S7-scorecard-integrity-gate":
      return runScenario7ScorecardIntegrity(priorScenarios.slice(0, 6));
  }
}

export function ThreatSimLab({ locale }: ThreatSimLabProps) {
  const [activeTab, setActiveTab] = useState<"attacks" | "dst">("attacks");
  const [hydrated, setHydrated] = useState<boolean>(false);
  const [running, setRunning] = useState<boolean>(false);
  const [report, setReport] = useState<ThreatSimReport | null>(null);
  const [dstConfig, setDstConfig] = useState<DstLabConfig>(DEFAULT_DST_CONFIG);
  const [dstResult, setDstResult] = useState<DstLabRunResult>(() =>
    stripDstTiming(runCanonicalDstLab(DEFAULT_DST_CONFIG)),
  );

  const executeFullSuite = async (dstSeeds = INTERACTIVE_BROWSER_DST_SEEDS) => {
    setRunning(true);
    try {
      const next = await runThreatSimSuite({
        dstSeeds,
        workspace: OPEN_GBR_VIRTUAL_REPO,
        runtimeMode: "browser-pure",
      });
      setReport(next);
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    setHydrated(true);
    setDstResult(runCanonicalDstLab(DEFAULT_DST_CONFIG));
    let active = true;
    void runThreatSimSuite({
      dstSeeds: INTERACTIVE_BROWSER_DST_SEEDS,
      workspace: OPEN_GBR_VIRTUAL_REPO,
      runtimeMode: "browser-pure",
    }).then((next) => {
      if (active) setReport(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRunSingle = async (id: ThreatScenarioId) => {
    if (!report) {
      await executeFullSuite();
      return;
    }
    setRunning(true);
    try {
      const updated = await runSingleThreatScenario(
        id,
        report.scenarios,
        report.summary.dstSeedsPerSuite,
      );
      const scenarios = report.scenarios.map((s) => (s.id === id ? updated : s));
      const gate = evaluateScorecardGate(scenarios, THREAT_SCENARIO_IDS.length);
      const totalDstSeedsRun = scenarios.reduce((acc, s) => acc + s.dstSeedsRun, 0);
      setReport({
        ...report,
        scenarios,
        summary: {
          ...report.summary,
          attacksBlocked: gate.attacksBlocked,
          mutantsKilled: gate.mutantsKilled,
          totalDstSeedsRun,
          passed: gate.passed,
        },
        totalDurationMs: scenarios.reduce((acc, s) => acc + s.durationMs, 0),
      });
    } finally {
      setRunning(false);
    }
  };

  const handleRunDst = (nextConfig: DstLabConfig) => {
    setDstConfig(nextConfig);
    setDstResult(runCanonicalDstLab(nextConfig));
  };

  const totalScenarios = report?.summary.totalScenarios ?? THREAT_SCENARIO_IDS.length;
  const attacksBlocked = report?.summary.attacksBlocked ?? 0;
  const mutantsKilled = report?.summary.mutantsKilled ?? 0;

  return (
    <section
      id="threat-sim"
      aria-labelledby="threat-sim-heading"
      className="reg-teal teal-grid scroll-mt-20 border-b border-hairline py-20 lg:py-24"
    >
      <div className="mx-auto max-w-wide px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <p className="eyebrow eyebrow-dot">{t(locale, "sim.eyebrow")}</p>
            <h2 id="threat-sim-heading" className="mt-2 font-display text-h2 text-ink">
              {t(locale, "sim.heading")}
            </h2>
          </div>
          <div className="lg:col-span-7 lg:self-end">
            <p className="max-w-copy text-lead text-ink-2">
              {t(locale, "sim.lead")}
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label={t(locale, "sim.heading")}
          className="mt-8 inline-flex flex-wrap gap-2 rounded-full border border-hairline-strong bg-sunken p-1"
        >
          <button
            type="button"
            role="tab"
            id="tab-attacks"
            aria-selected={activeTab === "attacks"}
            aria-controls="panel-attacks"
            onClick={() => setActiveTab("attacks")}
            className={`min-h-11 rounded-full px-5 text-ui font-semibold transition-colors ${
              activeTab === "attacks"
                ? "bg-btn text-btn-ink"
                : "text-ink-2 hover:text-ink"
            }`}
          >
            {t(locale, "sim.tabAttacks")}
          </button>
          <button
            type="button"
            role="tab"
            id="tab-dst"
            aria-selected={activeTab === "dst"}
            aria-controls="panel-dst"
            onClick={() => setActiveTab("dst")}
            className={`min-h-11 rounded-full px-5 text-ui font-semibold transition-colors ${
              activeTab === "dst"
                ? "bg-btn text-btn-ink"
                : "text-ink-2 hover:text-ink"
            }`}
          >
            {t(locale, "sim.tabDst")}
          </button>
        </div>

        {activeTab === "attacks" ? (
          <div
            id="panel-attacks"
            role="tabpanel"
            aria-labelledby="tab-attacks"
            className="mt-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-hairline-strong bg-panel p-5">
              <dl className="grid grid-cols-3 gap-6">
                <div>
                  <dt className="font-mono text-micro text-ink-3">
                    {t(locale, "sim.scoreAttacks")}
                  </dt>
                  <dd className="mt-1 font-display text-h3 tabular-nums text-ok">
                    {report ? `${attacksBlocked}/${totalScenarios}` : `0/${totalScenarios}`}
                  </dd>
                </div>
                <div>
                  <dt className="font-mono text-micro text-ink-3">
                    {t(locale, "sim.scoreMutants")}
                  </dt>
                  <dd className="mt-1 font-display text-h3 tabular-nums text-ok">
                    {report ? `${mutantsKilled}/${totalScenarios}` : `0/${totalScenarios}`}
                  </dd>
                </div>
                <div>
                  <dt className="font-mono text-micro text-ink-3">
                    {t(locale, "sim.scoreRuntime")}
                  </dt>
                  <dd className="mt-1 font-mono text-h3 tabular-nums text-ink">
                    {hydrated && report ? `${report.totalDurationMs}ms` : "@open-gbr/threat-sim"}
                  </dd>
                </div>
              </dl>

              <button
                type="button"
                disabled={running}
                onClick={() => void executeFullSuite()}
                className="btn-primary"
              >
                <Play aria-hidden="true" className="h-4 w-4" />
                <span>{running ? t(locale, "sim.running") : t(locale, "sim.runAll")}</span>
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4" aria-live="polite">
              {report ? (
                report.scenarios.map((scenario, idx) => (
                  <article
                    key={scenario.id}
                    className="rounded-xl border border-hairline-strong bg-panel p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 font-mono text-micro text-ink-3">
                          <span>S{idx + 1}</span>
                          <span>·</span>
                          <span>{scenario.layer}</span>
                          <span>·</span>
                          <span className="tabular-nums">
                            {hydrated ? `${scenario.durationMs}ms` : "verified"}
                          </span>
                        </div>
                        <h3 className="mt-1 font-display text-lead font-medium text-ink">
                          {scenario.title}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-sunken px-3 py-1 font-mono text-micro text-ok">
                          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>
                            {scenario.attackBlocked
                              ? t(locale, "sim.statusBlocked")
                              : t(locale, "sim.statusFailed")}
                          </span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-sunken px-3 py-1 font-mono text-micro text-gold">
                          <Bug aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>
                            {scenario.mutantKilled
                              ? t(locale, "sim.statusKilled")
                              : t(locale, "sim.statusFailed")}
                          </span>
                        </span>
                        <button
                          type="button"
                          disabled={running}
                          onClick={() => void handleRunSingle(scenario.id)}
                          className="btn-secondary min-h-9 px-3 py-1 text-micro"
                        >
                          {t(locale, "sim.btnRunOne")}
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-3 border-t border-hairline pt-3 text-ui lg:grid-cols-2">
                      <div className="rounded-lg bg-sunken p-3 font-mono text-micro text-ink-2">
                        <span className="font-semibold text-ok">DEFENCE: </span>
                        {scenario.vectors.map((v) => `${v.name}: ${v.evidence}`).join(" · ")}
                      </div>
                      <div className="rounded-lg bg-sunken p-3 font-mono text-micro text-ink-2">
                        <span className="font-semibold text-gold">
                          MUTANT ({scenario.mutant.mutantName}):{" "}
                        </span>
                        {scenario.mutant.evidence}
                      </div>
                    </div>
                  </article>
                ))
              ) : (
                <div className="rounded-xl border border-hairline-strong bg-panel p-6 font-mono text-micro text-ink-2">
                  Executing real `@open-gbr/threat-sim` suite ({THREAT_SCENARIO_IDS.length} scenarios
                  via WebCrypto, `@sibylline-labs/mandate`, `@sibylline-labs/hera/dst`, and
                  `@sibylline-labs/pragma/browser`)...
                </div>
              )}
            </div>
          </div>
        ) : (
          <div
            id="panel-dst"
            role="tabpanel"
            aria-labelledby="tab-dst"
            className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12"
          >
            <div className="rounded-xl border border-hairline-strong bg-panel p-6 lg:col-span-5">
              <h3 className="font-display text-h3 text-ink">
                HeraDst.run() Parameters
              </h3>
              <p className="mt-1 text-ui text-ink-2">
                Canonical `@open-gbr/rail-twins` fault injection: crashes, duplicate deliveries,
                reordered retries, and timeout-after-mutation.
              </p>

              <div className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="dst-suite"
                    className="block font-mono text-micro text-ink-3"
                  >
                    {t(locale, "sim.dstSuiteLabel")}
                  </label>
                  <select
                    id="dst-suite"
                    value={dstConfig.suiteId}
                    onChange={(e) =>
                      setDstConfig({
                        ...dstConfig,
                        suiteId: e.target.value as DstLabSuiteId,
                      })
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-sunken px-3 text-ui text-ink"
                  >
                    <option value="rars2-quota">RARS2 Seat Quota (No Oversell)</option>
                    <option value="delay-repay">Delay Repay Idempotency (No Double Payout)</option>
                    <option value="lennon-conservation">LENNON Double-Entry Zero-Sum Pence</option>
                  </select>
                </div>

                <div className="grid grid-cols-3 items-end gap-3">
                  <div>
                    <label
                      htmlFor="dst-start-seed"
                      className="block font-mono text-micro text-ink-3"
                    >
                      {t(locale, "sim.dstStartSeed")}
                    </label>
                    <input
                      id="dst-start-seed"
                      type="number"
                      min={1}
                      max={999999}
                      value={dstConfig.startSeed}
                      onChange={(e) =>
                        setDstConfig({
                          ...dstConfig,
                          startSeed: Number.parseInt(e.target.value, 10) || 1,
                        })
                      }
                      className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-sunken px-3 font-mono text-ui tabular-nums text-ink"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="dst-seed-count"
                      className="block font-mono text-micro text-ink-3"
                    >
                      {t(locale, "sim.dstSeedCount")}
                    </label>
                    <select
                      id="dst-seed-count"
                      value={dstConfig.seedCount}
                      onChange={(e) =>
                        setDstConfig({
                          ...dstConfig,
                          seedCount: Number.parseInt(e.target.value, 10) || 100,
                        })
                      }
                      className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-sunken px-3 font-mono text-ui tabular-nums text-ink"
                    >
                      <option value={25}>25</option>
                      <option value={100}>100</option>
                      <option value={250}>250</option>
                      <option value={500}>500</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="dst-capacity"
                      className="block font-mono text-micro text-ink-3"
                    >
                      {t(locale, "sim.dstCapacity")}
                    </label>
                    <input
                      id="dst-capacity"
                      type="number"
                      min={2}
                      max={40}
                      value={dstConfig.capacity}
                      onChange={(e) =>
                        setDstConfig({
                          ...dstConfig,
                          capacity: Number.parseInt(e.target.value, 10) || 8,
                        })
                      }
                      className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-sunken px-3 font-mono text-ui tabular-nums text-ink"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    aria-pressed={!dstConfig.injectMutant}
                    onClick={() => handleRunDst({ ...dstConfig, injectMutant: false })}
                    className={`min-h-11 rounded-lg border px-3 py-2 text-ui font-medium ${
                      !dstConfig.injectMutant
                        ? "border-lime bg-sunken text-ok"
                        : "border-hairline-strong bg-panel text-ink-2"
                    }`}
                  >
                    {t(locale, "sim.dstModeClean")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={dstConfig.injectMutant}
                    onClick={() => handleRunDst({ ...dstConfig, injectMutant: true })}
                    className={`min-h-11 rounded-lg border px-3 py-2 text-ui font-medium ${
                      dstConfig.injectMutant
                        ? "border-coral bg-sunken text-danger"
                        : "border-hairline-strong bg-panel text-ink-2"
                    }`}
                  >
                    {t(locale, "sim.dstModeMutant")}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleRunDst(dstConfig)}
                  className="btn-primary w-full"
                >
                  <Play aria-hidden="true" className="h-4 w-4" />
                  <span>{t(locale, "sim.dstRunBtn")}</span>
                </button>
              </div>
            </div>

            <div
              aria-live="polite"
              className="reg-night specimen-reticles rounded-xl border border-hairline-strong p-6 lg:col-span-7"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
                <div className="flex items-center gap-2 font-mono text-ui text-ink">
                  <Terminal aria-hidden="true" className="h-4 w-4 text-gold" />
                  <span>{dstResult.suiteName}</span>
                </div>
                <span className="font-mono text-micro tabular-nums text-ink-3">
                  {dstResult.seedsRun} seeds · {dstResult.durationMs}ms
                </span>
              </div>

              <div
                className={`mt-4 flex items-center gap-2.5 rounded-lg border px-4 py-3 font-mono text-ui ${
                  dstResult.status === "pass"
                    ? "border-lime/40 bg-panel text-ok"
                    : "border-coral/50 bg-panel text-danger"
                }`}
              >
                {dstResult.status === "pass" ? (
                  <CheckCircle2 aria-hidden="true" className="h-5 w-5 shrink-0" />
                ) : (
                  <ShieldAlert aria-hidden="true" className="h-5 w-5 shrink-0" />
                )}
                <span>
                  {dstResult.status === "pass"
                    ? t(locale, "sim.dstPass")
                    : t(locale, "sim.dstFail")}
                </span>
              </div>

              {dstResult.counterexample ? (
                <div className="mt-4 space-y-3 font-mono text-micro">
                  <div className="rounded-lg border border-hairline bg-panel p-3.5 text-ink">
                    <div className="text-danger">
                      INVARIANT: {dstResult.counterexample.invariantViolated}
                    </div>
                    <div className="mt-1 text-ink-2">
                      SEED #{dstResult.counterexample.seed} · {dstResult.counterexample.detail}
                    </div>
                  </div>
                  <div className="rounded-lg border border-hairline bg-panel p-3.5">
                    <div className="text-ink-3">
                      SHRUNK MINIMAL TRACE ({dstResult.counterexample.minimalSteps.length} steps)
                    </div>
                    <ol className="mt-2 space-y-1.5 text-ink-2">
                      {dstResult.counterexample.minimalSteps.map((step) => (
                        <li key={`${step.step}-${step.actor}-${step.op}`}>
                          <span className="text-gold">step {step.step}</span> · {step.actor} ·{" "}
                          {step.op}
                          {step.fault ? (
                            <span className="text-danger"> [{step.fault}]</span>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>
              ) : (
                <p className="mt-4 font-mono text-micro text-ink-2">
                  Executed {dstResult.seedsRun} deterministic schedules from seed{" "}
                  {dstConfig.startSeed} in {dstResult.durationMs}ms with zero invariant violations.
                  Toggle{" "}
                  <span className="text-gold">{t(locale, "sim.dstModeMutant")}</span> to watch
                  HeraDst catch and shrink a live concurrency bug.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
