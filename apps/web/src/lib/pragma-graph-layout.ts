import type { GraphEdgeView, GraphNodeView } from "./pragma-snapshot.ts";

export type GraphLayoutMode = "desktop" | "mobile";

export interface PositionedGraphNode {
  readonly node: GraphNodeView;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly column: number;
  readonly row: number;
}

export interface RoutedGraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly violated: boolean;
  readonly count: number;
  readonly path: string;
  /** Exterior lane index when routed in the right-hand gutter (`undefined` for cross-tier edges). */
  readonly gutterLane?: number;
  /** Rightmost x coordinate reached by a gutter path (for bounds checks). */
  readonly maxX: number;
}

export interface PragmaGraphLayout {
  readonly mode: GraphLayoutMode;
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly PositionedGraphNode[];
  readonly edges: readonly RoutedGraphEdge[];
}

/**
 * Planar ordering for backend Workers that minimizes inter-service crossings:
 * `darwin-ingest` sits between `tis` and `live-ingest`; `chat` sits between
 * `live-ingest` and `journey`, with a single non-crossing outer lane to `darwin-ingest`.
 */
const BACKEND_PLANAR_ORDER: readonly string[] = [
  "open-gbr-tis",
  "open-gbr-darwin-ingest",
  "open-gbr-live-ingest",
  "open-gbr-chat",
  "open-gbr-journey",
  "open-gbr-accounts",
  "open-gbr-clients",
  "open-gbr-campaign",
];

interface DeduplicatedEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly violated: boolean;
  readonly count: number;
}

function deduplicateEdges(edges: readonly GraphEdgeView[]): DeduplicatedEdge[] {
  const grouped = new Map<string, DeduplicatedEdge>();
  for (const edge of edges) {
    const key = `${edge.from}->${edge.to}:${edge.violated ? "err" : "ok"}`;
    const existing = grouped.get(key);
    if (existing) {
      grouped.set(key, { ...existing, count: existing.count + 1 });
    } else {
      grouped.set(key, {
        id: key,
        from: edge.from,
        to: edge.to,
        violated: edge.violated,
        count: 1,
      });
    }
  }
  return [...grouped.values()];
}

function orderBackendNodes(nodes: readonly GraphNodeView[]): GraphNodeView[] {
  const rank = new Map(BACKEND_PLANAR_ORDER.map((id, index) => [id, index]));
  return nodes
    .filter((node) => node.id !== "open-gbr-web" && node.id !== "open-gbr-gateway")
    .toSorted((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.id.localeCompare(b.id);
    });
}

interface GutterAssignment {
  readonly edge: DeduplicatedEdge;
  readonly from: PositionedGraphNode;
  readonly to: PositionedGraphNode;
  readonly lane: number;
  readonly minRow: number;
  readonly maxRow: number;
}

/**
 * Greedy interval-graph lane assignment for same-column edges.
 * Shorter spans (adjacent rows) pack into lane 0; longer spans move outward so
 * vertical segments never overlap and endpoint-sharing adjacent edges stay distinct.
 */
function assignGutterLanes(
  sameColumnEdges: readonly { readonly edge: DeduplicatedEdge; readonly from: PositionedGraphNode; readonly to: PositionedGraphNode }[],
): GutterAssignment[] {
  const sorted = [...sameColumnEdges].toSorted((a, b) => {
    const spanA = Math.abs(a.to.row - a.from.row);
    const spanB = Math.abs(b.to.row - b.from.row);
    if (spanA !== spanB) return spanA - spanB;
    const minA = Math.min(a.from.row, a.to.row);
    const minB = Math.min(b.from.row, b.to.row);
    if (minA !== minB) return minA - minB;
    return a.edge.id.localeCompare(b.edge.id);
  });

  const lanes: Array<Array<{ readonly minRow: number; readonly maxRow: number }>> = [];
  const assigned: GutterAssignment[] = [];

  for (const item of sorted) {
    const minRow = Math.min(item.from.row, item.to.row);
    const maxRow = Math.max(item.from.row, item.to.row);
    let laneIndex = -1;
    for (let i = 0; i < lanes.length; i++) {
      const occupied = lanes[i]!;
      // Open-interval overlap: sharing an endpoint row uses distinct upper/lower ports.
      const conflicts = occupied.some((interval) => minRow < interval.maxRow && maxRow > interval.minRow);
      if (!conflicts) {
        laneIndex = i;
        break;
      }
    }
    if (laneIndex === -1) {
      laneIndex = lanes.length;
      lanes.push([]);
    }
    lanes[laneIndex]!.push({ minRow, maxRow });
    assigned.push({ ...item, lane: laneIndex, minRow, maxRow });
  }

  return assigned;
}

