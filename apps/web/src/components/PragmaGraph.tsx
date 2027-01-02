import { GitBranch } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  evaluatePragmaEstate,
  type BoundaryMutationId,
} from "../lib/pragma-snapshot.ts";
import {
  layoutPragmaGraph,
  type PragmaGraphLayout,
} from "../lib/pragma-graph-layout.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Card } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/sibylline-cn";

export interface PragmaGraphProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
}

function formatDoorClientSummary(locale: Locale, doors: number, clients: number): string {
  const doorLabel = t(locale, doors === 1 ? "pragma.doorSingular" : "pragma.doorPlural", { count: doors });
  const clientLabel = t(locale, clients === 1 ? "pragma.clientSingular" : "pragma.clientPlural", { count: clients });
  return `${doorLabel} · ${clientLabel}`;
}

interface TopologySvgProps {
  readonly layout: PragmaGraphLayout;
  readonly markerPrefix: string;
  readonly activeServiceId: string | undefined;
  readonly locale: Locale;
  readonly onSelect: (serviceId: string) => void;
}

function TopologySvg({
  layout,
  markerPrefix,
  activeServiceId,
  locale,
  onSelect,
}: TopologySvgProps) {
  const okMarkerId = `${markerPrefix}-ok`;
  const errMarkerId = `${markerPrefix}-err`;
  const isMobile = layout.mode === "mobile";

  return (
    <svg
      role="group"
      data-pragma-svg={layout.mode}
      aria-label={t(locale, "pragma.heading")}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="block h-auto w-full"
    >
      <defs>
        <marker
          id={okMarkerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" className="fill-ok" />
        </marker>
        <marker
          id={errMarkerId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" className="fill-danger" />
        </marker>
      </defs>

      {layout.edges.map((edge) => (
        <path
          key={edge.id}
          data-edge={`${edge.from}->${edge.to}`}
          data-violated={edge.violated ? "true" : "false"}
          d={edge.path}
          fill="none"
          className={edge.violated ? "stroke-danger" : "stroke-ok"}
          strokeWidth={edge.violated ? 2.25 : 1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={edge.violated ? "6 4" : undefined}
          markerEnd={edge.violated ? `url(#${errMarkerId})` : `url(#${okMarkerId})`}
        />
      ))}

      {layout.nodes.map(({ node, x, y, width, height }) => {
        const isSelected = node.id === activeServiceId;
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
        const counts = formatDoorClientSummary(locale, node.doorCount, node.clientCount);

        return (
          <g
            key={node.id}
            role="button"
            tabIndex={0}
            data-service-node={node.id}
            aria-pressed={isSelected}
            transform={`translate(${x}, ${y})`}
            onClick={() => onSelect(node.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(node.id);
              }
            }}
            className="cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <rect
              width={width}
              height={height}
              className={`${box} [rx:var(--radius-sm)]`}
              strokeWidth={isSelected || node.hasError ? 2 : 1.2}
            />
            <circle
              cx={14}
              cy={18}
              r={4}
              className={
                node.hasError
                  ? "fill-danger"
                  : isSelected
                    ? "fill-segment-ink"
                    : "fill-mark-primary"
              }
            />
            <text
              x={25}
              y={22}
              className={`${title} font-mono`}
              fontSize={12.5}
              fontWeight={600}
            >
              {node.label}{" "}
            </text>
            <text
              x={14}
              y={isMobile ? 39 : 41}
              className={`${meta} font-sans`}
              fontSize={12}
              fontWeight={500}
            >
              {node.archetype}{" "}
            </text>
            <text
              x={14}
              y={isMobile ? 54 : 57}
              className={`${meta} font-sans`}
              fontSize={isMobile ? 11.5 : 12}
            >
              {counts}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function PragmaGraph({ locale, headingLevel }: PragmaGraphProps) {
  const [mutation, setMutation] = useState<BoundaryMutationId>("clean");
  const [selectedService, setSelectedService] = useState<string>("open-gbr-web");
  const [selectionTick, setSelectionTick] = useState(0);
  const markerId = useId();
  const inspectRef = useRef<HTMLDivElement | null>(null);

  const evaluation = evaluatePragmaEstate(mutation);
  const activeNode =
    evaluation.nodes.find((n) => n.id === selectedService) ?? evaluation.nodes[0];
  const { errors, findings } = evaluation.verification;
  const isError = (finding: (typeof findings)[number]) => errors.includes(finding);
  const advisories = findings.filter((finding) => !isError(finding)).length;

  const desktopLayout = layoutPragmaGraph(evaluation.nodes, evaluation.edges, "desktop");
  const mobileLayout = layoutPragmaGraph(evaluation.nodes, evaluation.edges, "mobile");

  function handleSelectService(serviceId: string): void {
    setSelectedService(serviceId);
    setSelectionTick((tick) => tick + 1);
  }

  useEffect(() => {
    if (selectionTick === 0) return;
    const panel = inspectRef.current;
    if (!panel || typeof window === "undefined") return;

    const masthead = document.querySelector(".site-masthead");
    const mastheadBottom = masthead ? masthead.getBoundingClientRect().bottom : 0;
    const rect = panel.getBoundingClientRect();
    const topSafe = mastheadBottom + 12;
    const bottomSafe = window.innerHeight - 12;

    if (rect.top >= topSafe && rect.bottom <= bottomSafe) return;

    const behavior: ScrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    const availableHeight = bottomSafe - topSafe;

    if (rect.height <= availableHeight && rect.bottom > bottomSafe) {
      window.scrollBy({ top: rect.bottom - bottomSafe, behavior });
    } else {
      window.scrollBy({ top: rect.top - topSafe, behavior });
    }
  }, [selectionTick]);

  return (
    <section
      id="pragma-graph"
      aria-labelledby="pragma-heading"
      className="border-b border-hairline bg-ground py-14 lg:py-24"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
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
            aria-label={t(locale, "pragma.mutateLabel")}
            value={mutation}
            onValueChange={setMutation}
            options={[
              { value: "clean", label: t(locale, "pragma.mutClean") },
              { value: "bff-to-tis", label: t(locale, "pragma.mutBffTis") },
              { value: "open-money-door", label: t(locale, "pragma.mutOpenMoney") },
              { value: "custody-leak", label: t(locale, "pragma.mutCustody") },
              { value: "gateway-vendor", label: t(locale, "pragma.mutGatewayVendor") },
            ]}
          />
          <Status
            live
            data-testid="pragma-status"
            tone={errors.length > 0 ? "bad" : advisories > 0 ? "ask" : "good"}
            className="mt-4 font-semibold"
          >
            {t(locale, "pragma.counts", { errors: errors.length, advisories })}{" "}
            {t(locale, errors.length > 0 ? "pragma.violated" : "pragma.passes")}
          </Status>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          <Card className="specimen-reticles lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-hairline pb-3">
              <div className="flex items-center gap-2 font-mono text-micro text-ink-3">
                <GitBranch aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
                <span>estate: open-gbr · ArchPropertyPack + FinancePropertyPack</span>
              </div>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                {t(locale, "pragma.workersEdges", {
                  workers: evaluation.nodes.length,
                  edges: evaluation.edges.length,
                })}
              </span>
            </div>

            <div className="mt-4 md:hidden">
              <TopologySvg
                layout={mobileLayout}
                markerPrefix={`${markerId}-m`}
                activeServiceId={activeNode?.id}
                locale={locale}
                onSelect={handleSelectService}
              />
            </div>

            <div className="mt-4 hidden md:block">
              <TopologySvg
                layout={desktopLayout}
                markerPrefix={`${markerId}-d`}
                activeServiceId={activeNode?.id}
                locale={locale}
                onSelect={handleSelectService}
              />
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-hairline pt-3 text-micro text-ink-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <svg aria-hidden="true" viewBox="0 0 22 10" className="h-2.5 w-5 shrink-0">
                    <line x1="0" y1="5" x2="16" y2="5" className="stroke-ok" strokeWidth="1.75" />
                    <path d="M 14 2 L 21 5 L 14 8 z" className="fill-ok" />
                  </svg>
                  <span>{t(locale, "pragma.legendAllowed")}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <svg aria-hidden="true" viewBox="0 0 22 10" className="h-2.5 w-5 shrink-0">
                    <line x1="0" y1="5" x2="16" y2="5" className="stroke-danger" strokeWidth="2" strokeDasharray="4 2" />
                    <path d="M 14 2 L 21 5 L 14 8 z" className="fill-danger" />
                  </svg>
                  <span>{t(locale, "pragma.legendViolated")}</span>
                </span>
              </div>
              <span className="text-ink-3">{t(locale, "pragma.legendHint")}</span>
            </div>
          </Card>

          <div ref={inspectRef} data-testid="pragma-inspect" className="min-w-0 scroll-mt-32 lg:sticky lg:top-32 lg:col-span-5">
            <Card on="night">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="type-eyebrow eyebrow-dot text-ink-3">{t(locale, "pragma.inspectTitle")}</p>
                {activeNode ? (
                  <span className="font-mono text-micro font-semibold text-accent">{activeNode.label}</span>
                ) : null}
              </div>
              <pre className="mt-3 whitespace-pre-wrap wrap-anywhere font-mono text-micro leading-relaxed text-ink">
                {(activeNode?.slice ?? "").replaceAll("->", " \u2192 ")}
              </pre>
            </Card>
          </div>
        </div>

        <Card className="mt-6">
          <p className="type-eyebrow text-ink-3">{t(locale, "pragma.findingsTitle")}</p>
          {findings.length === 0 ? (
            <p className="mt-3 text-ui text-ok">{t(locale, "pragma.noFindings")}</p>
          ) : (
            <ul className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              {findings.map((finding, idx) => (
                <li
                  key={`${finding.slug}-${idx}`}
                  className={cn(
                    "rounded-sm border p-3 font-mono text-micro wrap-anywhere",
                    isError(finding) ? "border-danger/35 bg-danger/8 text-danger" : "border-warn text-warn",
                  )}
                >
                  <div className="font-semibold">
                    {t(locale, isError(finding) ? "pragma.error" : "pragma.advisory")} [{finding.gate}] {finding.slug}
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
    </section>
  );
}
