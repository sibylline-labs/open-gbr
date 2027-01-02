/**
 * Pure zero-dependency Mermaid parser and deterministic SVG layout engine for Open GBR docs.
 * Supports `flowchart`/`graph` (`LR`, `RL`, `TB`, `TD`, `BT`) and `sequenceDiagram` with
 * zero DOM or I/O dependencies so Cloudflare Workers SSR, browser hydration, and `bun test`
 * produce identical geometry.
 */

export type FlowDirection = "LR" | "RL" | "TB" | "TD" | "BT";
export type FlowNodeShape = "rect" | "rounded" | "stadium" | "diamond";
export type FlowEdgeStyle = "solid" | "dashed" | "thick";

export interface FlowNode {
  readonly id: string;
  readonly label: string;
  readonly shape: FlowNodeShape;
}

export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string | null;
  readonly style: FlowEdgeStyle;
}

export interface ParsedFlowchart {
  readonly kind: "flowchart";
  readonly direction: FlowDirection;
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
}

export interface SequenceParticipant {
  readonly id: string;
  readonly label: string;
}

export interface SequenceMessage {
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly dashed: boolean;
}

export interface ParsedSequence {
  readonly kind: "sequence";
  readonly participants: readonly SequenceParticipant[];
  readonly messages: readonly SequenceMessage[];
}

export type ParsedMermaid = ParsedFlowchart | ParsedSequence;

export interface PositionedFlowNode {
  readonly id: string;
  readonly label: string;
  readonly shape: FlowNodeShape;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly titleLines: readonly string[];
  readonly subLines: readonly string[];
}

export interface PositionedFlowEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly style: FlowEdgeStyle;
  readonly path: string;
  readonly labelBox: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly lines: readonly string[];
  } | null;
}

export interface FlowLayout {
  readonly kind: "flowchart";
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly PositionedFlowNode[];
  readonly edges: readonly PositionedFlowEdge[];
  readonly summary: string;
}

export interface PositionedParticipant {
  readonly id: string;
  readonly label: string;
  readonly lines: readonly string[];
  readonly cx: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly lifelineBottom: number;
}

export interface PositionedMessage {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly dashed: boolean;
  readonly self: boolean;
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly labelAnchor: "middle" | "start" | "end";
  readonly labelBox: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly lines: readonly string[];
}

export interface SequenceLayout {
  readonly kind: "sequence";
  readonly width: number;
  readonly height: number;
  readonly participants: readonly PositionedParticipant[];
  readonly messages: readonly PositionedMessage[];
  readonly summary: string;
}

export type MermaidLayout = FlowLayout | SequenceLayout;

// ---------------------------------------------------------------------------
// Text measurement & wrapping (calibrated to DM Sans, Arial, JetBrains Mono)
// ---------------------------------------------------------------------------

function estimateTextWidth(text: string, fontSize: number, bold = false, mono = false): number {
  if (mono) {
    return Math.ceil(text.length * fontSize * (bold ? 0.66 : 0.63));
  }
  let units = 0;
  for (const ch of text) {
    if (ch === " ") units += 0.3;
    else if ("ilI|!.,:;'`·".includes(ch)) units += 0.32;
    else if ("ftjr()[]{}".includes(ch)) units += 0.38;
    else if ("mwMW@#%&".includes(ch)) units += 0.82;
    else if (/[A-Z]/.test(ch)) units += 0.66;
    else units += 0.56;
  }
  return Math.ceil(units * fontSize * (bold ? 1.06 : 1));
}

