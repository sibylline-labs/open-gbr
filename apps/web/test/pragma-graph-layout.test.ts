import { describe, expect, test } from "bun:test";
import { evaluatePragmaEstate, type GraphNodeView } from "../src/lib/pragma-snapshot.ts";
import { layoutPragmaGraph } from "../src/lib/pragma-graph-layout.ts";

describe("pragma graph planar layout", () => {
  // admits: algorithmic: verifies dynamic SVG viewBox bounds, exterior gutter routing for same-column edges, visual deduplication, and non-clipping dynamic Worker append; no type or lint rule computes geometric routing.
  test("fits all 10 live Workers inside viewBox and routes same-column edges outside boxes without overlapping lanes", () => {
    const clean = evaluatePragmaEstate("clean");

    for (const mode of ["desktop", "mobile"] as const) {
      const layout = layoutPragmaGraph(clean.nodes, clean.edges, mode);
      expect(layout.nodes).toHaveLength(clean.nodes.length);

      for (const item of layout.nodes) {
        expect(item.x).toBeGreaterThanOrEqual(0);
        expect(item.y).toBeGreaterThanOrEqual(0);
        expect(item.x + item.width).toBeLessThanOrEqual(layout.width);
        expect(item.y + item.height).toBeLessThanOrEqual(layout.height);
      }

      // Parallel identical gateway -> tis edges deduplicate visually while preserving raw count.
      const gatewayToTis = layout.edges.filter(
        (e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-tis",
      );
      expect(gatewayToTis).toHaveLength(1);
      expect(gatewayToTis[0]?.count).toBe(4);

      // Every inter-backend edge routes in an exterior right-hand gutter lane past the boxes.
      const nodeById = new Map(layout.nodes.map((n) => [n.node.id, n]));
      const interBackend = layout.edges.filter((e) => e.gutterLane !== undefined);
      expect(interBackend).toHaveLength(5);

      for (const edge of interBackend) {
        const from = nodeById.get(edge.from)!;
        const to = nodeById.get(edge.to)!;
        const boxRight = Math.max(from.x + from.width, to.x + to.width);
        expect(edge.maxX).toBeGreaterThan(boxRight + 10);
        expect(edge.maxX).toBeLessThan(layout.width);
      }

      // Overlapping vertical spans (`chat -> darwin-ingest` across `live-ingest`) get a distinct outer lane.
      const chatToDarwin = interBackend.find(
        (e) => e.from === "open-gbr-chat" && e.to === "open-gbr-darwin-ingest",
      );
      const darwinToLive = interBackend.find(
        (e) => e.from === "open-gbr-darwin-ingest" && e.to === "open-gbr-live-ingest",
      );
      expect(chatToDarwin?.gutterLane).toBe(1);
      expect(darwinToLive?.gutterLane).toBe(0);
      expect(chatToDarwin!.maxX).toBeGreaterThan(darwinToLive!.maxX);
    }

    // Bypass mutation keeps the violated edge distinct and marked violated in both modes.
    const bypass = evaluatePragmaEstate("bff-to-tis");
    for (const mode of ["desktop", "mobile"] as const) {
      const layout = layoutPragmaGraph(bypass.nodes, bypass.edges, mode);
      const violated = layout.edges.filter((e) => e.violated);
      expect(violated).toHaveLength(1);
      expect(violated[0]).toMatchObject({ from: "open-gbr-web", to: "open-gbr-tis", violated: true });
    }

    // Future Workers appended beyond the known 10 still fit inside dynamic viewBox bounds.
    const extra: GraphNodeView = {
      id: "open-gbr-settlement",
      label: "open-gbr-settlement",
      archetype: "DomainWorker",
      x: 0,
      y: 0,
      doorCount: 1,
      clientCount: 1,
      hasError: false,
      slice: "service open-gbr-settlement",
    };
    for (const mode of ["desktop", "mobile"] as const) {
      const layout = layoutPragmaGraph([...clean.nodes, extra], clean.edges, mode);
      const placed = layout.nodes.find((n) => n.node.id === extra.id);
      expect(placed).toBeDefined();
      expect(placed!.y + placed!.height).toBeLessThanOrEqual(layout.height);
    }
  });
});
