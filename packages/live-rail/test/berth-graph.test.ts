import { describe, expect, test } from "bun:test";
import { createBerthGraph, layoutArea, learnStep, type Schematic } from "../src/berth-graph.ts";

type Step = readonly [from: string, to: string];

function chain(...berths: string[]): Step[] {
  return berths.slice(1).map((to, i) => [berths[i]!, to] as const);
}

function learn(steps: readonly Step[], area = "D3") {
  const graph = createBerthGraph();
  for (const [from, to] of steps) learnStep(graph, `${area}:${from}`, `${area}:${to}`);
  return graph;
}

function draw(steps: readonly Step[], anchors: Readonly<Record<string, string>> = {}): Schematic {
  return layoutArea(learn(steps), "D3", (berth) => (anchors[berth] ? { tiploc: anchors[berth], platform: null } : null));
}

const at = (s: Schematic, berth: string) => {
  const node = s.nodes.find((n) => n.berth === berth);
  if (!node) throw new Error(`no berth ${berth}`);
  return node;
};

/** Every grid point a line passes through between two berths, end berths excluded. */
function crossed(points: Schematic["edges"][number]["points"]): string[] {
  const hit: string[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    const steps = Math.abs(bx - ax);
    for (let k = 1; k <= steps; k++) hit.push(`${ax + ((bx - ax) * k) / steps},${ay + ((by - ay) * k) / steps}`);
  }
  return hit.slice(0, -1);
}

const MAIN = chain("0001", "0003", "0005", "0007", "0009", "0011");
const LOOP: Step[] = [["0003", "0105"], ["0105", "0009"]];
const DOWN = [...MAIN, ...MAIN, ...LOOP];
const UP = chain("0012", "0010", "0008", "0006", "0004", "0002");

