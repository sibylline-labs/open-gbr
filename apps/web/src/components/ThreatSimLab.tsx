import { AlertTriangle, ArrowUpRight, Code2, Play, Plus, RotateCcw, TableProperties, Terminal } from "lucide-react";
import { useMemo, useState } from "react";
import type { DstReport } from "@sibylline-labs/hera/dst";
import { addPence, formatGbp, isPence, pence, subtractPence, ZERO_PENCE, type Pence } from "@open-gbr/rail-core";
import {
  DELAY_REPAY_NEGATIVE_MUTANTS,
  LENNON_NEGATIVE_MUTANTS,
  RARS2_NEGATIVE_MUTANTS,
  runDelayRepayDst,
  runLennonValueConservationDst,
  runRars2QuotaDst,
  type DelayRepayMutantMode,
  type DelayRepayScheme,
  type LennonMutantMode,
  type Rars2MutantMode,
} from "@open-gbr/rail-twins";
import { t, type Locale } from "../lib/i18n.ts";
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export interface ThreatSimLabProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
}

export type DstLabSuiteId = "rars2-quota" | "delay-repay" | "lennon-conservation";

export type DstMutantChoice =
  | "none"
  | Rars2MutantMode
  | DelayRepayMutantMode
  | LennonMutantMode;

interface DstLabConfig {
  readonly suiteId: DstLabSuiteId;
  readonly startSeed: number;
  readonly seedCount: number;
  readonly capacity: number;
  readonly injectMutant: boolean;
  readonly mutant?: DstMutantChoice;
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

const MUTANT_OPTIONS: Readonly<
  Record<DstLabSuiteId, readonly { readonly value: string; readonly label: string }[]>
> = {
  "rars2-quota": [
    { value: "check-then-yield-race", label: "TOCTOU yield race" },
    { value: "missing-idempotency-key", label: "Missing idempotency key" },
    { value: "double-release-underflow", label: "Double-release underflow" },
  ],
  "delay-repay": [
    { value: "check-then-yield-race", label: "Concurrent payout race" },
    { value: "missing-reconcile-key", label: "Missing reconcile key" },
    { value: "upgrade-pays-full-instead-of-delta", label: "Full pay instead of delta" },
  ],
  "lennon-conservation": [
    { value: "float-round-toc-split", label: "Float rounding drift" },
    { value: "unbalanced-delay-repay", label: "Unbalanced Delay Repay" },
    { value: "duplicate-batch-export-no-reconcile-key", label: "Duplicate batch export" },
  ],
};

const DEFAULT_DST_CONFIG: DstLabConfig = {
  suiteId: "delay-repay",
  startSeed: 1,
  seedCount: 100,
  capacity: 8,
  injectMutant: false,
  mutant: "none",
};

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

function resolveRars2Mutant(config: DstLabConfig): Rars2MutantMode {
  if (!config.injectMutant && (config.mutant === undefined || config.mutant === "none")) return "none";
  if (config.mutant && (RARS2_NEGATIVE_MUTANTS as readonly string[]).includes(config.mutant)) {
    return config.mutant as Rars2MutantMode;
  }
  return RARS2_NEGATIVE_MUTANTS[0];
}

function resolveDelayRepayMutant(config: DstLabConfig): DelayRepayMutantMode {
  if (!config.injectMutant && (config.mutant === undefined || config.mutant === "none")) return "none";
  if (config.mutant && (DELAY_REPAY_NEGATIVE_MUTANTS as readonly string[]).includes(config.mutant)) {
    return config.mutant as DelayRepayMutantMode;
  }
  return DELAY_REPAY_NEGATIVE_MUTANTS[1];
}

function resolveLennonMutant(config: DstLabConfig): LennonMutantMode {
  if (!config.injectMutant && (config.mutant === undefined || config.mutant === "none")) return "none";
  if (config.mutant && (LENNON_NEGATIVE_MUTANTS as readonly string[]).includes(config.mutant)) {
    return config.mutant as LennonMutantMode;
  }
  return LENNON_NEGATIVE_MUTANTS[0];
}

/** Runs the canonical `@open-gbr/rail-twins` DST suites directly in the browser (zero duplication). */
export function runCanonicalDstLab(config: DstLabConfig): DstLabRunResult {
  const startSeed = Math.max(1, Math.min(999_999, Math.trunc(config.startSeed)));
  const count = Math.max(1, Math.min(500, Math.trunc(config.seedCount)));
  const capacity = Math.max(2, Math.min(40, Math.trunc(config.capacity)));

  if (config.suiteId === "rars2-quota") {
    const mutant = resolveRars2Mutant(config);
    return toLabResult(
      runRars2QuotaDst({ capacity, startSeed, count, mutant }),
      mutant !== "none",
      mutant === "none" ? null : mutant,
    );
  }
  if (config.suiteId === "delay-repay") {
    const mutant = resolveDelayRepayMutant(config);
    return toLabResult(
      runDelayRepayDst({ startSeed, count, mutant }),
      mutant !== "none",
      mutant === "none" ? null : mutant,
    );
  }
  const mutant = resolveLennonMutant(config);
  return toLabResult(
    runLennonValueConservationDst({ startSeed, count, mutant }),
    mutant !== "none",
    mutant === "none" ? null : mutant,
  );
}

type DelayMinutes = 10 | 15 | 30 | 60 | 120;
type TicketKind = "single" | "return";
type GuardrailMode = "enforced" | "broken";
type RightPanelView = "results" | "code";

interface ClaimAttempt {
  readonly id: number;
  readonly claimKey: string;
  readonly leg: "outward" | "return";
  readonly delayMinutes: DelayMinutes;
  readonly note: string;
}

interface EvaluatedClaimRow {
  readonly attempt: ClaimAttempt;
  readonly bandLabel: string;
  readonly entitlementPence: Pence;
  readonly paidPence: Pence;
  readonly cumulativePence: Pence;
  readonly overpaid: boolean;
  readonly outcome: string;
}

const REPO_BLOB = "https://github.com/sibylline-labs/open-gbr/blob/main";
const TIS_LEDGER_SOURCE_URL = `${REPO_BLOB}/apps/tis/src/tis-ledger.ts#L716-L813`;
const DELAY_REPAY_DST_SOURCE_URL = `${REPO_BLOB}/packages/rail-twins/src/delay-repay-dst.ts#L175-L270`;

const DEFAULT_LEG_FARE = pence(4000);

function parsePounds(raw: string): Pence | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) return null;
  const [whole = "0", frac = ""] = trimmed.split(".");
  const val = Number.parseInt(whole, 10) * 100 + Number.parseInt(frac.padEnd(2, "0"), 10);
  return isPence(val) ? val : null;
}