function rightPortY(
  node: PositionedGraphNode,
  other: PositionedGraphNode,
  lane: number,
  nodeRightEdgeCount: number,
): number {
  if (lane >= 1 || nodeRightEdgeCount <= 1) {
    return node.y + node.height * 0.5;
  }
  return other.y < node.y ? node.y + node.height * 0.28 : node.y + node.height * 0.72;
}

function buildRightGutterPath(
  from: PositionedGraphNode,
  to: PositionedGraphNode,
  y1: number,
  y2: number,
  laneX: number,
): string {
  const startX = from.x + from.width;
  const endX = to.x + to.width + 2;
  const dir = y2 >= y1 ? 1 : -1;
  const r = Math.min(8, Math.abs(y2 - y1) / 2, Math.max(2, (laneX - startX) / 2));
  return `M ${startX} ${y1} H ${laneX - r} Q ${laneX} ${y1} ${laneX} ${y1 + dir * r} V ${y2 - dir * r} Q ${laneX} ${y2} ${laneX - r} ${y2} H ${endX}`;
}

export function layoutPragmaGraph(
  rawNodes: readonly GraphNodeView[],
  rawEdges: readonly GraphEdgeView[],
  mode: GraphLayoutMode,
): PragmaGraphLayout {
  const byId = new Map(rawNodes.map((n) => [n.id, n]));
  const webNode = byId.get("open-gbr-web");
  const gatewayNode = byId.get("open-gbr-gateway");
  const backendNodes = orderBackendNodes(rawNodes);
  const edges = deduplicateEdges(rawEdges);

  const positioned: PositionedGraphNode[] = [];

  if (mode === "desktop") {
    const col0X = 10;
    const col0W = 168;
    const col1X = 208;
    const col1W = 180;
    const col2X = 432;
    const col2W = 228;
    const boxH = 68;
    const topY = 20;
    const pitch = 78;

    const backendCount = Math.max(1, backendNodes.length);
    const midY = topY + Math.min(2.5, (backendCount - 1) / 2) * pitch;

    if (webNode) {
      positioned.push({ node: webNode, x: col0X, y: midY, width: col0W, height: boxH, column: 0, row: 0 });
    }
    if (gatewayNode) {
      positioned.push({ node: gatewayNode, x: col1X, y: midY, width: col1W, height: boxH, column: 1, row: 0 });
    }
    backendNodes.forEach((node, row) => {
      positioned.push({
        node,
        x: col2X,
        y: topY + row * pitch,
        width: col2W,
        height: boxH,
        column: 2,
        row,
      });
    });

    const posMap = new Map(positioned.map((p) => [p.node.id, p]));
    const sameColumn: Array<{ readonly edge: DeduplicatedEdge; readonly from: PositionedGraphNode; readonly to: PositionedGraphNode }> = [];
    const routed: RoutedGraphEdge[] = [];

    for (const edge of edges) {
      const from = posMap.get(edge.from);
      const to = posMap.get(edge.to);
      if (!from || !to) continue;

      if (from.column === to.column) {
        sameColumn.push({ edge, from, to });
        continue;
      }

      // Bypass edge crossing over an intermediate column (e.g. web -> tis over gateway):
      // exit top of source and sweep cleanly above the middle column into upper-left of target.
      if (to.column - from.column > 1) {
        const startX = from.x + from.width * 0.5;
        const startY = from.y;
        const endX = to.x - 2;
        const endY = to.y + to.height * 0.34;
        const ctrlY = Math.min(startY, endY) - 6;
        const path = `M ${startX} ${startY} C ${startX} ${ctrlY}, ${from.x + from.width + 64} ${endY}, ${endX} ${endY}`;
        routed.push({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          violated: edge.violated,
          count: edge.count,
          path,
          maxX: endX,
        });
        continue;
      }

      const x1 = from.x + from.width;
      const y1 = from.y + from.height * 0.5;
      const x2 = to.x - 2;
      const y2 = to.y + to.height * 0.5;
      const mx = (x1 + x2) / 2;
      const path =
        Math.abs(y1 - y2) < 1
          ? `M ${x1} ${y1} H ${x2}`
          : `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      routed.push({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        violated: edge.violated,
        count: edge.count,
        path,
        maxX: Math.max(x1, x2),
      });
    }

    const gutterAssigned = assignGutterLanes(sameColumn);
    const rightCounts = new Map<string, number>();
    for (const item of gutterAssigned) {
      rightCounts.set(item.from.node.id, (rightCounts.get(item.from.node.id) ?? 0) + 1);
      rightCounts.set(item.to.node.id, (rightCounts.get(item.to.node.id) ?? 0) + 1);
    }

    let maxX = col2X + col2W;
    for (const item of gutterAssigned) {
      const boxRight = Math.max(item.from.x + item.from.width, item.to.x + item.to.width);
      const laneX = boxRight + 20 + item.lane * 20;
      const y1 = rightPortY(item.from, item.to, item.lane, rightCounts.get(item.from.node.id) ?? 1);
      const y2 = rightPortY(item.to, item.from, item.lane, rightCounts.get(item.to.node.id) ?? 1);
      const path = buildRightGutterPath(item.from, item.to, y1, y2, laneX);
      maxX = Math.max(maxX, laneX);
      routed.push({
        id: item.edge.id,
        from: item.edge.from,
        to: item.edge.to,
        violated: item.edge.violated,
        count: item.edge.count,
        path,
        gutterLane: item.lane,
        maxX: laneX,
      });
    }

    const maxBottom = positioned.reduce((acc, p) => Math.max(acc, p.y + p.height), 0);
    return {
      mode,
      width: Math.max(col2X + col2W + 16, maxX + 14),
      height: maxBottom + 16,
      nodes: positioned,
      edges: routed,
    };
  }

  // Mobile: 1:1 vertical topology fitting inside 301px card inner width (zero horizontal scroll).
  const boxX = 32;
  const boxW = 220;
  const boxH = 64;
  let cursorY = 8;
  let rowIndex = 0;

  if (webNode) {
    positioned.push({ node: webNode, x: boxX, y: cursorY, width: boxW, height: boxH, column: 0, row: rowIndex++ });
    cursorY += boxH + 18;
  }
  if (gatewayNode) {
    positioned.push({ node: gatewayNode, x: boxX, y: cursorY, width: boxW, height: boxH, column: 0, row: rowIndex++ });
    cursorY += boxH + 12;
  }
  for (const node of backendNodes) {
    positioned.push({ node, x: boxX, y: cursorY, width: boxW, height: boxH, column: 0, row: rowIndex++ });
    cursorY += boxH + 6;
  }

  const posMap = new Map(positioned.map((p) => [p.node.id, p]));
  const routed: RoutedGraphEdge[] = [];
  const backendGutterEdges: Array<{ readonly edge: DeduplicatedEdge; readonly from: PositionedGraphNode; readonly to: PositionedGraphNode }> = [];

  const leftSpineX = 14;
  const bypassSpineX = 7;

  for (const edge of edges) {
    const from = posMap.get(edge.from);
    const to = posMap.get(edge.to);
    if (!from || !to) continue;

    // Direct vertical step: web -> gateway
    if (edge.from === "open-gbr-web" && edge.to === "open-gbr-gateway") {
      const cx = from.x + from.width * 0.5;
      const y1 = from.y + from.height;
      const y2 = to.y - 2;
      routed.push({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        violated: edge.violated,
        count: edge.count,
        path: `M ${cx} ${y1} V ${y2}`,
        maxX: cx,
      });
      continue;
    }

    // Bypass from web directly to a backend service (e.g. bff-to-tis): outer left gutter.
    if (edge.from === "open-gbr-web") {
      const y1 = from.y + from.height * 0.5;
      const y2 = to.y + to.height * 0.3;
      const r = 6;
      const path = `M ${from.x} ${y1} H ${bypassSpineX + r} Q ${bypassSpineX} ${y1} ${bypassSpineX} ${y1 + r} V ${y2 - r} Q ${bypassSpineX} ${y2} ${bypassSpineX + r} ${y2} H ${to.x - 2}`;
      routed.push({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        violated: edge.violated,
        count: edge.count,
        path,
        maxX: from.x,
      });
      continue;
    }

    // Gateway fan-out to backend services: clean left-hand bus into each box's left edge.
    if (edge.from === "open-gbr-gateway") {
      const y1 = from.y + from.height * 0.5;
      // Leave room at upper-left of `tis` when a bypass violation also enters `tis`.
      const hasBypassToTarget = edges.some((other) => other.from === "open-gbr-web" && other.to === edge.to);
      const y2 = hasBypassToTarget ? to.y + to.height * 0.68 : to.y + to.height * 0.5;
      const r = 6;
      const path = `M ${from.x} ${y1} H ${leftSpineX + r} Q ${leftSpineX} ${y1} ${leftSpineX} ${y1 + r} V ${y2 - r} Q ${leftSpineX} ${y2} ${leftSpineX + r} ${y2} H ${to.x - 2}`;
      routed.push({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        violated: edge.violated,
        count: edge.count,
        path,
        maxX: from.x,
      });
      continue;
    }

    // Inter-backend edges route in the non-overlapping right-hand gutter.
    backendGutterEdges.push({ edge, from, to });
  }

  const gutterAssigned = assignGutterLanes(backendGutterEdges);
  const rightCounts = new Map<string, number>();
  for (const item of gutterAssigned) {
    rightCounts.set(item.from.node.id, (rightCounts.get(item.from.node.id) ?? 0) + 1);
    rightCounts.set(item.to.node.id, (rightCounts.get(item.to.node.id) ?? 0) + 1);
  }

  let maxX = boxX + boxW;
  for (const item of gutterAssigned) {
    const boxRight = item.from.x + item.from.width;
    const laneX = boxRight + 18 + item.lane * 18;
    const y1 = rightPortY(item.from, item.to, item.lane, rightCounts.get(item.from.node.id) ?? 1);
    const y2 = rightPortY(item.to, item.from, item.lane, rightCounts.get(item.to.node.id) ?? 1);
    const path = buildRightGutterPath(item.from, item.to, y1, y2, laneX);
    maxX = Math.max(maxX, laneX);
    routed.push({
      id: item.edge.id,
      from: item.edge.from,
      to: item.edge.to,
      violated: item.edge.violated,
      count: item.edge.count,
      path,
      gutterLane: item.lane,
      maxX: laneX,
    });
  }

  const maxBottom = positioned.reduce((acc, p) => Math.max(acc, p.y + p.height), 0);
  return {
    mode,
    width: Math.max(301, maxX + 13),
    height: maxBottom + 10,
    nodes: positioned,
    edges: routed,
  };
}
