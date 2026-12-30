import { AlertOctagon, CheckCircle2, GitBranch } from "lucide-react";
import { useState } from "react";
import {
  evaluatePragmaEstate,
  type BoundaryMutationId,
} from "../lib/pragma-snapshot.ts";
import { t, type Locale } from "../lib/i18n.ts";

export interface PragmaGraphProps {
  readonly locale: Locale;
}

const MUTATION_BUTTONS: readonly {
  readonly id: BoundaryMutationId;
  readonly labelKey:
    | "pragma.mutClean"
    | "pragma.mutBffTis"
    | "pragma.mutOpenMoney"
    | "pragma.mutCustody"
    | "pragma.mutRetired";
}[] = [
  { id: "clean", labelKey: "pragma.mutClean" },
  { id: "bff-to-tis", labelKey: "pragma.mutBffTis" },
  { id: "open-money-door", labelKey: "pragma.mutOpenMoney" },
  { id: "custody-leak", labelKey: "pragma.mutCustody" },
  { id: "retired-config", labelKey: "pragma.mutRetired" },
];

export function PragmaGraph({ locale }: PragmaGraphProps) {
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
      className="scroll-mt-20 border-b border-hairline bg-ground py-20 lg:py-24"
    >
      <div className="mx-auto max-w-wide px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <p className="eyebrow eyebrow-dot">{t(locale, "pragma.eyebrow")}</p>
            <h2 id="pragma-heading" className="mt-2 font-display text-h2 text-ink">
              {t(locale, "pragma.heading")}
            </h2>
          </div>
          <div className="lg:col-span-7 lg:self-end">
            <p className="max-w-copy text-lead text-ink-2">
              {t(locale, "pragma.lead")}
            </p>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-hairline-strong bg-panel p-4">
          <div className="flex items-center gap-2.5">
            {hasErrors ? (
              <AlertOctagon aria-hidden="true" className="h-5 w-5 text-danger" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-ok" />
            )}
            <span
              aria-live="polite"
              className={`font-mono text-ui font-medium ${
                hasErrors ? "text-danger" : "text-ok"
              }`}
            >
              {hasErrors
                ? `${evaluation.verification.errors.length} ${t(locale, "pragma.statusViolated")}`
                : t(locale, "pragma.statusClean")}
            </span>
          </div>

          <div
            role="group"
            aria-label={t(locale, "pragma.mutateLabel")}
            className="flex flex-wrap items-center gap-2"
          >
            {MUTATION_BUTTONS.map((btn) => (
              <button
                key={btn.id}
                type="button"
                aria-pressed={mutation === btn.id}
                onClick={() => setMutation(btn.id)}
                className={`min-h-10 rounded-full border px-3.5 py-1.5 text-micro font-medium transition-colors ${
                  mutation === btn.id
                    ? btn.id === "clean"
                      ? "border-gold bg-teal text-paper"
                      : "border-danger bg-danger text-paper"
                    : "border-hairline-strong bg-ground text-ink-2 hover:text-ink"
                }`}
              >
                {t(locale, btn.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="specimen-reticles lit rounded-xl border border-hairline-strong bg-panel p-5 lg:col-span-7">
            <div className="flex items-center justify-between border-b border-hairline pb-3">
              <div className="flex items-center gap-2 font-mono text-micro text-ink-3">
                <GitBranch aria-hidden="true" className="h-4 w-4 text-gold" />
                <span>estate: open-gbr · ArchPropertyPack + FinancePropertyPack</span>
              </div>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                {evaluation.nodes.length} Workers · {evaluation.edges.length} RPC edges
              </span>
            </div>

            <div className="mt-4 overflow-x-auto">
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
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#1a6b3c" />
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
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#b92d1b" />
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
                        stroke={edge.violated ? "#b92d1b" : "#1a6b3c"}
                        strokeWidth={edge.violated ? 2.5 : 1.75}
                        strokeDasharray={edge.violated ? "6 4" : undefined}
                        markerEnd={edge.violated ? "url(#arrow-err)" : "url(#arrow-ok)"}
                      />
                    </g>
                  );
                })}

                {evaluation.nodes.map((node) => {
                  const isSelected = node.id === activeNode?.id;
                  const fill = node.hasError
                    ? "#fdf0ee"
                    : isSelected
                      ? "#0d2e2b"
                      : "#fdfcfb";
                  const stroke = node.hasError
                    ? "#b92d1b"
                    : isSelected
                      ? "#8bc540"
                      : "rgba(10, 10, 10, 0.25)";
                  const titleColor = node.hasError
                    ? "#b92d1b"
                    : isSelected
                      ? "#f5f2ee"
                      : "#0a0a0a";
                  const metaColor = node.hasError
                    ? "#7a1d11"
                    : isSelected
                      ? "#a6da6e"
                      : "#1a6b3c";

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
                        rx={12}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={isSelected || node.hasError ? 2 : 1.2}
                      />
                      <circle
                        cx={16}
                        cy={22}
                        r={4}
                        fill={node.hasError ? "#b92d1b" : "#8bc540"}
                      />
                      <text
                        x={28}
                        y={26}
                        fill={titleColor}
                        fontSize={12}
                        fontWeight={600}
                        fontFamily="JetBrains Mono Variable, monospace"
                      >
                        {node.label}
                      </text>
                      <text
                        x={16}
                        y={48}
                        fill={metaColor}
                        fontSize={11}
                        fontFamily="DM Sans Variable, sans-serif"
                      >
                        {node.archetype} · {node.doorCount}d / {node.clientCount}c
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="mt-3 flex flex-wrap gap-2 border-t border-hairline pt-3">
              {evaluation.nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  aria-pressed={node.id === activeNode?.id}
                  onClick={() => setSelectedService(node.id)}
                  className={`min-h-9 rounded-lg border px-2.5 py-1 font-mono text-micro transition-colors ${
                    node.id === activeNode?.id
                      ? "border-gold bg-teal text-paper"
                      : "border-hairline-strong bg-ground text-ink-2 hover:text-ink"
                  }`}
                >
                  {node.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-5 lg:col-span-5">
            <div className="reg-night rounded-xl border border-hairline-strong p-5">
              <p className="eyebrow eyebrow-dot">{t(locale, "pragma.inspectTitle")}</p>
              <pre className="mt-3 overflow-x-auto font-mono text-micro leading-relaxed text-ink">
                {activeNode?.slice ?? ""}
              </pre>
            </div>

            <div className="lit rounded-xl border border-hairline-strong bg-panel p-5">
              <p className="eyebrow">{t(locale, "pragma.findingsTitle")}</p>
              {evaluation.verification.findings.length === 0 ? (
                <p className="mt-3 text-ui text-ok">{t(locale, "pragma.noFindings")}</p>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {evaluation.verification.findings.map((finding, idx) => (
                    <li
                      key={`${finding.slug}-${idx}`}
                      className="rounded-lg border border-danger/35 bg-danger/8 p-3 font-mono text-micro text-danger"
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
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
