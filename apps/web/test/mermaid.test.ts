import { describe, expect, test } from "bun:test";
import { ALL_DOC_PAGES } from "../src/lib/docs/registry.ts";
import { layoutMermaid, layoutMermaidMobile, parseMermaid, type PositionedFlowNode } from "../src/lib/docs/mermaid.ts";

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function assertInsideCanvas(rect: Rect, width: number, height: number, label: string): void {
  expect(rect.x, `${label} left bound`).toBeGreaterThanOrEqual(0);
  expect(rect.y, `${label} top bound`).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width, `${label} right bound`).toBeLessThanOrEqual(width);
  expect(rect.y + rect.height, `${label} bottom bound`).toBeLessThanOrEqual(height);
}

describe("docs Mermaid SVG parser & layout", () => {
  // admits: algorithmic: verifies every mermaid fence in the 49-page docs corpus parses and lays out with zero overlapping nodes, zero overlapping edge labels, and all boxes inside the SVG viewBox.
  test("lays out every Mermaid diagram in the docs corpus cleanly with zero overlaps", () => {
    const mermaidBlocks: { readonly route: string; readonly code: string }[] = [];
    for (const page of ALL_DOC_PAGES) {
      for (const block of page.blocks) {
        if (block.type === "code" && block.lang.toLowerCase() === "mermaid") {
          mermaidBlocks.push({ route: page.route, code: block.code });
        }
      }
    }

    expect(mermaidBlocks.length).toBeGreaterThanOrEqual(9);

    for (const { route, code } of mermaidBlocks) {
      for (const [variant, layout] of [
        ["desktop", layoutMermaid(code)],
        ["mobile", layoutMermaidMobile(code)],
      ] as const) {
        const tag = `${route} (${variant})`;
        expect(layout, `${tag} should parse`).not.toBeNull();
        if (!layout) continue;

        expect(layout.width, `${tag} width`).toBeGreaterThan(200);
        if (variant === "mobile") {
          expect(layout.width, `${tag} fits 375px phone without horizontal clip`).toBeLessThanOrEqual(316);
        }
        expect(layout.height, `${tag} height`).toBeGreaterThan(80);

        if (layout.kind === "flowchart") {
          expect(layout.nodes.length, `${tag} nodes`).toBeGreaterThan(1);
          expect(layout.edges.length, `${tag} edges`).toBeGreaterThan(0);

          // No two nodes overlap, and every node fits inside the SVG canvas.
          for (let i = 0; i < layout.nodes.length; i += 1) {
            const a: PositionedFlowNode = layout.nodes[i]!;
            assertInsideCanvas(a, layout.width, layout.height, `${tag} node ${a.id}`);
            for (let j = i + 1; j < layout.nodes.length; j += 1) {
              const b = layout.nodes[j]!;
              expect(rectsOverlap(a, b), `${tag}: nodes ${a.id} and ${b.id} overlap`).toBe(false);
            }
          }

          // No two edge labels overlap, no edge label overlaps any node, and every edge label fits inside the SVG canvas.
          const labelBoxes = layout.edges
            .map((e) => ({ id: e.id, box: e.labelBox }))
            .filter((x): x is { readonly id: string; readonly box: NonNullable<typeof x.box> } => x.box !== null);
          for (let i = 0; i < labelBoxes.length; i += 1) {
            const a = labelBoxes[i]!;
            assertInsideCanvas(a.box, layout.width, layout.height, `${tag} label ${a.id}`);
            for (const node of layout.nodes) {
              expect(rectsOverlap(a.box, node), `${tag}: edge label ${a.id} overlaps node ${node.id}`).toBe(false);
            }
            for (let j = i + 1; j < labelBoxes.length; j += 1) {
              const b = labelBoxes[j]!;
              expect(rectsOverlap(a.box, b.box), `${tag}: edge labels ${a.id} and ${b.id} overlap`).toBe(false);
            }
          }
        } else {
          expect(layout.participants.length, `${tag} participants`).toBeGreaterThanOrEqual(2);
          expect(layout.messages.length, `${tag} messages`).toBeGreaterThan(0);
          for (const p of layout.participants) {
            assertInsideCanvas(p, layout.width, layout.height, `${tag} participant ${p.id}`);
          }
          for (const m of layout.messages) {
            assertInsideCanvas(m.labelBox, layout.width, layout.height, `${tag} message ${m.id}`);
          }
        }
      }
    }
  });

  // admits: algorithmic: ensures unsupported diagram types return null cleanly so DocMarkdown falls back rather than throwing.
  test("returns null cleanly for unsupported Mermaid diagram types", () => {
    expect(parseMermaid("gantt\n  title Schedule\n  section A\n  Task :a1, 2027-01-01, 5d")).toBeNull();
    expect(layoutMermaid("")).toBeNull();
  });

  // admits: algorithmic: verifies diamond decision shapes, TB direction, dashed edges, and sequence self-messages parse accurately.
  test("parses diamonds, TB direction, dashed edges, and sequence self-messages", () => {
    const flow = parseMermaid(`flowchart TD
      Start["Request"] --> Gate{"Valid?"}
      Gate -.->|"No"| Reject["403"]
      Gate ==>|"Yes"| Ok["200"]`);
    expect(flow?.kind).toBe("flowchart");
    if (flow?.kind === "flowchart") {
      expect(flow.direction).toBe("TD");
      expect(flow.nodes.find((n) => n.id === "Gate")?.shape).toBe("diamond");
      expect(flow.edges.find((e) => e.to === "Reject")?.style).toBe("dashed");
      expect(flow.edges.find((e) => e.to === "Ok")?.style).toBe("thick");
      const layout = layoutMermaid(`flowchart TD
        Start["Request"] --> Gate{"Valid?"}
        Gate -.->|"No"| Reject["403"]
        Gate ==>|"Yes"| Ok["200"]`);
      expect(layout?.kind).toBe("flowchart");
    }

    const seq = parseMermaid(`sequenceDiagram
      participant A as App
      participant B as Server
      A->>B: Request
      B->>B: Validate
      B-->>A: Response`);
    expect(seq?.kind).toBe("sequence");
    if (seq?.kind === "sequence") {
      expect(seq.participants).toHaveLength(2);
      expect(seq.messages[1]?.from).toBe("B");
      expect(seq.messages[1]?.to).toBe("B");
      expect(seq.messages[2]?.dashed).toBe(true);
    }
  });
});