function splitLongToken(token: string, maxWidth: number, fontSize: number, bold: boolean, mono: boolean): string[] {
  if (estimateTextWidth(token, fontSize, bold, mono) <= maxWidth) return [token];
  // Prefer breaking at URL / domain / path / symbol / camelCase boundaries (never inside `...`).
  const parts = token.split(/(?<=[/?&=·+_-])|(?<=\.)(?!\.)|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  if (parts.length > 1) {
    const out: string[] = [];
    let current = "";
    for (const part of parts) {
      const candidate = current ? `${current}${part}` : part;
      if (current && estimateTextWidth(candidate, fontSize, bold, mono) > maxWidth) {
        out.push(current);
        current = part;
      } else {
        current = candidate;
      }
    }
    if (current) out.push(current);
    if (out.every((line) => estimateTextWidth(line, fontSize, bold, mono) <= maxWidth * 1.12)) {
      return out;
    }
  }
  const approxChars = Math.max(8, Math.floor(maxWidth / (fontSize * (mono ? 0.64 : 0.6))));
  const chunks: string[] = [];
  for (let i = 0; i < token.length; i += approxChars) {
    chunks.push(token.slice(i, i + approxChars));
  }
  return chunks;
}

function wrapText(text: string, maxWidth: number, fontSize: number, bold = false, mono = false): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";

  for (const rawWord of words) {
    const pieces = splitLongToken(rawWord, maxWidth, fontSize, bold, mono);
    for (const piece of pieces) {
      const candidate = current ? `${current} ${piece}` : piece;
      if (current && estimateTextWidth(candidate, fontSize, bold, mono) > maxWidth) {
        lines.push(current);
        current = piece;
      } else {
        current = candidate;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function splitTitleAndSub(label: string, shape: FlowNodeShape): { readonly title: string; readonly sub: string | null } {
  if (shape === "diamond") return { title: label, sub: null };
  const match = label.match(/^(.+?)\s+(\([^()]+\))$/);
  if (match && match[1]!.length >= 3 && match[2]!.length >= 4) {
    return { title: match[1]!.trim(), sub: match[2]!.trim() };
  }
  return { title: label, sub: null };
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

function stripQuotes(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, " ").trim();
  }
  return trimmed.replace(/<br\s*\/?>/gi, " ").trim();
}

interface ParsedNodeToken {
  readonly id: string;
  readonly label: string | null;
  readonly shape: FlowNodeShape | null;
  readonly rest: string;
}

function consumeNodeToken(input: string): ParsedNodeToken | null {
  const s = input.trimStart();
  const idMatch = s.match(/^([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)/);
  if (!idMatch) return null;
  const id = idMatch[1]!;
  const after = s.slice(id.length);

  const shapePatterns: readonly { readonly open: string; readonly close: string; readonly shape: FlowNodeShape }[] = [
    { open: "([", close: "])", shape: "stadium" },
    { open: "[", close: "]", shape: "rect" },
    { open: "{", close: "}", shape: "diamond" },
    { open: "(", close: ")", shape: "rounded" },
  ];

  for (const spec of shapePatterns) {
    if (!after.startsWith(spec.open)) continue;
    let i = spec.open.length;
    let inQuote = false;
    while (i < after.length) {
      const ch = after[i]!;
      if (ch === '"' && after[i - 1] !== "\\") {
        inQuote = !inQuote;
        i += 1;
        continue;
      }
      if (!inQuote && after.startsWith(spec.close, i)) {
        const rawLabel = after.slice(spec.open.length, i);
        return {
          id,
          label: stripQuotes(rawLabel),
          shape: spec.shape,
          rest: after.slice(i + spec.close.length),
        };
      }
      i += 1;
    }
  }

  return { id, label: null, shape: null, rest: after };
}

interface ParsedEdgeOp {
  readonly style: FlowEdgeStyle;
  readonly label: string | null;
  readonly rest: string;
}

function consumeEdgeOp(input: string): ParsedEdgeOp | null {
  const s = input.trimStart();

  // `-->|"label"|`, `-->|label|`, `-.->|"label"|`, `==>|"label"|`, `-->`, `-.->`, `==>`
  const arrowMatch = s.match(/^(-+\.+-+>|==+>|--+>)/);
  if (arrowMatch) {
    const rawArrow = arrowMatch[1]!;
    const style: FlowEdgeStyle = rawArrow.includes(".") ? "dashed" : rawArrow.includes("=") ? "thick" : "solid";
    const afterArrow = s.slice(rawArrow.length).trimStart();
    if (afterArrow.startsWith("|")) {
      const endPipe = afterArrow.indexOf("|", 1);
      if (endPipe !== -1) {
        return {
          style,
          label: stripQuotes(afterArrow.slice(1, endPipe)),
          rest: afterArrow.slice(endPipe + 1),
        };
      }
    }
    return { style, label: null, rest: afterArrow };
  }

  // `-- "label" -->` or `-- label -->`
  const inlineLabelMatch = s.match(/^--\s+(.+?)\s+-->/);
  if (inlineLabelMatch) {
    return {
      style: "solid",
      label: stripQuotes(inlineLabelMatch[1]!),
      rest: s.slice(inlineLabelMatch[0].length),
    };
  }

  return null;
}

function parseFlowchart(lines: readonly string[], direction: FlowDirection): ParsedFlowchart | null {
  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const register = (token: ParsedNodeToken): string => {
    const existing = nodeMap.get(token.id);
    if (existing) {
      if (token.label !== null || token.shape !== null) {
        nodeMap.set(token.id, {
          id: token.id,
          label: token.label ?? existing.label,
          shape: token.shape ?? existing.shape,
        });
      }
    } else {
      nodeMap.set(token.id, {
        id: token.id,
        label: token.label ?? token.id,
        shape: token.shape ?? "rect",
      });
    }
    return token.id;
  };

  for (const rawLine of lines) {
    const cleaned = rawLine.replace(/%%.*$/, "").trim().replace(/;+$/, "").trim();
    if (!cleaned) continue;
    if (/^(subgraph|end|classDef|class|style|linkStyle|click)\b/i.test(cleaned)) continue;

    const first = consumeNodeToken(cleaned);
    if (!first) continue;
    let prevId = register(first);
    let cursor = first.rest.trimStart();

    while (cursor.length > 0) {
      const op = consumeEdgeOp(cursor);
      if (!op) break;
      const next = consumeNodeToken(op.rest);
      if (!next) break;
      const nextId = register(next);
      edges.push({
        from: prevId,
        to: nextId,
        label: op.label && op.label.length > 0 ? op.label : null,
        style: op.style,
      });
      prevId = nextId;
      cursor = next.rest.trimStart();
    }
  }

  if (nodeMap.size === 0) return null;
  return {
    kind: "flowchart",
    direction,
    nodes: [...nodeMap.values()],
    edges,
  };
}

function parseSequenceDiagram(lines: readonly string[]): ParsedSequence | null {
  const participantMap = new Map<string, SequenceParticipant>();
  const messages: SequenceMessage[] = [];

  const ensureParticipant = (id: string, label?: string): void => {
    const existing = participantMap.get(id);
    if (!existing) {
      participantMap.set(id, { id, label: label ?? id });
    } else if (label) {
      participantMap.set(id, { id, label });
    }
  };

  for (const rawLine of lines) {
    const cleaned = rawLine.replace(/%%.*$/, "").trim();
    if (!cleaned) continue;

    const partMatch = cleaned.match(/^(?:participant|actor)\s+([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)(?:\s+as\s+(.+))?$/i);
    if (partMatch) {
      ensureParticipant(partMatch[1]!, partMatch[2] ? stripQuotes(partMatch[2]) : undefined);
      continue;
    }

    const msgMatch = cleaned.match(/^([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)\s*:\s*(.*)$/);
    if (msgMatch) {
      const [, from, arrow, to, text] = msgMatch;
      ensureParticipant(from!);
      ensureParticipant(to!);
      messages.push({
        from: from!,
        to: to!,
        text: text!.trim(),
        dashed: arrow!.startsWith("--"),
      });
    }
  }

  if (participantMap.size === 0 || messages.length === 0) return null;
  return {
    kind: "sequence",
    participants: [...participantMap.values()],
    messages,
  };
}

export function parseMermaid(source: string): ParsedMermaid | null {
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd());
  const firstIdx = lines.findIndex((line) => {
    const t = line.replace(/%%.*$/, "").trim();
    return t.length > 0;
  });
  if (firstIdx === -1) return null;

  const header = lines[firstIdx]!.replace(/%%.*$/, "").trim();
  const rest = lines.slice(firstIdx + 1);

  const flowMatch = header.match(/^(?:flowchart|graph)\s+(LR|RL|TB|TD|BT)\b/i);
  if (flowMatch) {
    return parseFlowchart(rest, flowMatch[1]!.toUpperCase() as FlowDirection);
  }
  if (/^sequenceDiagram\b/i.test(header)) {
    return parseSequenceDiagram(rest);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Flowchart layout
// ---------------------------------------------------------------------------

const TITLE_FONT_SIZE = 12.5;
const TITLE_LINE_HEIGHT = 16;
const SUB_FONT_SIZE = 11;
const SUB_LINE_HEIGHT = 14.5;
const EDGE_FONT_SIZE = 11;
const EDGE_LINE_HEIGHT = 14;

function measureFlowNode(node: FlowNode, maxInnerWidth: number): {
  readonly width: number;
  readonly height: number;
  readonly titleLines: readonly string[];
  readonly subLines: readonly string[];
} {
  const { title, sub } = splitTitleAndSub(node.label, node.shape);
  if (node.shape === "diamond") {
    const titleLines = wrapText(title, Math.min(maxInnerWidth, 128), 12, true);
    const maxLineW = Math.max(...titleLines.map((l) => estimateTextWidth(l, 12, true)));
    const textH = titleLines.length * 15;
    return {
      width: Math.max(146, maxLineW + 64),
      height: Math.max(82, textH + 46),
      titleLines,
      subLines: [],
    };
  }

  const titleLines = wrapText(title, maxInnerWidth, TITLE_FONT_SIZE, true, false);
  const subLines = sub ? wrapText(sub, maxInnerWidth, SUB_FONT_SIZE, false, true) : [];
  const maxTitleW = Math.max(...titleLines.map((l) => estimateTextWidth(l, TITLE_FONT_SIZE, true, false)));
  const maxSubW = subLines.length > 0 ? Math.max(...subLines.map((l) => estimateTextWidth(l, SUB_FONT_SIZE, false, true))) : 0;
  const contentW = Math.max(maxTitleW, maxSubW);
  const contentH =
    titleLines.length * TITLE_LINE_HEIGHT +
    (subLines.length > 0 ? 4 + subLines.length * SUB_LINE_HEIGHT : 0);

  return {
    width: Math.max(132, contentW + 32),
    height: Math.max(50, contentH + 22),
    titleLines,
    subLines,
  };
}

function measureEdgeLabel(label: string, maxWidth: number): {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly string[];
} {
  const lines = wrapText(label, maxWidth, EDGE_FONT_SIZE, false);
  const textW = Math.max(...lines.map((l) => estimateTextWidth(l, EDGE_FONT_SIZE, false)));
  return {
    width: textW + 14,
    height: lines.length * EDGE_LINE_HEIGHT + 8,
    lines,
  };
}

function detectLinearChain(chart: ParsedFlowchart): {
  readonly ordered: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
} | null {
  if (chart.nodes.length < 4 || chart.edges.length !== chart.nodes.length - 1) return null;
  const outMap = new Map<string, FlowEdge[]>();
  const inCount = new Map<string, number>();
  for (const node of chart.nodes) {
    outMap.set(node.id, []);
    inCount.set(node.id, 0);
  }
  for (const edge of chart.edges) {
    outMap.get(edge.from)?.push(edge);
    inCount.set(edge.to, (inCount.get(edge.to) ?? 0) + 1);
  }
  const sources = chart.nodes.filter((n) => (inCount.get(n.id) ?? 0) === 0);
  if (sources.length !== 1) return null;
  for (const node of chart.nodes) {
    if ((inCount.get(node.id) ?? 0) > 1 || (outMap.get(node.id)?.length ?? 0) > 1) return null;
  }

  const nodeById = new Map(chart.nodes.map((n) => [n.id, n]));
  const ordered: FlowNode[] = [];
  const orderedEdges: FlowEdge[] = [];
  let cur: FlowNode | undefined = sources[0];
  const visited = new Set<string>();
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    ordered.push(cur);
    const nextEdge = outMap.get(cur.id)?.[0];
    if (!nextEdge) break;
    orderedEdges.push(nextEdge);
    cur = nodeById.get(nextEdge.to);
  }
  if (ordered.length !== chart.nodes.length) return null;
  return { ordered, edges: orderedEdges };
}

function layoutWrappedPipeline(
  ordered: readonly FlowNode[],
  orderedEdges: readonly FlowEdge[],
  summary: string,
): FlowLayout {
  const hasLabels = orderedEdges.some((e) => e.label !== null);
  const cols = hasLabels ? 2 : ordered.length <= 4 ? 2 : 3;
  const padX = 20;
  const padY = 20;
  const nodeWidth = hasLabels ? 242 : 206;
  const colGap = hasLabels ? 176 : 36;
  const rowGap = hasLabels ? 62 : 44;

  const measured = ordered.map((node) => ({
    node,
    box: measureFlowNode(node, nodeWidth - 28),
  }));
  const rowCount = Math.ceil(ordered.length / cols);
  const rowHeights: number[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    const slice = measured.slice(r * cols, (r + 1) * cols);
    rowHeights.push(Math.max(...slice.map((m) => m.box.height)));
  }

  const rowTops: number[] = [];
  let curY = padY;
  for (let r = 0; r < rowCount; r += 1) {
    rowTops.push(curY);
    curY += rowHeights[r]! + rowGap;
  }

  const positionedNodes: PositionedFlowNode[] = measured.map(({ node, box }, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const rowH = rowHeights[r]!;
    const x = padX + c * (nodeWidth + colGap);
    const y = rowTops[r]! + Math.round((rowH - box.height) / 2);
    return {
      id: node.id,
      label: node.label,
      shape: node.shape,
      x,
      y,
      width: nodeWidth,
      height: box.height,
      titleLines: box.titleLines,
      subLines: box.subLines,
    };
  });

  const nodeById = new Map(positionedNodes.map((n) => [n.id, n]));
  const positionedEdges: PositionedFlowEdge[] = orderedEdges.map((edge, idx) => {
    const from = nodeById.get(edge.from)!;
    const to = nodeById.get(edge.to)!;
    const sameRow = Math.floor(idx / cols) === Math.floor((idx + 1) / cols);

    if (sameRow) {
      const x1 = from.x + from.width;
      const y1 = from.y + from.height / 2;
      const x2 = to.x;
      const y2 = to.y + to.height / 2;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const measuredLabel = edge.label ? measureEdgeLabel(edge.label, colGap - 22) : null;
      return {
        id: `${edge.from}-${edge.to}-${idx}`,
        from: edge.from,
        to: edge.to,
        style: edge.style,
        path: `M ${x1} ${y1} L ${x2} ${y2}`,
        labelBox: measuredLabel
          ? {
              x: Math.round(midX - measuredLabel.width / 2),
              y: Math.round(midY - measuredLabel.height / 2),
              width: measuredLabel.width,
              height: measuredLabel.height,
              lines: measuredLabel.lines,
            }
          : null,
      };
    }

    // Wrap cleanly from bottom-center of last node on row R across inter-row channel into top-center of col 0 on row R+1.
    const r = Math.floor(idx / cols);
    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y;
    const channelY = rowTops[r]! + rowHeights[r]! + Math.round(rowGap / 2);
    const rad = 10;
    const path = [
      `M ${x1} ${y1}`,
      `L ${x1} ${channelY - rad}`,
      `Q ${x1} ${channelY}, ${x1 - rad} ${channelY}`,
      `L ${x2 + rad} ${channelY}`,
      `Q ${x2} ${channelY}, ${x2} ${channelY + rad}`,
      `L ${x2} ${y2}`,
    ].join(" ");
    const spanW = Math.abs(x1 - x2) - 40;
    const measuredLabel = edge.label ? measureEdgeLabel(edge.label, Math.max(160, spanW)) : null;
    const midX = (x1 + x2) / 2;

    return {
      id: `${edge.from}-${edge.to}-${idx}`,
      from: edge.from,
      to: edge.to,
      style: edge.style,
      path,
      labelBox: measuredLabel
        ? {
            x: Math.round(midX - measuredLabel.width / 2),
            y: Math.round(channelY - measuredLabel.height / 2),
            width: measuredLabel.width,
            height: measuredLabel.height,
            lines: measuredLabel.lines,
          }
        : null,
    };
  });

  const width = padX * 2 + cols * nodeWidth + (cols - 1) * colGap;
  const height = rowTops[rowCount - 1]! + rowHeights[rowCount - 1]! + padY;

  return {
    kind: "flowchart",
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges,
    summary,
  };
}

function cubicBezierPoint(
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
  p3: readonly [number, number],
  t: number,
): readonly [number, number] {
  const u = 1 - t;
  const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
  const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
  return [x, y];
}

function diamondEdgeX(node: PositionedFlowNode, side: "left" | "right", y: number): number {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const hw = node.width / 2;
  const hh = node.height / 2;
  const frac = Math.max(0, 1 - Math.abs(y - cy) / hh);
  return side === "right" ? cx + hw * frac : cx - hw * frac;
}

function layoutLayeredDag(chart: ParsedFlowchart, summary: string): FlowLayout {
  const vertical = chart.direction === "TB" || chart.direction === "TD" || chart.direction === "BT";
  const reverse = chart.direction === "RL" || chart.direction === "BT";

  // 1. Assign topological layers (longest path from sources).
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const orderIndex = new Map<string, number>();
  chart.nodes.forEach((node, idx) => {
    incoming.set(node.id, []);
    outgoing.set(node.id, []);
    orderIndex.set(node.id, idx);
  });
  for (const edge of chart.edges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge.to);
    incoming.get(edge.to)?.push(edge.from);
  }

  const layer = new Map<string, number>();
  for (const node of chart.nodes) layer.set(node.id, 0);
  for (let pass = 0; pass < chart.nodes.length; pass += 1) {
    let changed = false;
    for (const edge of chart.edges) {
      if (edge.from === edge.to) continue;
      const fromL = layer.get(edge.from) ?? 0;
      const toL = layer.get(edge.to) ?? 0;
      if (fromL + 1 > toL && toL < chart.nodes.length) {
        layer.set(edge.to, fromL + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Pull pure sources directly adjacent to their earliest target (eliminates long spanning edges).
  for (const node of chart.nodes) {
    if ((incoming.get(node.id)?.length ?? 0) === 0) {
      const targets = outgoing.get(node.id) ?? [];
      if (targets.length > 0) {
        const minTarget = Math.min(...targets.map((id) => layer.get(id) ?? 0));
        if (minTarget > 1) {
          layer.set(node.id, minTarget - 1);
        }
      }
    }
  }

  const maxLayer = Math.max(0, ...layer.values());
  if (reverse) {
    for (const [id, l] of layer) layer.set(id, maxLayer - l);
  }

  // Assign weakly connected components so disjoint flows never interleave or cross.
  const componentOf = new Map<string, number>();
  let nextComp = 0;
  for (const node of chart.nodes) {
    if (componentOf.has(node.id)) continue;
    const compId = nextComp++;
    const queue = [node.id];
    componentOf.set(node.id, compId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const neighbor of [...(outgoing.get(cur) ?? []), ...(incoming.get(cur) ?? [])]) {
        if (!componentOf.has(neighbor)) {
          componentOf.set(neighbor, compId);
          queue.push(neighbor);
        }
      }
    }
  }

  // Group nodes by layer.
  const columns: FlowNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of chart.nodes) {
    columns[layer.get(node.id) ?? 0]!.push(node);
  }
  for (const col of columns) {
    col.sort((a, b) => (componentOf.get(a.id) ?? 0) - (componentOf.get(b.id) ?? 0) || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0));
  }

  // Barycenter ordering within each component (2 forward/backward sweeps) to minimize edge crossings.
  const posInCol = new Map<string, number>();
  const syncPositions = () => {
    for (const col of columns) {
      col.forEach((node, idx) => posInCol.set(node.id, idx));
    }
  };
  syncPositions();

  for (let sweep = 0; sweep < 2; sweep += 1) {
    for (let c = 1; c < columns.length; c += 1) {
      columns[c]!.sort((a, b) => {
        const compDiff = (componentOf.get(a.id) ?? 0) - (componentOf.get(b.id) ?? 0);
        if (compDiff !== 0) return compDiff;
        const pa = incoming.get(a.id) ?? [];
        const pb = incoming.get(b.id) ?? [];
        const avgA = pa.length > 0 ? pa.reduce((s, id) => s + (posInCol.get(id) ?? 0), 0) / pa.length : (orderIndex.get(a.id) ?? 0);
        const avgB = pb.length > 0 ? pb.reduce((s, id) => s + (posInCol.get(id) ?? 0), 0) / pb.length : (orderIndex.get(b.id) ?? 0);
        return avgA - avgB || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
      });
      syncPositions();
    }
    for (let c = columns.length - 2; c >= 0; c -= 1) {
      columns[c]!.sort((a, b) => {
        const compDiff = (componentOf.get(a.id) ?? 0) - (componentOf.get(b.id) ?? 0);
        if (compDiff !== 0) return compDiff;
        const ca = outgoing.get(a.id) ?? [];
        const cb = outgoing.get(b.id) ?? [];
        const avgA = ca.length > 0 ? ca.reduce((s, id) => s + (posInCol.get(id) ?? 0), 0) / ca.length : (orderIndex.get(a.id) ?? 0);
        const avgB = cb.length > 0 ? cb.reduce((s, id) => s + (posInCol.get(id) ?? 0), 0) / cb.length : (orderIndex.get(b.id) ?? 0);
        return avgA - avgB || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
      });
      syncPositions();
    }
  }

  // Measure every node cleanly.
  const maxInnerW = columns.length >= 5 ? 148 : columns.length === 4 ? 156 : 182;
  const measured = new Map(chart.nodes.map((node) => [node.id, measureFlowNode(node, maxInnerW)]));

  if (vertical) {
    // Vertical TB/TD layout: layers are rows, nodes spread horizontally within each row.
    const padX = 24;
    const padY = 20;
    const hGap = 24;
    const rowHeights = columns.map((col) => Math.max(...col.map((n) => measured.get(n.id)!.height)));
    const rowWidths = columns.map(
      (col) => col.reduce((s, n) => s + measured.get(n.id)!.width, 0) + Math.max(0, col.length - 1) * hGap,
    );
    const totalW = Math.max(420, ...rowWidths) + padX * 2;
    const rowGaps = columns.slice(0, -1).map((_, r) => {
      const crossing = chart.edges.filter((e) => (layer.get(e.from) ?? 0) === r && (layer.get(e.to) ?? 0) === r + 1 && e.label);
      return crossing.length > 0 ? 58 : 40;
    });

    const positionedNodes: PositionedFlowNode[] = [];
    let curY = padY;
    columns.forEach((col, r) => {
      const rowW = rowWidths[r]!;
      let curX = Math.round((totalW - rowW) / 2);
      for (const node of col) {
        const box = measured.get(node.id)!;
        positionedNodes.push({
          id: node.id,
          label: node.label,
          shape: node.shape,
          x: curX,
          y: curY + Math.round((rowHeights[r]! - box.height) / 2),
          width: box.width,
          height: box.height,
          titleLines: box.titleLines,
          subLines: box.subLines,
        });
        curX += box.width + hGap;
      }
      curY += rowHeights[r]! + (rowGaps[r] ?? 0);
    });

    const nodeById = new Map(positionedNodes.map((n) => [n.id, n]));
    const positionedEdges: PositionedFlowEdge[] = chart.edges.map((edge, idx) => {
      const from = nodeById.get(edge.from)!;
      const to = nodeById.get(edge.to)!;
      const x1 = from.x + from.width / 2;
      const y1 = from.y + from.height;
      const x2 = to.x + to.width / 2;
      const y2 = to.y;
      const my = (y1 + y2) / 2;
      const path = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
      const measuredLabel = edge.label ? measureEdgeLabel(edge.label, 148) : null;
      const [lx, ly] = cubicBezierPoint([x1, y1], [x1, my], [x2, my], [x2, y2], 0.5);
      return {
        id: `${edge.from}-${edge.to}-${idx}`,
        from: edge.from,
        to: edge.to,
        style: edge.style,
        path,
        labelBox: measuredLabel
          ? {
              x: Math.round(lx - measuredLabel.width / 2),
              y: Math.round(ly - measuredLabel.height / 2),
              width: measuredLabel.width,
              height: measuredLabel.height,
              lines: measuredLabel.lines,
            }
          : null,
      };
    });

    return {
      kind: "flowchart",
      width: totalW,
      height: curY + padY,
      nodes: positionedNodes,
      edges: positionedEdges,
      summary,
    };
  }

  // Horizontal LR/RL layout.
  const padX = 20;
  const padY = 20;
  const vGap = 20;
  const colWidths = columns.map((col) => Math.max(...col.map((n) => measured.get(n.id)!.width)));

  // Size each inter-column gap to comfortably fit the widest edge label crossing it.
  const edgeLabelMaxW = columns.length >= 4 ? 136 : 156;
  const colGaps = columns.slice(0, -1).map((_, c) => {
    const crossing = chart.edges.filter(
      (e) =>
        Math.min(layer.get(e.from) ?? 0, layer.get(e.to) ?? 0) === c &&
        Math.max(layer.get(e.from) ?? 0, layer.get(e.to) ?? 0) === c + 1 &&
        e.label !== null,
    );
    if (crossing.length === 0) return 34;
    const widest = Math.max(...crossing.map((e) => measureEdgeLabel(e.label!, edgeLabelMaxW).width));
    return Math.max(58, widest + 24);
  });

  const colLefts: number[] = [];
  let curX = padX;
  for (let c = 0; c < columns.length; c += 1) {
    colLefts.push(curX);
    curX += colWidths[c]! + (colGaps[c] ?? 0);
  }
  const totalWidth = curX + padX;

  // Compute vertical stacks per column, centered around the tallest column, then align
  // single-node continuations cleanly with their parent/child centers where possible.
  const colHeights = columns.map(
    (col) => col.reduce((s, n) => s + measured.get(n.id)!.height, 0) + Math.max(0, col.length - 1) * vGap,
  );
  const maxColH = Math.max(...colHeights);

  const nodePositions = new Map<string, { x: number; y: number; width: number; height: number }>();
  columns.forEach((col, c) => {
    let y = padY + Math.round((maxColH - colHeights[c]!) / 2);
    for (const node of col) {
      const box = measured.get(node.id)!;
      const x = colLefts[c]! + Math.round((colWidths[c]! - box.width) / 2);
      nodePositions.set(node.id, { x, y, width: box.width, height: box.height });
      y += box.height + vGap;
    }
  });

  // Align single-node columns with their immediate parent(s) so straight pipelines stay level.
  for (let c = 1; c < columns.length; c += 1) {
    const col = columns[c]!;
    if (col.length !== 1) continue;
    const node = col[0]!;
    const parents = incoming.get(node.id) ?? [];
    if (parents.length === 0) continue;
    const targetCenterY =
      parents.reduce((sum, pid) => {
        const p = nodePositions.get(pid)!;
        return sum + p.y + p.height / 2;
      }, 0) / parents.length;
    const cur = nodePositions.get(node.id)!;
    const idealY = Math.max(padY, Math.min(padY + maxColH - cur.height, Math.round(targetCenterY - cur.height / 2)));
    nodePositions.set(node.id, { ...cur, y: idealY });
  }

  // Also align column 0 when it has 1 node and points into a column whose primary chain sits higher.
  if (columns.length > 1 && columns[0]!.length === 1) {
    const root = columns[0]![0]!;
    const children = outgoing.get(root.id) ?? [];
    if (children.length > 0) {
      const avgY =
        children.reduce((sum, cid) => {
          const ch = nodePositions.get(cid)!;
          return sum + ch.y + ch.height / 2;
        }, 0) / children.length;
      const cur = nodePositions.get(root.id)!;
      const idealY = Math.max(padY, Math.min(padY + maxColH - cur.height, Math.round(avgY - cur.height / 2)));
      nodePositions.set(root.id, { ...cur, y: idealY });
    }
  }

  const positionedNodes: PositionedFlowNode[] = chart.nodes.map((node) => {
    const pos = nodePositions.get(node.id)!;
    const box = measured.get(node.id)!;
    return {
      id: node.id,
      label: node.label,
      shape: node.shape,
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      titleLines: box.titleLines,
      subLines: box.subLines,
    };
  });
  const nodeById = new Map(positionedNodes.map((n) => [n.id, n]));

  // Sort outgoing edges per source by target Y and incoming edges per target by source Y
  // so port attachments spread smoothly without crossing.
  const outSlots = new Map<string, FlowEdge[]>();
  const inSlots = new Map<string, FlowEdge[]>();
  for (const edge of chart.edges) {
    outSlots.set(edge.from, [...(outSlots.get(edge.from) ?? []), edge]);
    inSlots.set(edge.to, [...(inSlots.get(edge.to) ?? []), edge]);
  }
  for (const list of outSlots.values()) {
    list.sort((a, b) => {
      const ya = nodeById.get(a.to)!.y + nodeById.get(a.to)!.height / 2;
      const yb = nodeById.get(b.to)!.y + nodeById.get(b.to)!.height / 2;
      return ya - yb;
    });
  }
  for (const list of inSlots.values()) {
    list.sort((a, b) => {
      const ya = nodeById.get(a.from)!.y + nodeById.get(a.from)!.height / 2;
      const yb = nodeById.get(b.from)!.y + nodeById.get(b.from)!.height / 2;
      return ya - yb;
    });
  }

  const slotY = (node: PositionedFlowNode, index: number, total: number): number => {
    if (total <= 1) return node.y + node.height / 2;
    const usable = Math.min(node.height * 0.56, total * 12);
    const start = node.y + node.height / 2 - usable / 2;
    return start + (usable * index) / (total - 1);
  };

  interface DraftEdge {
    readonly id: string;
    readonly from: string;
    readonly to: string;
    readonly style: FlowEdgeStyle;
    readonly path: string;
    readonly gapKey: number;
    labelBox: {
      x: number;
      y: number;
      readonly width: number;
      readonly height: number;
      readonly lines: readonly string[];
    } | null;
  }

  const draftEdges: DraftEdge[] = chart.edges.map((edge, idx) => {
    const from = nodeById.get(edge.from)!;
    const to = nodeById.get(edge.to)!;
    const outs = outSlots.get(edge.from) ?? [edge];
    const ins = inSlots.get(edge.to) ?? [edge];
    const outIdx = outs.indexOf(edge);
    const inIdx = ins.indexOf(edge);

    const y1 = slotY(from, outIdx, outs.length);
    const y2 = slotY(to, inIdx, ins.length);
    const forward = to.x >= from.x;
    const x1 =
      from.shape === "diamond"
        ? diamondEdgeX(from, forward ? "right" : "left", y1)
        : forward
          ? from.x + from.width
          : from.x;
    const x2 =
      to.shape === "diamond"
        ? diamondEdgeX(to, forward ? "left" : "right", y2)
        : forward
          ? to.x
          : to.x + to.width;

    const mx = (x1 + x2) / 2;
    const path = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
    const gapKey = Math.min(layer.get(edge.from) ?? 0, layer.get(edge.to) ?? 0);

    let labelBox: DraftEdge["labelBox"] = null;
    if (edge.label) {
      const m = measureEdgeLabel(edge.label, edgeLabelMaxW);
      const tPos = outs.length > 2 ? 0.56 : 0.5;
      const [lx, ly] = cubicBezierPoint([x1, y1], [mx, y1], [mx, y2], [x2, y2], tPos);
      const minX = Math.min(x1, x2) + 6;
      const maxX = Math.max(x1, x2) - m.width - 6;
      const clampedX = maxX >= minX ? Math.max(minX, Math.min(maxX, Math.round(lx - m.width / 2))) : Math.round(lx - m.width / 2);
      labelBox = {
        x: clampedX,
        y: Math.round(ly - m.height / 2),
        width: m.width,
        height: m.height,
        lines: m.lines,
      };
    }

    return {
      id: `${edge.from}-${edge.to}-${idx}`,
      from: edge.from,
      to: edge.to,
      style: edge.style,
      path,
      gapKey,
      labelBox,
    };
  });

  // Resolve any vertical overlap between edge labels sharing the same column gap.
  const labelsByGap = new Map<number, DraftEdge[]>();
  for (const edge of draftEdges) {
    if (!edge.labelBox) continue;
    labelsByGap.set(edge.gapKey, [...(labelsByGap.get(edge.gapKey) ?? []), edge]);
  }
  for (const group of labelsByGap.values()) {
    group.sort((a, b) => a.labelBox!.y - b.labelBox!.y);
    for (let i = 1; i < group.length; i += 1) {
      const prev = group[i - 1]!.labelBox!;
      const cur = group[i]!.labelBox!;
      const minY = prev.y + prev.height + 6;
      if (cur.y < minY) cur.y = minY;
    }
  }

  let maxY = padY + maxColH;
  for (const edge of draftEdges) {
    if (edge.labelBox) {
      maxY = Math.max(maxY, edge.labelBox.y + edge.labelBox.height);
    }
  }

  return {
    kind: "flowchart",
    width: totalWidth,
    height: maxY + padY,
    nodes: positionedNodes,
    edges: draftEdges,
    summary,
  };
}

function layoutFlowchart(chart: ParsedFlowchart): FlowLayout {
  const summary = `Flow diagram: ${chart.nodes.map((n) => n.label).join(" to ")}.`;
  if (chart.direction === "LR" || chart.direction === "RL") {
    const chain = detectLinearChain(chart);
    if (chain) {
      const ordered = chart.direction === "RL" ? chain.ordered.toReversed() : chain.ordered;
      return layoutWrappedPipeline(ordered, chain.edges, summary);
    }
  }
  return layoutLayeredDag(chart, summary);
}

// ---------------------------------------------------------------------------
// Sequence diagram layout
// ---------------------------------------------------------------------------

function layoutSequence(seq: ParsedSequence): SequenceLayout {
  const count = seq.participants.length;
  const padX = 24;
  const padY = 20;
  const colSpacing = count <= 3 ? 236 : 204;
  const headerW = Math.min(204, colSpacing - 24);
  const measuredHeaders = seq.participants.map((p) => {
    const lines = wrapText(p.label, headerW - 22, 12.5, true);
    const w = Math.max(146, Math.min(headerW, Math.max(...lines.map((l) => estimateTextWidth(l, 12.5, true))) + 26));
    const h = Math.max(42, lines.length * 16 + 18);
    return { p, lines, w, h };
  });
  const headerH = Math.max(...measuredHeaders.map((h) => h.h));

  const firstCx = padX + Math.round(headerW / 2);
  const cxById = new Map<string, number>();
  seq.participants.forEach((p, idx) => {
    cxById.set(p.id, firstCx + idx * colSpacing);
  });

  // Compute width (leave extra room on right if rightmost participant has a self-message).
  const lastCx = firstCx + (count - 1) * colSpacing;
  const totalWidth = Math.max(680, lastCx + Math.round(headerW / 2) + padX);

  let curY = padY + headerH + 34;
  const positionedMessages: PositionedMessage[] = [];

  const SEQ_FONT = 11;
  seq.messages.forEach((msg, idx) => {
    const fromX = cxById.get(msg.from)!;
    const toX = cxById.get(msg.to)!;

    if (msg.from === msg.to) {
      const pIdx = seq.participants.findIndex((p) => p.id === msg.from);
      const nextLifelineX = pIdx >= 0 && pIdx < count - 1 ? cxById.get(seq.participants[pIdx + 1]!.id)! : totalWidth - padX;
      const loopW = 30;
      const loopH = 26;
      const spaceToNext = nextLifelineX - (fromX + loopW + 18);
      const placeLeft = spaceToNext < 120 && pIdx > 0;
      const dir = placeLeft ? -1 : 1;
      const prevLifelineX = pIdx > 0 ? cxById.get(seq.participants[pIdx - 1]!.id)! : padX;
      const maxLabelW = placeLeft
        ? Math.max(120, fromX - loopW - 18 - prevLifelineX)
        : Math.max(120, spaceToNext);
      const lines = wrapText(msg.text, maxLabelW, SEQ_FONT, false, true);
      const textW = Math.max(...lines.map((l) => estimateTextWidth(l, SEQ_FONT, false, true)));
      const textH = lines.length * 15;
      const topY = curY;
      const bottomY = curY + loopH;
      const path = `M ${fromX} ${topY} L ${fromX + dir * loopW} ${topY} L ${fromX + dir * loopW} ${bottomY} L ${fromX} ${bottomY}`;
      const labelX = placeLeft ? fromX - loopW - 10 : fromX + loopW + 10;
      const boxY = Math.round(topY + loopH / 2 - textH / 2 - 4);
      const boxW = textW + 12;
      const boxH = textH + 8;

      positionedMessages.push({
        id: `${msg.from}-${msg.to}-${idx}`,
        from: msg.from,
        to: msg.to,
        dashed: msg.dashed,
        self: true,
        path,
        labelX,
        labelY: boxY + 4,
        labelAnchor: placeLeft ? "end" : "start",
        labelBox: {
          x: placeLeft ? labelX - boxW + 6 : labelX - 6,
          y: boxY,
          width: boxW,
          height: boxH,
        },
        lines,
      });

      curY = bottomY + Math.max(38, Math.round(textH / 2) + 26);
      return;
    }

    const span = Math.abs(toX - fromX);
    const lines = wrapText(msg.text, Math.max(140, span - 32), SEQ_FONT, false, true);
    const textW = Math.max(...lines.map((l) => estimateTextWidth(l, SEQ_FONT, false, true)));
    const textH = lines.length * 15;
    const midX = Math.round((fromX + toX) / 2);
    const arrowY = curY + textH + 10;
    const boxW = textW + 14;
    const boxH = textH + 6;
    const boxY = arrowY - textH - 10;

    positionedMessages.push({
      id: `${msg.from}-${msg.to}-${idx}`,
      from: msg.from,
      to: msg.to,
      dashed: msg.dashed,
      self: false,
      path: `M ${fromX} ${arrowY} L ${toX} ${arrowY}`,
      labelX: midX,
      labelY: boxY + 3,
      labelAnchor: "middle",
      labelBox: {
        x: Math.round(midX - boxW / 2),
        y: boxY,
        width: boxW,
        height: boxH,
      },
      lines,
    });

    curY = arrowY + 30;
  });

  const lifelineBottom = curY - 4;
  const totalHeight = lifelineBottom + 18;

  const positionedParticipants: PositionedParticipant[] = measuredHeaders.map(({ p, lines, w, h }) => {
    const cx = cxById.get(p.id)!;
    return {
      id: p.id,
      label: p.label,
      lines,
      cx,
      x: Math.round(cx - w / 2),
      y: padY + Math.round((headerH - h) / 2),
      width: w,
      height: h,
      lifelineBottom,
    };
  });

  const summary = `Sequence diagram between ${seq.participants.map((p) => p.label).join(", ")} (${seq.messages.length} steps).`;

  return {
    kind: "sequence",
    width: totalWidth,
    height: totalHeight,
    participants: positionedParticipants,
    messages: positionedMessages,
    summary,
  };
}

export function layoutMermaid(source: string): MermaidLayout | null {
  const parsed = parseMermaid(source);
  if (!parsed) return null;
  if (parsed.kind === "flowchart") return layoutFlowchart(parsed);
  return layoutSequence(parsed);
}

// ---------------------------------------------------------------------------
// Mobile layouts (always <= 316px wide so diagrams never clip on 375px phones)
// ---------------------------------------------------------------------------

const MOBILE_WIDTH = 316;

function measureMobileNode(node: FlowNode, boxWidth: number): {
  readonly width: number;
  readonly height: number;
  readonly titleLines: readonly string[];
  readonly subLines: readonly string[];
} {
  const { title, sub } = splitTitleAndSub(node.label, node.shape);
  if (node.shape === "diamond") {
    const titleLines = wrapText(title, Math.min(boxWidth - 56, 128), 11.5, true, false);
    const maxLineW = Math.max(...titleLines.map((l) => estimateTextWidth(l, 11.5, true, false)));
    const textH = titleLines.length * 14.5;
    return {
      width: Math.min(boxWidth, Math.max(146, maxLineW + 60)),
      height: Math.max(76, textH + 42),
      titleLines,
      subLines: [],
    };
  }
  const innerW = Math.max(84, boxWidth - 24);
  const titleSize = boxWidth < 160 ? 11.5 : 12.5;
  const titleLh = boxWidth < 160 ? 15 : 16;
  const subSize = boxWidth < 160 ? 10 : 10.5;
  const subLh = boxWidth < 160 ? 13.5 : 14.5;

  const titleLines = wrapText(title, innerW, titleSize, true, false);
  const subLines = sub ? wrapText(sub, innerW, subSize, false, true) : [];
  const contentH =
    titleLines.length * titleLh +
    (subLines.length > 0 ? 4 + subLines.length * subLh : 0);

  return {
    width: boxWidth,
    height: Math.max(46, contentH + 20),
    titleLines,
    subLines,
  };
}

function layoutFlowchartMobile(chart: ParsedFlowchart): FlowLayout {
  const summary = `Flow diagram: ${chart.nodes.map((n) => n.label).join(" to ")}.`;
  const padX = 12;
  const padY = 16;
  const reverse = chart.direction === "RL" || chart.direction === "BT";

  // Build adjacency and partition weakly connected components so disjoint flows never cross.
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const orderIndex = new Map<string, number>();
  chart.nodes.forEach((node, idx) => {
    incoming.set(node.id, []);
    outgoing.set(node.id, []);
    orderIndex.set(node.id, idx);
  });
  for (const edge of chart.edges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge.to);
    incoming.get(edge.to)?.push(edge.from);
  }

  const components: FlowNode[][] = [];
  const seen = new Set<string>();
  for (const node of chart.nodes) {
    if (seen.has(node.id)) continue;
    const comp: FlowNode[] = [];
    const queue = [node.id];
    seen.add(node.id);
    const nodeByIdAll = new Map(chart.nodes.map((n) => [n.id, n]));
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(nodeByIdAll.get(cur)!);
      for (const neighbor of [...(outgoing.get(cur) ?? []), ...(incoming.get(cur) ?? [])]) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    comp.sort((a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0));
    components.push(comp);
  }

  const positionedNodes: PositionedFlowNode[] = [];
  const positionedEdges: PositionedFlowEdge[] = [];
  let curY = padY;

  for (let compIdx = 0; compIdx < components.length; compIdx += 1) {
    const compNodes = components[compIdx]!;
    const compSet = new Set(compNodes.map((n) => n.id));
    const compEdges = chart.edges.filter((e) => compSet.has(e.from) && compSet.has(e.to));

    // Topological longest-path layer assignment inside this component.
    const layer = new Map<string, number>();
    for (const node of compNodes) layer.set(node.id, 0);
    for (let pass = 0; pass < compNodes.length; pass += 1) {
      let changed = false;
      for (const edge of compEdges) {
        if (edge.from === edge.to) continue;
        const fromL = layer.get(edge.from) ?? 0;
        const toL = layer.get(edge.to) ?? 0;
        if (fromL + 1 > toL && toL < compNodes.length) {
          layer.set(edge.to, fromL + 1);
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (const node of compNodes) {
      if ((incoming.get(node.id)?.length ?? 0) === 0) {
        const targets = outgoing.get(node.id) ?? [];
        if (targets.length > 0) {
          const minTarget = Math.min(...targets.map((id) => layer.get(id) ?? 0));
          if (minTarget > 1) layer.set(node.id, minTarget - 1);
        }
      }
    }
    const maxLayer = Math.max(0, ...layer.values());
    if (reverse) {
      for (const [id, l] of layer) layer.set(id, maxLayer - l);
    }

    const rows: FlowNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
    for (const node of compNodes) rows[layer.get(node.id) ?? 0]!.push(node);

    // Barycenter sort within each row to minimize crossings.
    const posInRow = new Map<string, number>();
    const syncRowPos = () => {
      for (const row of rows) row.forEach((n, idx) => posInRow.set(n.id, idx));
    };
    syncRowPos();
    for (let sweep = 0; sweep < 2; sweep += 1) {
      for (let r = 1; r < rows.length; r += 1) {
        rows[r]!.sort((a, b) => {
          const pa = incoming.get(a.id) ?? [];
          const pb = incoming.get(b.id) ?? [];
          const avgA = pa.length > 0 ? pa.reduce((s, id) => s + (posInRow.get(id) ?? 0), 0) / pa.length : (orderIndex.get(a.id) ?? 0);
          const avgB = pb.length > 0 ? pb.reduce((s, id) => s + (posInRow.get(id) ?? 0), 0) / pb.length : (orderIndex.get(b.id) ?? 0);
          return avgA - avgB || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
        });
        syncRowPos();
      }
      for (let r = rows.length - 2; r >= 0; r -= 1) {
        rows[r]!.sort((a, b) => {
          const ca = outgoing.get(a.id) ?? [];
          const cb = outgoing.get(b.id) ?? [];
          const avgA = ca.length > 0 ? ca.reduce((s, id) => s + (posInRow.get(id) ?? 0), 0) / ca.length : (orderIndex.get(a.id) ?? 0);
          const avgB = cb.length > 0 ? cb.reduce((s, id) => s + (posInRow.get(id) ?? 0), 0) / cb.length : (orderIndex.get(b.id) ?? 0);
          return avgA - avgB || (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
        });
        syncRowPos();
      }
    }

    const fanOutLayers = new Set<number>();
    const nodeById = new Map<string, PositionedFlowNode>();

    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r]!;
      if (r > 0) {
        const crossing = compEdges.filter((e) => (layer.get(e.from) ?? 0) === r - 1 && (layer.get(e.to) ?? 0) === r);
        const labeled = crossing.filter((e) => e.label !== null);
        if (row.length >= 3) {
          curY += 24;
        } else if (labeled.length === 0) {
          curY += 28;
        } else {
          const maxLabelW = labeled.length >= 2 ? 124 : 260;
          const tallestLabel = Math.max(...labeled.map((e) => measureEdgeLabel(e.label!, maxLabelW).height));
          curY += labeled.length >= 3 ? Math.max(82, tallestLabel * 2 + 30) : Math.max(54, tallestLabel + 36);
        }
      }

      if (row.length === 1) {
        const node = row[0]!;
        const boxW = node.shape === "diamond" ? 210 : MOBILE_WIDTH - padX * 2;
        const m = measureMobileNode(node, boxW);
        const placed: PositionedFlowNode = {
          id: node.id,
          label: node.label,
          shape: node.shape,
          x: Math.round((MOBILE_WIDTH - m.width) / 2),
          y: curY,
          width: m.width,
          height: m.height,
          titleLines: m.titleLines,
          subLines: m.subLines,
        };
        positionedNodes.push(placed);
        nodeById.set(node.id, placed);
        curY += m.height;
      } else if (row.length === 2) {
        const gap = 12;
        const colW = Math.floor((MOBILE_WIDTH - padX * 2 - gap) / 2);
        const ms = row.map((node) => ({ node, m: measureMobileNode(node, colW) }));
        const rowH = Math.max(...ms.map((x) => x.m.height));
        ms.forEach(({ node, m }, idx) => {
          const placed: PositionedFlowNode = {
            id: node.id,
            label: node.label,
            shape: node.shape,
            x: padX + idx * (colW + gap),
            y: curY + Math.round((rowH - m.height) / 2),
            width: m.width,
            height: m.height,
            titleLines: m.titleLines,
            subLines: m.subLines,
          };
          positionedNodes.push(placed);
          nodeById.set(node.id, placed);
        });
        curY += rowH;
      } else {
        // 3+ nodes in one layer: lay out as a clean 2-column sub-grid with a 28px central bus channel.
        fanOutLayers.add(r);
        const busGap = 28;
        const colW = Math.floor((MOBILE_WIDTH - padX * 2 - busGap) / 2);
        const subRowCount = Math.ceil(row.length / 2);
        for (let sr = 0; sr < subRowCount; sr += 1) {
          const pair = row.slice(sr * 2, sr * 2 + 2);
          const hasLabelInPair = pair.some((n) => compEdges.some((e) => e.to === n.id && e.label !== null));
          if (sr > 0) curY += hasLabelInPair ? 38 : 14;
          else if (hasLabelInPair) curY += 18;
          const ms = pair.map((node) => ({ node, m: measureMobileNode(node, colW) }));
          const subH = Math.max(...ms.map((x) => x.m.height));
          ms.forEach(({ node, m }, idx) => {
            const placed: PositionedFlowNode = {
              id: node.id,
              label: node.label,
              shape: node.shape,
              x: idx === 0 ? padX : padX + colW + busGap,
              y: curY + Math.round((subH - m.height) / 2),
              width: m.width,
              height: m.height,
              titleLines: m.titleLines,
              subLines: m.subLines,
            };
            positionedNodes.push(placed);
            nodeById.set(node.id, placed);
          });
          curY += subH;
        }
      }
    }

    // Route edges for this component.
    interface MobileDraftEdge {
      readonly id: string;
      readonly from: string;
      readonly to: string;
      readonly style: FlowEdgeStyle;
      readonly path: string;
      readonly gapKey: number;
      labelBox: {
        x: number;
        y: number;
        readonly width: number;
        readonly height: number;
        readonly lines: readonly string[];
      } | null;
    }

    const compDrafts: MobileDraftEdge[] = compEdges.map((edge, idx) => {
      const from = nodeById.get(edge.from)!;
      const to = nodeById.get(edge.to)!;
      const fromL = layer.get(edge.from) ?? 0;
      const toL = layer.get(edge.to) ?? 0;

      if (fanOutLayers.has(toL)) {
        // Route down central bus (x = MOBILE_WIDTH / 2) and turn into left/right column node edge.
        const busX = Math.round(MOBILE_WIDTH / 2);
        const x1 = from.x + from.width / 2;
        const y1 = from.y + from.height;
        const isLeftCol = to.x + to.width / 2 < busX;
        const x2 = isLeftCol ? to.x + to.width : to.x;
        const y2 = to.y + to.height / 2;
        const rad = 6;
        const dirX = isLeftCol ? -1 : 1;
        const path =
          Math.abs(x1 - busX) < 2
            ? `M ${busX} ${y1} L ${busX} ${y2 - rad} Q ${busX} ${y2}, ${busX + dirX * rad} ${y2} L ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x1} ${y1 + 8} L ${busX} ${y1 + 8} L ${busX} ${y2 - rad} Q ${busX} ${y2}, ${busX + dirX * rad} ${y2} L ${x2} ${y2}`;

        let labelBox: MobileDraftEdge["labelBox"] = null;
        if (edge.label) {
          const m = measureEdgeLabel(edge.label, to.width - 8);
          labelBox = {
            x: Math.max(8, Math.min(MOBILE_WIDTH - m.width - 8, Math.round(to.x + to.width / 2 - m.width / 2))),
            y: Math.round(to.y - m.height - 4),
            width: m.width,
            height: m.height,
            lines: m.lines,
          };
        }

        return {
          id: `m-${compIdx}-${edge.from}-${edge.to}-${idx}`,
          from: edge.from,
          to: edge.to,
          style: edge.style,
          path,
          gapKey: -1,
          labelBox,
        };
      }

      const outSiblings = compEdges
        .filter((e) => e.from === edge.from && !fanOutLayers.has(layer.get(e.to) ?? 0))
        .toSorted((a, b) => {
          const na = nodeById.get(a.to)!;
          const nb = nodeById.get(b.to)!;
          return na.x + na.width / 2 - (nb.x + nb.width / 2);
        });
      const outIdx = outSiblings.indexOf(edge);
      const x1 =
        outSiblings.length > 1 && from.shape !== "diamond"
          ? Math.round(
              from.x +
                from.width / 2 -
                Math.min(from.width * 0.28, (outSiblings.length - 1) * 32) +
                (Math.min(from.width * 0.56, (outSiblings.length - 1) * 64) * outIdx) / (outSiblings.length - 1),
            )
          : from.x + from.width / 2;
      const y1 = from.y + from.height;
      const x2 = to.x + to.width / 2;
      const y2 = to.y;
      const my = (y1 + y2) / 2;
      const path = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;

      let labelBox: MobileDraftEdge["labelBox"] = null;
      if (edge.label) {
        const siblings = compEdges.filter((e) => (layer.get(e.from) ?? 0) === fromL && (layer.get(e.to) ?? 0) === toL && e.label !== null);
        const maxLabelW = siblings.length >= 2 ? 124 : 260;
        const m = measureEdgeLabel(edge.label, maxLabelW);
        const sibIdx = siblings.indexOf(edge);
        const tPos = siblings.length >= 3 ? (sibIdx % 2 === 0 ? 0.3 : 0.72) : 0.5;
        const [lx, ly] = cubicBezierPoint([x1, y1], [x1, my], [x2, my], [x2, y2], tPos);
        const clampedY = Math.max(y1 + 4, Math.min(y2 - m.height - 4, Math.round(ly - m.height / 2)));
        labelBox = {
          x: Math.max(8, Math.min(MOBILE_WIDTH - m.width - 8, Math.round(lx - m.width / 2))),
          y: clampedY,
          width: m.width,
          height: m.height,
          lines: m.lines,
        };
      }

      return {
        id: `m-${compIdx}-${edge.from}-${edge.to}-${idx}`,
        from: edge.from,
        to: edge.to,
        style: edge.style,
        path,
        gapKey: fromL,
        labelBox,
      };
    });

    // Resolve horizontal overlaps between edge labels in the same vertical gap.
    const byGap = new Map<number, MobileDraftEdge[]>();
    for (const edge of compDrafts) {
      if (!edge.labelBox || edge.gapKey < 0) continue;
      byGap.set(edge.gapKey, [...(byGap.get(edge.gapKey) ?? []), edge]);
    }
    for (const group of byGap.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => a.labelBox!.y - b.labelBox!.y || a.labelBox!.x - b.labelBox!.x);
      for (let i = 1; i < group.length; i += 1) {
        const curEdge = group[i]!;
        const cur = curEdge.labelBox!;
        const toNode = nodeById.get(curEdge.to)!;
        const fromNode = nodeById.get(curEdge.from)!;
        const maxBottom = toNode.y - 4;
        const minTop = fromNode.y + fromNode.height + 4;
        for (let k = 0; k < i; k += 1) {
          const prev = group[k]!.labelBox!;
          const overlapX = prev.x < cur.x + cur.width + 4 && prev.x + prev.width + 4 > cur.x;
          const overlapY = prev.y < cur.y + cur.height + 4 && prev.y + prev.height + 4 > cur.y;
          if (!overlapX || !overlapY) continue;
          const shiftRight = prev.x + prev.width + 6;
          const shiftDown = prev.y + prev.height + 4;
          const shiftUp = prev.y - cur.height - 4;
          if (shiftRight + cur.width <= MOBILE_WIDTH - 8) {
            cur.x = shiftRight;
          } else if (shiftDown + cur.height <= maxBottom) {
            cur.y = shiftDown;
          } else if (shiftUp >= minTop) {
            cur.y = shiftUp;
          }
        }
      }
    }

    positionedEdges.push(...compDrafts);
    if (compIdx < components.length - 1) {
      curY += 26;
    }
  }

  let maxY = curY;
  for (const edge of positionedEdges) {
    if (edge.labelBox) {
      maxY = Math.max(maxY, edge.labelBox.y + edge.labelBox.height);
    }
  }

  return {
    kind: "flowchart",
    width: MOBILE_WIDTH,
    height: maxY + padY,
    nodes: positionedNodes,
    edges: positionedEdges,
    summary,
  };
}

function layoutSequenceMobile(seq: ParsedSequence): SequenceLayout {
  const count = seq.participants.length;
  const padX = 8;
  const padY = 16;
  const colGap = 8;
  const headerW = Math.floor((MOBILE_WIDTH - padX * 2 - (count - 1) * colGap) / count);
  const measuredHeaders = seq.participants.map((p) => {
    const lines = wrapText(p.label, Math.max(54, headerW - 10), 10.5, true, false);
    const h = Math.max(38, lines.length * 14 + 14);
    return { p, lines, w: headerW, h };
  });
  const headerH = Math.max(...measuredHeaders.map((h) => h.h));

  const cxById = new Map<string, number>();
  measuredHeaders.forEach(({ p }, idx) => {
    cxById.set(p.id, Math.round(padX + idx * (headerW + colGap) + headerW / 2));
  });

  const SEQ_FONT = 10;
  const SEQ_LH = 14;
  let curY = padY + headerH + 26;
  const positionedMessages: PositionedMessage[] = [];

  seq.messages.forEach((msg, idx) => {
    const fromX = cxById.get(msg.from)!;
    const toX = cxById.get(msg.to)!;
    const lines = wrapText(msg.text, MOBILE_WIDTH - 34, SEQ_FONT, false, true);
    const textW = Math.max(...lines.map((l) => estimateTextWidth(l, SEQ_FONT, false, true)));
    const textH = lines.length * SEQ_LH;
    const boxW = Math.min(MOBILE_WIDTH - 16, textW + 14);
    const boxH = textH + 8;

    if (msg.from === msg.to) {
      const boxX = Math.max(8, Math.min(MOBILE_WIDTH - boxW - 8, Math.round(MOBILE_WIDTH / 2 - boxW / 2)));
      const boxY = curY;
      const topY = boxY + boxH + 6;
      const loopW = 24;
      const loopH = 18;
      const bottomY = topY + loopH;
      const dir = fromX + loopW <= MOBILE_WIDTH - 12 ? 1 : -1;
      const path = `M ${fromX} ${topY} L ${fromX + dir * loopW} ${topY} L ${fromX + dir * loopW} ${bottomY} L ${fromX} ${bottomY}`;

      positionedMessages.push({
        id: `m-${msg.from}-${msg.to}-${idx}`,
        from: msg.from,
        to: msg.to,
        dashed: msg.dashed,
        self: true,
        path,
        labelX: Math.round(boxX + boxW / 2),
        labelY: boxY + 4,
        labelAnchor: "middle",
        labelBox: { x: boxX, y: boxY, width: boxW, height: boxH },
        lines,
      });

      curY = bottomY + 22;
      return;
    }

    const boxX = Math.max(8, Math.min(MOBILE_WIDTH - boxW - 8, Math.round((fromX + toX) / 2 - boxW / 2)));
    const boxY = curY;
    const arrowY = boxY + boxH + 8;

    positionedMessages.push({
      id: `m-${msg.from}-${msg.to}-${idx}`,
      from: msg.from,
      to: msg.to,
      dashed: msg.dashed,
      self: false,
      path: `M ${fromX} ${arrowY} L ${toX} ${arrowY}`,
      labelX: Math.round(boxX + boxW / 2),
      labelY: boxY + 4,
      labelAnchor: "middle",
      labelBox: { x: boxX, y: boxY, width: boxW, height: boxH },
      lines,
    });

    curY = arrowY + 22;
  });

  const lifelineBottom = curY - 4;
  const totalHeight = lifelineBottom + 16;

  const positionedParticipants: PositionedParticipant[] = measuredHeaders.map(({ p, lines, w, h }) => {
    const cx = cxById.get(p.id)!;
    return {
      id: p.id,
      label: p.label,
      lines,
      cx,
      x: Math.round(cx - w / 2),
      y: padY + Math.round((headerH - h) / 2),
      width: w,
      height: h,
      lifelineBottom,
    };
  });

  const summary = `Sequence diagram between ${seq.participants.map((p) => p.label).join(", ")} (${seq.messages.length} steps).`;

  return {
    kind: "sequence",
    width: MOBILE_WIDTH,
    height: totalHeight,
    participants: positionedParticipants,
    messages: positionedMessages,
    summary,
  };
}

export function layoutMermaidMobile(source: string): MermaidLayout | null {
  const parsed = parseMermaid(source);
  if (!parsed) return null;
  if (parsed.kind === "flowchart") return layoutFlowchartMobile(parsed);
  return layoutSequenceMobile(parsed);
}