function entitlementForDelay(
  singleLegPence: Pence,
  maxCapPence: Pence,
  scheme: DelayRepayScheme,
  delayMinutes: DelayMinutes,
): { readonly label: string; readonly pence: Pence; readonly wholeTicket: boolean } {
  if (delayMinutes < 15 || (scheme === "dr30" && delayMinutes < 30)) {
    return { label: "Below threshold (0%)", pence: ZERO_PENCE, wholeTicket: false };
  }
  if (delayMinutes >= 120) {
    return { label: "120+ min (100% whole ticket)", pence: maxCapPence, wholeTicket: true };
  }
  if (delayMinutes >= 60) {
    return { label: "60\u2013119 min (100% single leg)", pence: singleLegPence, wholeTicket: false };
  }
  if (delayMinutes >= 30) {
    return {
      label: "30\u201359 min (50% single leg)",
      pence: pence(Math.floor((singleLegPence + 1) / 2)),
      wholeTicket: false,
    };
  }
  return {
    label: "15\u201329 min (25% single leg)",
    pence: pence(Math.floor((singleLegPence + 3) / 4)),
    wholeTicket: false,
  };
}

function evaluateClaims(
  claims: readonly ClaimAttempt[],
  singleLegPence: Pence,
  ticketKind: TicketKind,
  scheme: DelayRepayScheme,
  guardrails: GuardrailMode,
): {
  readonly maxCapPence: Pence;
  readonly totalPaidPence: Pence;
  readonly violated: boolean;
  readonly rows: readonly EvaluatedClaimRow[];
} {
  const maxCapPence = ticketKind === "return" ? addPence(singleLegPence, singleLegPence) : singleLegPence;
  let totalPaid = ZERO_PENCE;
  const paidByLeg: Record<"outward" | "return", Pence> = { outward: ZERO_PENCE, return: ZERO_PENCE };
  const seenKeys = new Set<string>();
  const rows: EvaluatedClaimRow[] = [];

  for (const attempt of claims) {
    const leg = ticketKind === "single" ? "outward" : attempt.leg;
    const ent = entitlementForDelay(singleLegPence, maxCapPence, scheme, attempt.delayMinutes);

    if (guardrails === "broken") {
      // Simulates the exact real bugs caught by `rail-twins`: missing reconcile key & paying full band instead of delta.
      const paidPence = ent.pence;
      totalPaid = addPence(totalPaid, paidPence);
      const overpaid = totalPaid > maxCapPence;
      rows.push({
        attempt: { ...attempt, leg },
        bandLabel: ent.label,
        entitlementPence: ent.pence,
        paidPence,
        cumulativePence: totalPaid,
        overpaid,
        outcome:
          paidPence === ZERO_PENCE
            ? "No entitlement at this delay"
            : overpaid
              ? `OVERPAID: paid full ${formatGbp(paidPence)} without checking prior payouts`
              : `Paid full ${formatGbp(paidPence)} (no delta guard)`,
      });
      continue;
    }

    if (seenKeys.has(attempt.claimKey)) {
      rows.push({
        attempt: { ...attempt, leg },
        bandLabel: ent.label,
        entitlementPence: ent.pence,
        paidPence: ZERO_PENCE,
        cumulativePence: totalPaid,
        overpaid: false,
        outcome: "Idempotent replay: same reconcile key already settled (\u00a30.00)",
      });
      continue;
    }
    seenKeys.add(attempt.claimKey);

    let delta = ZERO_PENCE;
    let outcome = "Below delay threshold (\u00a30.00)";

    if (ent.pence > ZERO_PENCE) {
      if (ent.wholeTicket) {
        delta = maxCapPence > totalPaid ? subtractPence(maxCapPence, totalPaid) : ZERO_PENCE;
        outcome =
          delta > ZERO_PENCE
            ? `Paid ${formatGbp(delta)} delta up to whole-ticket cap`
            : "Blocked: 100% ticket cap already paid (\u00a30.00)";
      } else {
        const legPaid = paidByLeg[leg];
        const legDelta = ent.pence > legPaid ? subtractPence(ent.pence, legPaid) : ZERO_PENCE;
        const remainingCap = maxCapPence > totalPaid ? subtractPence(maxCapPence, totalPaid) : ZERO_PENCE;
        delta = legDelta <= remainingCap ? legDelta : remainingCap;
        if (delta > ZERO_PENCE) {
          paidByLeg[leg] = addPence(legPaid, delta);
          outcome =
            legPaid > ZERO_PENCE
              ? `Escalation delta only: +${formatGbp(delta)} (${formatGbp(legPaid)} already paid on leg)`
              : `Settled ${formatGbp(delta)} on ${leg} leg`;
        } else {
          outcome = `Blocked: ${leg} leg already paid to ${formatGbp(legPaid)} (\u00a30.00 delta)`;
        }
      }
      totalPaid = addPence(totalPaid, delta);
    }

    rows.push({
      attempt: { ...attempt, leg },
      bandLabel: ent.label,
      entitlementPence: ent.pence,
      paidPence: delta,
      cumulativePence: totalPaid,
      overpaid: totalPaid > maxCapPence,
      outcome,
    });
  }

  return {
    maxCapPence,
    totalPaidPence: totalPaid,
    violated: totalPaid > maxCapPence,
    rows,
  };
}

