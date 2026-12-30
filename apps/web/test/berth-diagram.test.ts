import { expect, test } from "bun:test";
import { createBerthGraph, layoutArea, learnStep } from "@open-gbr/live-rail";
import { drawDiagram } from "../src/lib/berth-diagram.ts";

const BERTHS = ["0001", "0003", "0005", "0007"];
const graph = createBerthGraph();
for (const [i, to] of BERTHS.slice(1).entries()) learnStep(graph, `D1:${BERTHS[i]}`, `D1:${to}`);
const PLACES: Readonly<Record<string, string>> = { "0001": "PADTON", "0003": "ROYAOJN", "0007": "RDNGSTN" };
const { berths, routes, stations } = drawDiagram(
  layoutArea(graph, "D1", (berth) => (PLACES[berth] ? { tiploc: PLACES[berth], platform: null } : null)),
);

const startOf = (route: string) => Number(/^M([\d.]+)/.exec(routes.get(route)!)![1]);

// admits: algorithmic: the feed sets routes either way along a line, but the drawing has only the way trains were seen to go.
test("a route can be drawn against the way that trains run", () => {
  expect(startOf("0001>0003")).toBe(berths.get("0001")!.x);
  expect(startOf("0003>0001")).toBe(berths.get("0003")!.x);
});

// admits: algorithmic: no browser check compares two names in a drawing, and at neighbouring berths they ran together.
test("station names share out the room between them", () => {
  const [first, second, third] = stations;
  expect(first!.letters * 7).toBeLessThan(second!.x - first!.x);
  expect(third!.letters).toBeGreaterThan(second!.letters);
});