describe("berth graph learned from TD steps", () => {
  // admits: algorithmic: the schematic must be a function of what was seen, not of arrival order.
  test("the same steps in any order draw the same connected, directed, non-overlapping schematic", () => {
    const steps = [...DOWN, ...UP];
    const first = draw(steps);
    expect(draw(steps.toReversed())).toEqual(first);
    expect(draw([...steps.slice(7), ...steps.slice(0, 7)])).toEqual(first);

    expect(first.nodes.length).toBe(13);
    expect(new Set(first.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(first.nodes.length);
    expect(first.edges.map((e) => `${e.from}>${e.to}`).toSorted()).toEqual(
      [...new Set(steps.map(([a, b]) => `${a}>${b}`))].toSorted(),
    );

    const reached = new Set(["0001"]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const edge of first.edges) {
        if (reached.has(edge.from) && !reached.has(edge.to)) grew = Boolean(reached.add(edge.to));
      }
    }
    expect([...reached].toSorted()).toEqual(["0001", "0003", "0005", "0007", "0009", "0011", "0105"]);
  });

  // admits: algorithmic: a loop drawn through the main line's berths would be unreadable.
  test("the busier line runs straight and no line is drawn through another berth", () => {
    // The last step skips two berths, as a missed message or an express line does.
    const drawing = draw([...DOWN, ["0003", "0009"]]);
    const lanes = ["0001", "0003", "0005", "0007", "0009", "0011"].map((b) => at(drawing, b).y);
    expect(new Set(lanes).size).toBe(1);
    expect(at(drawing, "0105").y).not.toBe(lanes[0]);
    const occupied = new Set(drawing.nodes.map((n) => `${n.x},${n.y}`));
    for (const edge of drawing.edges) {
      expect(crossed(edge.points).filter((point) => occupied.has(point))).toEqual([]);
    }
  });

  // admits: algorithmic: up and down lines are separate graphs that must share one left-to-right axis.
  test("opposing lines share an axis once two stations anchor them", () => {
    const drawing = draw([...MAIN, ...UP], { "0003": "PADTON", "0009": "SLOUGH", "0004": "PADTON", "0010": "SLOUGH" });
    expect(at(drawing, "0003").x).toBeLessThan(at(drawing, "0009").x);
    expect(at(drawing, "0004").x).toBeLessThan(at(drawing, "0010").x);
    expect(at(drawing, "0002").x).toBeLessThan(at(drawing, "0012").x);
  });

  // admits: algorithmic: reversible lines and circular moves put cycles in the graph.
  test("reversible lines are one two-way edge, and a circular move still lays out", () => {
    const drawing = draw([...chain("0001", "0003", "0005", "0001"), ["0003", "0001"]]);
    expect(drawing.edges.filter((e) => e.bidirectional).map((e) => [e.from, e.to].toSorted())).toEqual([["0001", "0003"]]);
    expect(drawing.edges.length).toBe(3);
    expect(new Set(drawing.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(3);
  });

  // admits: algorithmic: steps between areas are jump links, not track inside either area.
  test("a step into the next area becomes a link with a place of its own", () => {
    const graph = learn(MAIN);
    learnStep(graph, "D3:0011", "D4:0201");
    learnStep(graph, "D4:0201", "D4:0203");
    const drawing = layoutArea(graph, "D3", () => null);
    expect(drawing.links).toEqual([{ berth: "0011", area: "D4", toBerth: "0201", direction: "out", x: 6, y: 0 }]);
    expect([drawing.width, drawing.nodes.some((n) => n.berth === "0201")]).toEqual([7, false]);
    expect(layoutArea(graph, "D4", () => null).links).toEqual([
      { berth: "0201", area: "D3", toBerth: "0011", direction: "in", x: 0, y: 0 },
    ]);
  });

  // admits: algorithmic: a line on its own has no station to line up on, so only its neighbours say which way it runs.
  test("on a main line, London is on the left whichever way the trains run", () => {
    // Reading is D1, with Slough (D6) nearer London and Didcot (D5) further out. ZZ is on no main line.
    const graph = learn([...MAIN, ...UP], "D1");
    for (const [from, to] of [["D6:0099", "D1:0001"], ["D1:0011", "D5:0001"], ["D5:0002", "D1:0012"], ["D1:0002", "D6:0098"], ["D1:0002", "ZZ:0001"]] as const) {
      learnStep(graph, from, to);
    }
    const drawing = layoutArea(graph, "D1", () => null);
    const exits = (area: string) => drawing.links.filter((link) => link.area === area).map(({ x }) => x);
    expect(at(drawing, "0001").x).toBeLessThan(at(drawing, "0011").x);
    expect(at(drawing, "0002").x).toBeLessThan(at(drawing, "0012").x);
    expect(Math.max(...exits("D6"))).toBeLessThan(Math.min(...exits("D5")));
    expect(at(drawing, "0001").y).toBeLessThan(at(drawing, "0002").y);
  });

  // admits: algorithmic: lines to and from London are joined at most real places, where one direction for all of them would put it on both sides.
  test("London stays on the left where the lines to and from it are joined, and at a terminus", () => {
    const joined = learn([...MAIN, ...UP, ["0003", "0004"]], "D1");
    for (const [from, to] of [["D6:0099", "D1:0001"], ["D1:0011", "D5:0001"], ["D5:0002", "D1:0012"], ["D1:0002", "D6:0098"]] as const) learnStep(joined, from, to);
    // Paddington: in past 0102 and out past 0103, with either platform between.
    const terminus = learn([...chain("0102", "0104", "P1", "0101", "0103"), ...chain("0104", "P2", "0101")]);
    for (const [from, to] of [["D6:0098", "D3:0102"], ["D3:0103", "D6:0099"]] as const) learnStep(terminus, from, to);

    for (const [graph, area] of [[joined, "D1"], [terminus, "D3"]] as const) {
      const { nodes, links } = layoutArea(graph, area, () => null);
      for (const link of links) {
        const berth = nodes.find((node) => node.berth === link.berth)!;
        // Slough is on London's side of Reading, and on the far side of Paddington.
        expect(Math.sign(link.x - berth.x)).toBe(area === "D1" && link.area === "D6" ? -1 : 1);
      }
      expect(new Set([...nodes, ...links].map(({ x, y }) => `${x},${y}`)).size).toBe(nodes.length + links.length);
    }
    const down = layoutArea(joined, "D1", () => null);
    expect(at(down, "0001").x).toBeLessThan(at(down, "0011").x);
    expect(at(down, "0002").x).toBeLessThan(at(down, "0012").x);
    const platforms = layoutArea(terminus, "D3", () => null);
    expect(Math.max(at(platforms, "P1").x, at(platforms, "P2").x)).toBeLessThan(Math.min(at(platforms, "0101").x, at(platforms, "0104").x));
  });
});
