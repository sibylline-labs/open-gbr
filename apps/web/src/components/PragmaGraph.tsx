import { AlertOctagon, CheckCircle2, GitBranch } from "lucide-react";
import { useState } from "react";
import {
  evaluatePragmaEstate,
  type BoundaryMutationId,
} from "../lib/pragma-snapshot.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Card } from "./ui/Card.tsx";
import { ScrollRegion } from "./ui/ScrollRegion.tsx";
import { SegmentedControl } from "./ui/SegmentedControl.tsx";

export interface PragmaGraphProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
}

export function PragmaGraph({ locale, headingLevel }: PragmaGraphProps) {
  const [mutation, setMutation] = useState<BoundaryMutationId>("clean");
  const [selectedService, setSelectedService] = useState<string>("open-gbr-web");

  const evaluation = evaluatePragmaEstate(mutation);
  const activeNode =
    evaluation.nodes.find((n) => n.id === selectedService) ?? evaluation.nodes[0];
  const nodeMap = new Map(evaluation.nodes.map((n) => [n.id, n]));
  const hasErrors = evaluation.verification.errors.length > 0;

  return (
    <section
      id="pragma-graph"
      aria-labelledby="pragma-heading"
      className="border-b border-hairline bg-ground py-14 lg:py-24"
    >
      <div className="mx-auto max-w-wide px-4 sm:px-6 lg:px-10">
        <SectionHeading
          id="pragma-heading"
          eyebrow={t(locale, "pragma.eyebrow")}
          title={t(locale, "pragma.heading")}
          lead={t(locale, "pragma.lead")}
          level={headingLevel}
        />

        <div className="mt-8">
          <SegmentedControl
            stack
            size="sm"
            label={t(locale, "pragma.mutateLabel")}
            value={mutation}
            onChange={setMutation}
            segments={[
              { value: "clean", label: t(locale, "pragma.mutClean") },
              { value: "bff-to-tis", label: t(locale, "pragma.mutBffTis"), danger: true },
              { value: "open-money-door", label: t(locale, "pragma.mutOpenMoney"), danger: true },
              { value: "custody-leak", label: t(locale, "pragma.mutCustody"), danger: true },
              { value: "retired-config", label: t(locale, "pragma.mutRetired"), danger: true },
            ]}
          />
          <div className="mt-4 flex items-start gap-2.5">
            {hasErrors ? (
              <AlertOctagon aria-hidden="true" className="h-5 w-5 shrink-0 text-danger" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="h-5 w-5 shrink-0 text-ok" />
            )}
            <span
              aria-live="polite"
              className={`text-ui font-semibold ${hasErrors ? "text-danger" : "text-ok"}`}
            >
              {hasErrors
                ? `${evaluation.verification.errors.length} ${t(locale, "pragma.statusViolated")}`
                : t(locale, "pragma.statusClean")}
            </span>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Card reticles className="p-5 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-hairline pb-3">
              <div className="flex items-center gap-2 font-mono text-micro text-ink-3">
                <GitBranch aria-hidden="true" className="h-4 w-4 text-gold" />
                <span>estate: open-gbr · ArchPropertyPack + FinancePropertyPack</span>
              </div>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                {evaluation.nodes.length} Workers · {evaluation.edges.length} RPC edges
              </span>
            </div>

            <ScrollRegion label={t(locale, "pragma.heading")} className="mt-4">
              <svg
                role="img"
                aria-label="Live Pragma 2.0 bounded-context service topology graph for Open GBR"
                viewBox="0 0 784 380"
                className="h-auto w-full min-w-130"
              >
                <defs>
                  <marker
                    id="arrow-ok"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" className="fill-ok" />
                  </marker>
                  <marker
                    id="arrow-err"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" className="fill-danger" />
                  </marker>
                </defs>

                {evaluation.edges.map((edge) => {
                  const from = nodeMap.get(edge.from);
                  const to = nodeMap.get(edge.to);
                  if (!from || !to) return null;
                  const x1 = from.x + 214;
                  const y1 = from.y + 34;
                  const x2 = to.x;
                  const y2 = to.y + 34;
                  const mx = (x1 + x2) / 2;
                  const d =
                    edge.violated && y1 === y2
                      ? `M ${x1} ${y1} Q ${mx} ${y1 - 92}, ${x2} ${y2}`
                      : `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
                  return (
                    <g key={edge.id}>
                      <path
                        d={d}
                        fill="none"
                        className={edge.violated ? "stroke-danger" : "stroke-ok"}
                        strokeWidth={edge.violated ? 2.5 : 1.75}
                        strokeDasharray={edge.violated ? "6 4" : undefined}
                        markerEnd={edge.violated ? "url(#arrow-err)" : "url(#arrow-ok)"}
                      />
                    </g>
                  );
                })}

                {evaluation.nodes.map((node) => {
                  const isSelected = node.id === activeNode?.id;
                  const box = node.hasError
                    ? "fill-panel stroke-danger"
                    : isSelected
                      ? "fill-segment stroke-segment"
                      : "fill-panel stroke-control-line";
                  const title = node.hasError
                    ? "fill-danger"
                    : isSelected
                      ? "fill-segment-ink"
                      : "fill-ink";
                  const meta = node.hasError
                    ? "fill-danger"
                    : isSelected
                      ? "fill-segment-ink"
                      : "fill-ink-2";

                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      onClick={() => setSelectedService(node.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        width={214}
                        height={68}
                        className={`${box} [rx:var(--radius-sm)]`}
                        strokeWidth={isSelected || node.hasError ? 2 : 1.2}
                      />
                      <circle
                        cx={16}
                        cy={22}
                        r={4}
                        className={node.hasError ? "fill-danger" : isSelected ? "fill-segment-ink" : "fill-dot"}
                      />
                      <text
                        x={28}
                        y={26}
                        className={`${title} font-mono`}
                        fontSize={12}
                        fontWeight={600}
                      >
                        {node.label}
                      </text>
                      <text
                        x={16}
                        y={48}
                        className={`${meta} font-sans`}
                        fontSize={11}
                      >
                        {node.archetype} · {node.doorCount}d / {node.clientCount}c
                      </text>
                    </g>
                  );
                })}
              </svg>
            </ScrollRegion>

            <div className="mt-3 flex flex-wrap gap-2 border-t border-hairline pt-3">
              {evaluation.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  aria-pressed={node.id === activeNode?.id}
                  onClick={() => setSelectedService(node.id)}
                  className={`min-h-10 rounded-sm border px-2.5 py-1 font-mono text-micro transition-colors ${
                    node.id === activeNode?.id
                      ? "border-segment bg-segment text-segment-ink"
                      : "border-hairline-strong bg-ground text-ink-2 hover:text-ink"
                  }`}
                >
                  {node.label}
                </button>
              ))}
            </div>
          </Card>

          <div className="min-w-0 space-y-5 lg:col-span-5">
            <Card tone="night" className="p-5">
              <p className="eyebrow eyebrow-dot">{t(locale, "pragma.inspectTitle")}</p>
              <ScrollRegion label={t(locale, "pragma.inspectTitle")} className="mt-3">
                <pre className="font-mono text-micro leading-relaxed text-ink">
                  {activeNode?.slice ?? ""}
                </pre>
              </ScrollRegion>
            </Card>

            <Card className="p-5">
              <p className="eyebrow">{t(locale, "pragma.findingsTitle")}</p>
              {evaluation.verification.findings.length === 0 ? (
                <p className="mt-3 text-ui text-ok">{t(locale, "pragma.noFindings")}</p>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {evaluation.verification.findings.map((finding, idx) => (
                    <li
                      key={`${finding.slug}-${idx}`}
                      className="rounded-sm border border-danger/35 bg-danger/8 p-3 font-mono text-micro wrap-anywhere text-danger"
                    >
                      <div className="font-semibold">
                        [{finding.gate}] {finding.slug}
                      </div>
                      <div className="mt-1 text-ink">{finding.message}</div>
                      <div className="mt-1 text-ink-3">
                        {finding.file}:{finding.line} ({finding.service})
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      </div>
    </section>
  );
}