interface CodeLine {
  readonly text: string;
  readonly tone?: "muted" | "accent" | "guard" | "broken";
}

function buildTestCodeLines(input: {
  readonly singleLegPence: Pence;
  readonly maxCapPence: Pence;
  readonly ticketKind: TicketKind;
  readonly scheme: DelayRepayScheme;
  readonly guardrails: GuardrailMode;
  readonly nextLeg: "outward" | "return";
  readonly nextDelay: DelayMinutes;
  readonly claims: readonly ClaimAttempt[];
}): readonly CodeLine[] {
  const { singleLegPence, maxCapPence, ticketKind, scheme, guardrails, nextLeg, nextDelay, claims } = input;
  const effectiveLeg = ticketKind === "single" ? "outward" : nextLeg;
  const claimList = claims
    .map((c) => `  { key: "${c.claimKey}", leg: "${c.leg}", delayMinutes: ${c.delayMinutes} },`)
    .join("\n");

  const headerLines: CodeLine[] = [
    { text: "// Live inputs under test (from your settings on the left)", tone: "muted" },
    { text: "const ticket = {", tone: "accent" },
    {
      text: `  singleLegPence: ${singleLegPence}, maxCapPence: ${maxCapPence}, kind: "${ticketKind}", scheme: "${scheme}",`,
      tone: "accent",
    },
    { text: "};", tone: "accent" },
    {
      text: `const nextClaim = { key: "claim-${claims.length + 1}", leg: "${effectiveLeg}", delayMinutes: ${nextDelay} };`,
      tone: "accent",
    },
    { text: `const queuedClaims = [${claims.length > 0 ? "" : "]"}`, tone: "muted" },
    ...(claims.length > 0
      ? [
          ...claimList.split("\n").map((line) => ({ text: line })),
          { text: "];", tone: "muted" as const },
        ]
      : []),
    { text: "" },
    {
      text:
        guardrails === "enforced"
          ? "export function settleDelayRepay(ticket, claims) { // Guarded ledger"
          : "export function settleDelayRepay(ticket, claims) { // BROKEN: guard removed",
    },
    { text: "  let totalPaid = 0;" },
    { text: "  const paidByLeg = { outward: 0, return: 0 };" },
    { text: "  const seenKeys = new Set<string>();" },
    { text: "" },
    { text: "  for (const claim of claims) {" },
    { text: "    const entitlement = bandEntitlementPence(ticket, claim.delayMinutes);" },
  ];

  const guardLines: CodeLine[] =
    guardrails === "enforced"
      ? [
          { text: "    // 1. Reconcile-key idempotency: never settle the same key twice", tone: "guard" },
          { text: "    if (seenKeys.has(claim.key)) continue;", tone: "guard" },
          { text: "    seenKeys.add(claim.key);", tone: "guard" },
          { text: "" },
          { text: "    // 2. Delta-only payout capped at remaining ticket value", tone: "guard" },
          { text: "    const legDelta = Math.max(0, entitlement - paidByLeg[claim.leg]);", tone: "guard" },
          { text: "    const delta = Math.min(legDelta, ticket.maxCapPence - totalPaid);", tone: "guard" },
          { text: "    paidByLeg[claim.leg] += delta;", tone: "guard" },
          { text: "    totalPaid += delta;", tone: "guard" },
        ]
      : [
          { text: "    // BUG: skipped seenKeys reconcile-key check (duplicate replays pay again)", tone: "broken" },
          { text: "    // BUG: pays full band entitlement instead of delta above prior payouts", tone: "broken" },
          { text: "    totalPaid += entitlement; // can exceed ticket.maxCapPence!", tone: "broken" },
        ];

  const footerLines: CodeLine[] = [
    { text: "  }" },
    { text: "" },
    { text: "  // Invariant asserted after every claim:" },
    { text: `  assert(totalPaid <= ${maxCapPence}, "cumulative payouts must never exceed fare");`, tone: "accent" },
    { text: "  return { totalPaid, maxCapPence: ticket.maxCapPence };" },
    { text: "}" },
  ];

  return [...headerLines, ...guardLines, ...footerLines];
}

