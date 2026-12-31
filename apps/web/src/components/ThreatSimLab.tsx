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
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MetricStrip } from "@/components/ui/metric-strip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";

export interface ThreatSimLabProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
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
    status: report.status === "pass" ? "pass" : "fail",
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

export function ThreatSimLab({ locale, headingLevel }: ThreatSimLabProps) {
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

  const attacksPanel = (
    <>
      <Card className="flex flex-col justify-between gap-5 p-5 lg:flex-row lg:items-center">
        <MetricStrip
          stack
          className="lg:flex-1"
          metrics={[
            {
              label: t(locale, "sim.scoreAttacks"),
              value: `${attacksBlocked}/${totalScenarios}`,
              tone: "accent",
            },
            {
              label: t(locale, "sim.scoreMutants"),
              value: `${mutantsKilled}/${totalScenarios}`,
              tone: "accent",
            },
            {
              label: t(locale, "sim.scoreRuntime"),
              value: hydrated && report ? `${report.totalDurationMs}ms` : "\u2014",
            },
          ]}
        />
        <Button variant="primary" disabled={running} onClick={() => void executeFullSuite()}>
          <Play aria-hidden="true" className="h-4 w-4 shrink-0" />
          {running ? t(locale, "sim.running") : t(locale, "sim.runAll")}
        </Button>
      </Card>

      <div className="mt-5 grid grid-cols-1 gap-4" aria-live="polite">
        {report ? (
          report.scenarios.map((scenario, idx) => (
            <Card key={scenario.id} render={<article />}>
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
                  <h3 className="mt-1 type-h3 text-ink">
                    {scenario.title}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ok">
                    <ShieldCheck aria-hidden="true" />
                    {scenario.attackBlocked
                      ? t(locale, "sim.statusBlocked")
                      : t(locale, "sim.statusFailed")}
                  </Badge>
                  <Badge tone="accent">
                    <Bug aria-hidden="true" />
                    {scenario.mutantKilled
                      ? t(locale, "sim.statusKilled")
                      : t(locale, "sim.statusFailed")}
                  </Badge>
                  <Button
                    size="sm"
                    disabled={running}
                    onClick={() => void handleRunSingle(scenario.id)}
                  >
                    {t(locale, "sim.btnRunOne")}
                  </Button>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-hairline pt-3 text-ui lg:grid-cols-2">
                <div className="rounded-sm bg-sunken p-3 font-mono text-micro wrap-anywhere text-ink-2">
                  <span className="font-semibold text-ok">DEFENCE: </span>
                  {scenario.vectors.map((v) => `${v.name}: ${v.evidence}`).join(" · ")}
                </div>
                <div className="rounded-sm bg-sunken p-3 font-mono text-micro wrap-anywhere text-ink-2">
                  <span className="font-semibold text-accent">
                    MUTANT ({scenario.mutant.mutantName}):{" "}
                  </span>
                  {scenario.mutant.evidence}
                </div>
              </div>
            </Card>
          ))
        ) : (
          <Card className="p-6 font-mono text-micro wrap-anywhere text-ink-2">
            Executing real `@open-gbr/threat-sim` suite ({THREAT_SCENARIO_IDS.length} scenarios
            via WebCrypto, `@sibylline-labs/mandate`, `@sibylline-labs/hera/dst`, and
            `@sibylline-labs/pragma/browser`)...
          </Card>
        )}
      </div>
    </>
  );

  const dstPanel = (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <Card className="lg:col-span-5">
        <h3 className="type-h3 text-ink">
          HeraDst.run() Parameters
        </h3>
        <p className="mt-1 text-row text-ink-2">
          Canonical `@open-gbr/rail-twins` fault injection: crashes, duplicate deliveries,
          reordered retries, and timeout-after-mutation.
        </p>

        <div className="mt-5 space-y-4">
          <Field label={t(locale, "sim.dstSuiteLabel")}>
            <Select<DstLabSuiteId>
              value={dstConfig.suiteId}
              onValueChange={(suiteId) => setDstConfig({ ...dstConfig, suiteId })}
              options={[
                { value: "rars2-quota", label: "RARS2 Seat Quota (No Oversell)" },
                { value: "delay-repay", label: "Delay Repay Idempotency (No Double Payout)" },
                { value: "lennon-conservation", label: "LENNON Double-Entry Zero-Sum Pence" },
              ]}
            />
          </Field>

          <div className="grid grid-cols-3 gap-3">
            <Field label={t(locale, "sim.dstStartSeed")}>
              <Input
                type="number"
                min={1}
                max={999999}
                value={String(dstConfig.startSeed)}
                onValueChange={(text) =>
                  setDstConfig({
                    ...dstConfig,
                    startSeed: Number.parseInt(text, 10) || 1,
                  })
                }
              />
            </Field>
            <Field label={t(locale, "sim.dstSeedCount")}>
              <Select
                value={String(dstConfig.seedCount)}
                onValueChange={(count) =>
                  setDstConfig({ ...dstConfig, seedCount: Number.parseInt(count, 10) })
                }
                options={["25", "100", "250", "500"].map((value) => ({ value, label: value }))}
              />
            </Field>
            <Field label={t(locale, "sim.dstCapacity")}>
              <Input
                type="number"
                min={2}
                max={40}
                value={String(dstConfig.capacity)}
                onValueChange={(text) =>
                  setDstConfig({
                    ...dstConfig,
                    capacity: Number.parseInt(text, 10) || 8,
                  })
                }
              />
            </Field>
          </div>

          <SegmentedControl
            aria-label={t(locale, "sim.dstSuiteLabel")}
            value={dstConfig.injectMutant ? "mutant" : "clean"}
            onValueChange={(mode) =>
              handleRunDst({ ...dstConfig, injectMutant: mode === "mutant" })
            }
            options={[
              { value: "clean", label: t(locale, "sim.dstModeClean") },
              { value: "mutant", label: t(locale, "sim.dstModeMutant") },
            ]}
          />

          <Button variant="primary" onClick={() => handleRunDst(dstConfig)} className="w-full">
            <Play aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t(locale, "sim.dstRunBtn")}
          </Button>
        </div>
      </Card>

      <Card
        on="night"
        aria-live="polite"
        className="specimen-reticles lg:col-span-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
          <div className="flex items-center gap-2 font-mono text-ui text-ink">
            <Terminal aria-hidden="true" className="h-4 w-4 text-accent" />
            <span>{dstResult.suiteName}</span>
          </div>
          <span className="font-mono text-micro tabular-nums text-ink-3">
            {dstResult.seedsRun} seeds · {dstResult.durationMs}ms
          </span>
        </div>

        <div
          className={`mt-4 flex items-center gap-2.5 rounded-sm border px-4 py-3 font-mono text-ui ${
            dstResult.status === "pass"
              ? "border-ok/40 bg-panel text-ok"
              : "border-danger/50 bg-panel text-danger"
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
            <div className="rounded-sm border border-hairline bg-panel p-3.5 text-ink">
              <div className="text-danger">
                INVARIANT: {dstResult.counterexample.invariantViolated}
              </div>
              <div className="mt-1 text-ink-2">
                SEED #{dstResult.counterexample.seed} · {dstResult.counterexample.detail}
              </div>
            </div>
            <div className="rounded-sm border border-hairline bg-panel p-3.5">
              <div className="text-ink-3">
                SHRUNK MINIMAL TRACE ({dstResult.counterexample.minimalSteps.length} steps)
              </div>
              <ol className="mt-2 space-y-1.5 text-ink-2">
                {dstResult.counterexample.minimalSteps.map((step) => (
                  <li key={`${step.step}-${step.actor}-${step.op}`}>
                    <span className="text-accent">step {step.step}</span> · {step.actor} ·{" "}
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
            <span className="text-accent">{t(locale, "sim.dstModeMutant")}</span> to watch
            HeraDst catch and shrink a live concurrency bug.
          </p>
        )}
      </Card>
    </div>
  );

  return (
    <section
      id="threat-sim"
      aria-labelledby="threat-sim-heading"
      className="reg-band drafting-grid border-b border-hairline py-14 lg:py-24"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="threat-sim-heading"
          eyebrow={t(locale, "sim.eyebrow")}
          title={t(locale, "sim.heading")}
          lead={t(locale, "sim.lead")}
          level={headingLevel}
        />

        <div className="mt-8">
          <Tabs
            label={t(locale, "sim.heading")}
            items={[
              { value: "attacks", label: t(locale, "sim.tabAttacks"), panel: attacksPanel },
              { value: "dst", label: t(locale, "sim.tabDst"), panel: dstPanel },
            ]}
          />
        </div>
      </div>
    </section>
  );
}
