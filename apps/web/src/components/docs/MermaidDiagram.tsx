import { useId } from "react";
import { layoutMermaid, layoutMermaidMobile, type FlowLayout, type SequenceLayout } from "../../lib/docs/mermaid.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { ScrollRegion } from "../ScrollRegion.tsx";

const EDGE_LINE_HEIGHT = 14;

function FlowchartSvg({
  layout,
  arrowId,
  label,
  compact = false,
}: {
  readonly layout: FlowLayout;
  readonly arrowId: string;
  readonly label: string;
  readonly compact?: boolean;
}) {
  return (
    <svg
      role="img"
      aria-label={label}
      data-mermaid-diagram="flowchart"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="mx-auto block h-auto w-full"
      style={{ maxWidth: layout.width }}
    >
      <title>{label}</title>
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto"
        >
          <path d="M 0 1.25 L 9.5 5 L 0 8.75 z" className="fill-accent" />
        </marker>
      </defs>

      {/* Connector paths behind nodes */}
      {layout.edges.map((edge) => (
        <path
          key={edge.id}
          d={edge.path}
          fill="none"
          className="stroke-accent"
          strokeWidth={edge.style === "thick" ? 2.25 : 1.5}
          strokeDasharray={edge.style === "dashed" ? "5 4" : undefined}
          strokeLinejoin="round"
          markerEnd={`url(#${arrowId})`}
        />
      ))}

      {/* Nodes */}
      {layout.nodes.map((node) => {
        const cx = node.x + node.width / 2;
        const cy = node.y + node.height / 2;

        if (node.shape === "diamond") {
          const pts = `${cx},${node.y} ${node.x + node.width},${cy} ${cx},${node.y + node.height} ${node.x},${cy}`;
          const lineH = compact ? 14.5 : 15;
          const textH = node.titleLines.length * lineH;
          const startY = cy - textH / 2 + (compact ? 11 : 11.5);
          return (
            <g key={node.id}>
              <polygon
                points={pts}
                className="fill-stub stroke-accent"
                strokeWidth={1.75}
                strokeLinejoin="round"
              />
              {node.titleLines.map((line, i) => (
                <text
                  key={i}
                  x={cx}
                  y={startY + i * lineH}
                  textAnchor="middle"
                  className="fill-ink font-sans"
                  fontSize={compact ? 11.5 : 12}
                  fontWeight={600}
                >
                  {line}
                </text>
              ))}
            </g>
          );
        }

        const narrow = compact && node.width < 160;
        const titleSize = narrow ? 11.5 : 12.5;
        const titleLh = narrow ? 15 : 16;
        const subSize = narrow ? 10 : 10.5;
        const subLh = narrow ? 13.5 : 14.5;
        const titleH = node.titleLines.length * titleLh;
        const subH = node.subLines.length > 0 ? 4 + node.subLines.length * subLh : 0;
        const contentTop = cy - (titleH + subH) / 2;
        const titleStartY = contentTop + (narrow ? 11 : 12);
        const subStartY = contentTop + titleH + 4 + (narrow ? 10 : 10.5);

        return (
          <g key={node.id}>
            <rect
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              className="fill-panel stroke-control-line [rx:var(--radius-sm)]"
              strokeWidth={1.25}
            />
            <rect
              x={node.x + 1}
              y={node.y + 6}
              width={3}
              height={Math.max(8, node.height - 12)}
              className="fill-accent [rx:var(--radius-xs)]"
            />
            {node.titleLines.map((line, i) => (
              <text
                key={`t-${i}`}
                x={cx + 1.5}
                y={titleStartY + i * titleLh}
                textAnchor="middle"
                className="fill-ink font-sans"
                fontSize={titleSize}
                fontWeight={600}
              >
                {line}
              </text>
            ))}
            {node.subLines.map((line, i) => (
              <text
                key={`s-${i}`}
                x={cx + 1.5}
                y={subStartY + i * subLh}
                textAnchor="middle"
                className="fill-ink-2 font-mono"
                fontSize={subSize}
              >
                {line}
              </text>
            ))}
          </g>
        );
      })}

      {/* Edge labels on top so lines never cut across text */}
      {layout.edges.map((edge) => {
        if (!edge.labelBox) return null;
        const lb = edge.labelBox;
        return (
          <g key={`lbl-${edge.id}`}>
            <rect
              x={lb.x}
              y={lb.y}
              width={lb.width}
              height={lb.height}
              className="fill-panel stroke-hairline-strong [rx:var(--radius-xs)]"
              strokeWidth={1}
            />
            {lb.lines.map((line, i) => (
              <text
                key={i}
                x={lb.x + lb.width / 2}
                y={lb.y + 4 + 10.5 + i * EDGE_LINE_HEIGHT}
                textAnchor="middle"
                className="fill-ink-2 font-sans"
                fontSize={11}
                fontWeight={500}
              >
                {line}
              </text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

function SequenceSvg({
  layout,
  arrowId,
  label,
  compact = false,
}: {
  readonly layout: SequenceLayout;
  readonly arrowId: string;
  readonly label: string;
  readonly compact?: boolean;
}) {
  const headFont = compact ? 10.5 : 12.5;
  const headLh = compact ? 14 : 16;
  const msgFont = compact ? 10 : 11;
  const msgLh = compact ? 14 : 15;

  return (
    <svg
      role="img"
      aria-label={label}
      data-mermaid-diagram="sequence"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="mx-auto block h-auto w-full"
      style={{ maxWidth: layout.width }}
    >
      <title>{label}</title>
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="6.5"
          markerHeight="6.5"
          orient="auto"
        >
          <path d="M 0 1.25 L 9.5 5 L 0 8.75 z" className="fill-accent" />
        </marker>
      </defs>

      {/* Lifelines */}
      {layout.participants.map((p) => (
        <g key={`life-${p.id}`}>
          <line
            x1={p.cx}
            y1={p.y + p.height}
            x2={p.cx}
            y2={p.lifelineBottom}
            className="stroke-hairline-strong"
            strokeWidth={1.5}
            strokeDasharray="4 4"
          />
          <line
            x1={p.cx - 8}
            y1={p.lifelineBottom}
            x2={p.cx + 8}
            y2={p.lifelineBottom}
            className="stroke-hairline-strong"
            strokeWidth={1.5}
          />
        </g>
      ))}

      {/* Participant header boxes */}
      {layout.participants.map((p) => {
        const textH = p.lines.length * headLh;
        const startY = p.y + (p.height - textH) / 2 + (compact ? 10.5 : 12);
        return (
          <g key={`head-${p.id}`}>
            <rect
              x={p.x}
              y={p.y}
              width={p.width}
              height={p.height}
              className="fill-panel stroke-accent [rx:var(--radius-sm)]"
              strokeWidth={1.5}
            />
            {p.lines.map((line, i) => (
              <text
                key={i}
                x={p.cx}
                y={startY + i * headLh}
                textAnchor="middle"
                className="fill-ink font-sans"
                fontSize={headFont}
                fontWeight={600}
              >
                {line}
              </text>
            ))}
          </g>
        );
      })}

      {/* Messages */}
      {layout.messages.map((msg) => (
        <g key={msg.id}>
          <path
            d={msg.path}
            fill="none"
            className="stroke-accent"
            strokeWidth={1.5}
            strokeDasharray={msg.dashed ? "6 4" : undefined}
            strokeLinejoin="round"
            markerEnd={`url(#${arrowId})`}
          />
          <rect
            x={msg.labelBox.x}
            y={msg.labelBox.y}
            width={msg.labelBox.width}
            height={msg.labelBox.height}
            className={
              compact
                ? "fill-panel stroke-hairline-strong [rx:var(--radius-xs)]"
                : "fill-sunken [rx:var(--radius-xs)]"
            }
            strokeWidth={compact ? 1 : 0}
          />
          {msg.lines.map((line, i) => (
            <text
              key={i}
              x={msg.labelX}
              y={msg.labelY + (compact ? 10.5 : 11.5) + i * msgLh}
              textAnchor={msg.labelAnchor}
              className="fill-ink font-mono"
              fontSize={msgFont}
              fontWeight={500}
            >
              {line}
            </text>
          ))}
        </g>
      ))}
    </svg>
  );
}

export function MermaidDiagram({
  code,
  title,
  locale,
}: {
  readonly code: string;
  readonly title: string | null;
  readonly locale: Locale;
}) {
  const arrowId = useId();
  const desktop = layoutMermaid(code);
  const mobile = layoutMermaidMobile(code);
  if (!desktop || !mobile) return null;

  const kindLabel = t(locale, desktop.kind === "sequence" ? "docs.diagramSequence" : "docs.diagramFlow");
  const ariaLabel = title ? `${title}: ${desktop.summary}` : desktop.summary;

  return (
    <figure className="my-6 overflow-hidden rounded-sm border border-hairline-strong bg-sunken">
      {title && (
        <figcaption className="border-b border-hairline bg-panel px-3.5 py-2 font-mono text-micro text-ink-2">
          {title}
        </figcaption>
      )}
      <div className="block p-3 sm:hidden">
        {mobile.kind === "flowchart" ? (
          <FlowchartSvg layout={mobile} arrowId={`${arrowId}-m`} label={ariaLabel} compact />
        ) : (
          <SequenceSvg layout={mobile} arrowId={`${arrowId}-m`} label={ariaLabel} compact />
        )}
      </div>
      <div className="hidden sm:block">
        <ScrollRegion label={title ?? kindLabel} className="p-4 focus-visible:-outline-offset-2">
          {desktop.kind === "flowchart" ? (
            <FlowchartSvg layout={desktop} arrowId={`${arrowId}-d`} label={ariaLabel} />
          ) : (
            <SequenceSvg layout={desktop} arrowId={`${arrowId}-d`} label={ariaLabel} />
          )}
        </ScrollRegion>
      </div>
    </figure>
  );
}