const INITIAL_CLAIMS: readonly ClaimAttempt[] = [
  {
    id: 1,
    claimKey: "claim-1",
    leg: "outward",
    delayMinutes: 30,
    note: "Initial 30-min delay claim",
  },
];

export function ThreatSimLab({ locale, headingLevel }: ThreatSimLabProps) {
  const [fareInput, setFareInput] = useState<string>("40.00");
  const [ticketKind, setTicketKind] = useState<TicketKind>("single");
  const [scheme, setScheme] = useState<DelayRepayScheme>("dr15");
  const [guardrails, setGuardrails] = useState<GuardrailMode>("enforced");

  const [nextLeg, setNextLeg] = useState<"outward" | "return">("outward");
  const [nextDelay, setNextDelay] = useState<DelayMinutes>(60);
  const [claims, setClaims] = useState<readonly ClaimAttempt[]>(INITIAL_CLAIMS);
  const [rightView, setRightView] = useState<RightPanelView>("results");

  // Optional advanced multi-seed HeraDst stress sweep inside Disclosure
  const [dstConfig, setDstConfig] = useState<DstLabConfig>(DEFAULT_DST_CONFIG);
  const [dstResult, setDstResult] = useState<DstLabRunResult | null>(null);

  const singleLegPence = parsePounds(fareInput) ?? DEFAULT_LEG_FARE;
  const ledger = useMemo(
    () => evaluateClaims(claims, singleLegPence, ticketKind, scheme, guardrails),
    [claims, singleLegPence, ticketKind, scheme, guardrails],
  );

  const codeLines = useMemo(
    () =>
      buildTestCodeLines({
        singleLegPence,
        maxCapPence: ledger.maxCapPence,
        ticketKind,
        scheme,
        guardrails,
        nextLeg,
        nextDelay,
        claims,
      }),
    [singleLegPence, ledger.maxCapPence, ticketKind, scheme, guardrails, nextLeg, nextDelay, claims],
  );

  const appendClaimAndRun = (
    leg: "outward" | "return",
    delayMinutes: DelayMinutes,
    note: string,
    reuseKey?: string,
  ) => {
    setClaims((prev) => {
      const id = prev.length + 1;
      return [
        ...prev,
        {
          id,
          claimKey: reuseKey ?? `claim-${id}`,
          leg,
          delayMinutes,
          note,
        },
      ];
    });
    setRightView("results");
  };

  const handleRunDst = (nextConfig: DstLabConfig) => {
    setDstConfig(nextConfig);
    setDstResult(runCanonicalDstLab(nextConfig));
  };

  const activeMutant = dstConfig.mutant ?? "none";

  return (
    <section
      id="delay-repay-lab"
      aria-labelledby="delay-repay-lab-heading"
      className="reg-band drafting-grid border-b border-hairline py-14 lg:py-20"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="delay-repay-lab-heading"
          eyebrow={t(locale, "sim.eyebrow")}
          title={t(locale, "sim.heading")}
          lead={t(locale, "sim.lead")}
          level={headingLevel}
        />

        <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-5">
            <Card>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                  Step 1 · Your Ticket (X)
                </span>
                <Badge tone="neutral">Cap {formatGbp(ledger.maxCapPence)}</Badge>
              </div>
              <p className="mt-1.5 text-row text-ink-2">
                Editing any setting switches the right panel to the exact function under test. Hit
                Test to run it and flip back to the ledger.
              </p>

              <FieldRow className="mt-4 grid-cols-1 gap-x-3 sm:grid-cols-3">
                <Field label="Single-leg fare (£)">
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={fareInput}
                    onValueChange={(val) => {
                      setFareInput(val);
                      setRightView("code");
                    }}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Ticket">
                  <Select<TicketKind>
                    value={ticketKind}
                    onValueChange={(next) => {
                      setTicketKind(next);
                      if (next === "single") setNextLeg("outward");
                      setRightView("code");
                    }}
                    options={[
                      { value: "single", label: "Single" },
                      { value: "return", label: "Return (2 legs)" },
                    ]}
                  />
                </Field>
                <Field label="Scheme">
                  <Select<DelayRepayScheme>
                    value={scheme}
                    onValueChange={(next) => {
                      setScheme(next);
                      setRightView("code");
                    }}
                    options={[
                      { value: "dr15", label: "DR15 (15m+)" },
                      { value: "dr30", label: "DR30 (30m+)" },
                    ]}
                  />
                </Field>
              </FieldRow>

              <div className="mt-4">
                <SegmentedControl<GuardrailMode>
                  aria-label="Delay Repay ledger guardrails"
                  value={guardrails}
                  onValueChange={(next) => {
                    setGuardrails(next);
                    setRightView("code");
                  }}
                  options={[
                    { value: "enforced", label: "Real Ledger (Guarded)" },
                    { value: "broken", label: "Remove Guard (Broken)" },
                  ]}
                />
              </div>
            </Card>

            <Card>
              <span className="font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                Step 2 · Try to Double-Dip (Y)
              </span>
              <p className="mt-1.5 text-row text-ink-2">
                Claim #1 already paid 50% for a 30-min delay. Queue another claim or replay the same
                key, then run the test.
              </p>

              <FieldRow className="mt-4 grid-cols-1 gap-x-3 sm:grid-cols-2">
                <Field label="Leg">
                  <Select<"outward" | "return">
                    value={ticketKind === "single" ? "outward" : nextLeg}
                    onValueChange={(val) => {
                      setNextLeg(val);
                      setRightView("code");
                    }}
                    options={
                      ticketKind === "return"
                        ? [
                            { value: "outward", label: "Outward leg" },
                            { value: "return", label: "Return leg" },
                          ]
                        : [{ value: "outward", label: "Outward leg" }]
                    }
                  />
                </Field>
                <Field label="Reported delay">
                  <Select<string>
                    value={String(nextDelay)}
                    onValueChange={(v) => {
                      setNextDelay(Number.parseInt(v, 10) as DelayMinutes);
                      setRightView("code");
                    }}
                    options={[
                      { value: "10", label: "10m (0%)" },
                      { value: "15", label: "15m (25%)" },
                      { value: "30", label: "30m (50%)" },
                      { value: "60", label: "60m (100% leg)" },
                      { value: "120", label: "120m (100% all)" },
                    ]}
                  />
                </Field>
              </FieldRow>

              <Button
                variant="primary"
                className="mt-3 w-full"
                onClick={() =>
                  appendClaimAndRun(
                    ticketKind === "single" ? "outward" : nextLeg,
                    nextDelay,
                    `Manual ${nextDelay}m claim`,
                  )
                }
              >
                <Plus aria-hidden="true" className="h-4 w-4 shrink-0" />
                Test claim #{claims.length + 1} ({nextDelay}m)
              </Button>

              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => appendClaimAndRun("outward", 30, "Replay claim-1 (same key)", "claim-1")}
                >
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Replay same key
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => appendClaimAndRun("outward", 30, "Duplicate 30m (fresh key)")}
                >
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Claim 30m again (new ID)
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => appendClaimAndRun("outward", 60, "Escalate delay 30m \u2192 60m")}
                >
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Escalate to 60m
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setClaims(INITIAL_CLAIMS);
                    setRightView("results");
                  }}
                >
                  <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Reset
                </Button>
              </div>
            </Card>
          </div>

          <Card on="night" className="specimen-reticles flex flex-col lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
              <div>
                <span className="flex items-center gap-2 font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                  {rightView === "code" ? (
                    <>
                      <Code2 aria-hidden="true" className="h-4 w-4" />
                      Step 3 · Function Under Test (settleDelayRepay.ts)
                    </>
                  ) : (
                    <>
                      <TableProperties aria-hidden="true" className="h-4 w-4" />
                      Step 3 · Live Payout Ledger
                    </>
                  )}
                </span>
                <p className="mt-1 font-mono text-micro tabular-nums text-ink-3">
                  {rightView === "code"
                    ? `Ready to test ${claims.length} queued claim(s) · ${guardrails === "enforced" ? "Guard active" : "Guard removed"}`
                    : `Total paid: ${formatGbp(ledger.totalPaidPence)} / ${formatGbp(ledger.maxCapPence)} max cap`}
                </p>
              </div>

              <div className="w-full sm:w-auto">
                <SegmentedControl<RightPanelView>
                  size="sm"
                  aria-label="Delay Repay panel view"
                  value={rightView}
                  onValueChange={setRightView}
                  options={[
                    { value: "code", label: "Code" },
                    { value: "results", label: "Results" },
                  ]}
                />
              </div>
            </div>

            {rightView === "code" ? (
              <div className="mt-4 flex flex-1 flex-col justify-between gap-4">
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Delay Repay function under test"
                  className="overflow-x-auto rounded-sm border border-hairline bg-sunken p-3.5 font-mono text-micro leading-relaxed"
                >
                  <ol className="space-y-0.5">
                    {codeLines.map((line, idx) => (
                      <li
                        key={`${idx}-${line.text}`}
                        className={`flex gap-3 whitespace-pre ${
                          line.tone === "guard"
                            ? "bg-ok/10 text-ok"
                            : line.tone === "broken"
                              ? "bg-danger/12 text-danger"
                              : line.tone === "accent"
                                ? "text-accent"
                                : line.tone === "muted"
                                  ? "text-ink-3"
                                  : "text-ink"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="w-6 shrink-0 select-none text-right tabular-nums text-ink-3"
                        >
                          {idx + 1}
                        </span>
                        <span>{line.text || " "}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-micro">
                    <a
                      href={TIS_LEDGER_SOURCE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-accent underline decoration-accent/50 underline-offset-4 hover:decoration-accent"
                    >
                      apps/tis/src/tis-ledger.ts#L716-L813
                      <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    </a>
                    <a
                      href={DELAY_REPAY_DST_SOURCE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-ink-2 underline decoration-ink-3/60 underline-offset-4 hover:text-ink"
                    >
                      delay-repay-dst.ts
                      <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    </a>
                  </div>
                  <Button variant="primary" onClick={() => setRightView("results")}>
                    <Play aria-hidden="true" className="h-4 w-4 shrink-0" />
                    Run Test &amp; View Results
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="mt-4 rounded-sm border border-hairline bg-panel px-4 py-3">
                  <Status
                    live
                    tone={ledger.violated ? "bad" : "good"}
                    className="font-mono text-micro font-semibold"
                  >
                    {ledger.violated
                      ? `INVARIANT BROKEN: Paid ${formatGbp(ledger.totalPaidPence)} on a ${formatGbp(ledger.maxCapPence)} ticket! Switch back to "Real Ledger (Guarded)" to inspect the fix and re-run.`
                      : `INVARIANT HELD: ${formatGbp(ledger.totalPaidPence)} paid across ${ledger.rows.length} claim(s) (never exceeds ${formatGbp(ledger.maxCapPence)} cap). Change any setting to inspect the function under test.`}
                  </Status>
                </div>

                <div className="mt-4">
                  <Table
                    label="Delay Repay payout ledger"
                    columns={["fit", "text", "fit", "fit", "long"]}
                    stack="md"
                    density="compact"
                  >
                    <TableHeader>
                      <TableRow>
                        <TableHead>#</TableHead>
                        <TableHead>Attempt</TableHead>
                        <TableHead align="end">Paid</TableHead>
                        <TableHead align="end">Cumulative</TableHead>
                        <TableHead>Ledger Decision</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledger.rows.map((row) => (
                        <TableRow
                          key={`${row.attempt.id}-${row.attempt.claimKey}`}
                          selected={row.overpaid}
                        >
                          <TableCell label="#" className="font-mono text-micro tabular-nums text-ink-3">
                            {row.attempt.id}
                          </TableCell>
                          <TableCell primary className="font-mono text-micro text-ink">
                            {row.attempt.leg} · {row.attempt.delayMinutes}m ({row.attempt.claimKey})
                          </TableCell>
                          <TableCell
                            align="end"
                            label="Paid"
                            className={
                              row.overpaid
                                ? "font-mono text-micro font-semibold text-danger"
                                : row.paidPence > ZERO_PENCE
                                  ? "font-mono text-micro text-accent"
                                  : "font-mono text-micro text-ink-3"
                            }
                          >
                            +{formatGbp(row.paidPence)}
                          </TableCell>
                          <TableCell
                            align="end"
                            label="Cumulative"
                            className={
                              row.overpaid
                                ? "font-mono text-micro font-semibold text-danger"
                                : "font-mono text-micro text-ink"
                            }
                          >
                            {formatGbp(row.cumulativePence)}
                          </TableCell>
                          <TableCell
                            label="Decision"
                            wrap
                            className={
                              row.overpaid
                                ? "font-mono text-micro font-semibold text-danger"
                                : "font-mono text-micro text-ink-2"
                            }
                          >
                            {row.outcome}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-hairline pt-3 font-mono text-micro">
                  <span className="text-ink-3">Enforced in production:</span>
                  <a
                    href={TIS_LEDGER_SOURCE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-accent underline decoration-accent/50 underline-offset-4 hover:decoration-accent"
                  >
                    apps/tis/src/tis-ledger.ts#L716-L813
                    <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  </a>
                  <a
                    href={DELAY_REPAY_DST_SOURCE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-ink-2 underline decoration-ink-3/60 underline-offset-4 hover:text-ink"
                  >
                    packages/rail-twins/src/delay-repay-dst.ts
                    <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  </a>
                </div>
              </>
            )}
          </Card>
        </div>

        <Disclosure
          className="mt-8"
          summary="Advanced: Run a multi-seed HeraDst concurrency & fault-injection sweep"
        >
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-5">
              <p className="text-row text-ink-2">
                For engineers who want automated chaos testing beyond manual clicks: run{" "}
                <code className="font-mono text-ink">@open-gbr/rail-twins</code> across arbitrary
                deterministic schedules with crashes, duplicate deliveries, and reordered retries,
                or inject any of the 9 real concurrency/accounting bugs.
              </p>

              <Field label={t(locale, "sim.dstSuiteLabel")}>
                <Select<DstLabSuiteId>
                  value={dstConfig.suiteId}
                  onValueChange={(suiteId) =>
                    handleRunDst({ ...dstConfig, suiteId, injectMutant: false, mutant: "none" })
                  }
                  options={[
                    { value: "delay-repay", label: "Delay Repay (no double pay)" },
                    { value: "rars2-quota", label: "RARS2 Quota (no oversell)" },
                    { value: "lennon-conservation", label: "LENNON (zero-sum pence)" },
                  ]}
                />
              </Field>

              <Field label={t(locale, "sim.dstMutantLabel")}>
                <Select<string>
                  value={activeMutant}
                  onValueChange={(mutant) =>
                    handleRunDst({
                      ...dstConfig,
                      injectMutant: mutant !== "none",
                      mutant: mutant as DstMutantChoice,
                    })
                  }
                  options={[
                    { value: "none", label: t(locale, "sim.dstModeClean") },
                    ...MUTANT_OPTIONS[dstConfig.suiteId],
                  ]}
                />
              </Field>

              <FieldRow className="grid-cols-3 gap-x-3">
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
              </FieldRow>

              <Button variant="primary" onClick={() => handleRunDst(dstConfig)} className="w-full">
                <Play aria-hidden="true" className="h-4 w-4 shrink-0" />
                {t(locale, "sim.dstRunBtn")}
              </Button>
            </div>

            <div className="rounded-sm border border-hairline bg-panel p-4 font-mono text-micro lg:col-span-7">
              {dstResult ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
                    <span className="flex items-center gap-2 text-ink">
                      <Terminal aria-hidden="true" className="h-4 w-4 text-accent" />
                      {dstResult.suiteName}
                    </span>
                    <span className="tabular-nums text-ink-3">
                      {dstResult.seedsRun} seeds · {dstResult.durationMs}ms
                    </span>
                  </div>

                  <div
                    className={`mt-3 font-semibold ${
                      dstResult.status === "pass" ? "text-ok" : "text-danger"
                    }`}
                  >
                    {dstResult.status === "pass" ? t(locale, "sim.dstPass") : t(locale, "sim.dstFail")}
                  </div>

                  {dstResult.counterexample ? (
                    <div className="mt-3 space-y-2.5 text-ink-2">
                      <div className="text-danger">
                        INVARIANT: {dstResult.counterexample.invariantViolated} (seed #
                        {dstResult.counterexample.seed})
                      </div>
                      <div>{dstResult.counterexample.detail}</div>
                      <ol className="space-y-1 border-t border-hairline pt-2">
                        {dstResult.counterexample.minimalSteps.map((step) => (
                          <li key={`${step.step}-${step.actor}-${step.op}`}>
                            <span className="text-accent">step {step.step}</span> · {step.actor} ·{" "}
                            {step.op}
                            {step.fault ? <span className="text-danger"> [{step.fault}]</span> : null}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : (
                    <p className="mt-3 text-ink-2">
                      Zero invariant violations across {dstResult.seedsRun} schedules. Pick a bug in{" "}
                      <span className="text-accent">{t(locale, "sim.dstMutantLabel")}</span> to see
                      a shrunk counterexample trace.
                    </p>
                  )}
                </>
              ) : (
                <p className="text-ink-2">
                  Choose a suite and click &ldquo;{t(locale, "sim.dstRunBtn")}&rdquo; to run
                  deterministic fault-injected schedules in your browser.
                </p>
              )}
            </div>
          </div>
        </Disclosure>
      </div>
    </section>
  );
}
