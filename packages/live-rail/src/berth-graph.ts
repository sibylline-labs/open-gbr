/**
 * The signalling network as learned from train describer steps, and a schematic drawing of it.
 * Every line comes from an observed step and every coordinate is computed here, so no published
 * track diagram is copied.
 */
import * as Schema from "effect/Schema";
import { areasFromLondon } from "./main-lines.ts";

/** A berth in one area, as `AREA:BERTH`. */
export type BerthKey = string;

export const berthKey = (area: string, berth: string): BerthKey => `${area}:${berth}`;

export function splitBerthKey(key: BerthKey): { readonly area: string; readonly berth: string } {
  const colon = key.indexOf(":");
  return { area: key.slice(0, colon), berth: key.slice(colon + 1) };
}

export interface BerthGraph {
  /** Trains seen stepping from the outer berth to the inner one. */
  readonly out: Map<BerthKey, Map<BerthKey, number>>;
  readonly in: Map<BerthKey, Set<BerthKey>>;
  readonly berths: Map<string, Set<string>>;
  /** Goes up when an area gains a line, so a drawing can be cached until then. */
  readonly versions: Map<string, number>;
}

export function createBerthGraph(): BerthGraph {
  return { out: new Map(), in: new Map(), berths: new Map(), versions: new Map() };
}

/** Learns one step. Returns true when the line had not been seen before. */
export function learnStep(graph: BerthGraph, from: BerthKey, to: BerthKey): boolean {
  if (from === to) return false;
  let targets = graph.out.get(from);
  if (!targets) graph.out.set(from, (targets = new Map()));
  const seen = targets.get(to);
  targets.set(to, (seen ?? 0) + 1);
  if (seen !== undefined) return false;

  const sources = graph.in.get(to);
  if (sources) sources.add(from);
  else graph.in.set(to, new Set([from]));
  const areas = new Set<string>();
  for (const key of [from, to]) {
    const { area, berth } = splitBerthKey(key);
    const known = graph.berths.get(area);
    if (known) known.add(berth);
    else graph.berths.set(area, new Set([berth]));
    areas.add(area);
  }
  for (const area of areas) graph.versions.set(area, (graph.versions.get(area) ?? 0) + 1);
  return true;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Berths a train may step to next, the most used first. */
export function nextBerths(graph: BerthGraph, from: BerthKey): readonly BerthKey[] {
  return [...(graph.out.get(from) ?? [])]
    .toSorted(([a, x], [b, y]) => y - x || byText(a, b))
    .map(([key]) => key);
}

const Point = Schema.Tuple([Schema.Int, Schema.Int]);

export const Schematic = Schema.Struct({
  area: Schema.String,
  version: Schema.Int,
  /** Grid size. `x` runs along the line, `y` is the lane. */
  width: Schema.Int,
  height: Schema.Int,
  nodes: Schema.Array(
    Schema.Struct({
      berth: Schema.String,
      x: Schema.Int,
      y: Schema.Int,
      tiploc: Schema.NullOr(Schema.String),
      platform: Schema.NullOr(Schema.String),
    }),
  ),
  edges: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      bidirectional: Schema.Boolean,
      points: Schema.Array(Point),
    }),
  ),
  /** Steps to and from berths in other areas. The way from one berth to one area has a place of its own on the grid. */
  links: Schema.Array(
    Schema.Struct({
      berth: Schema.String,
      area: Schema.String,
      toBerth: Schema.String,
      direction: Schema.Literals(["in", "out"]),
      x: Schema.Int,
      y: Schema.Int,
    }),
  ),
});
export type Schematic = typeof Schematic.Type;

interface Line {
  readonly from: string;
  readonly to: string;
  readonly trains: number;
  readonly bidirectional: boolean;
}

/** Two stops, the first to be drawn on the left. */
type Way = Pick<Line, "from" | "to">;

interface Placed {
  readonly column: Map<string, number>;
  readonly lane: Map<string, number>;
  readonly bends: Map<Line, readonly string[]>;
}

/** One line per pair of berths, pointing the way most trains went. */
function linesWithin(graph: BerthGraph, area: string): Line[] {
  const lines: Line[] = [];
  for (const from of [...(graph.berths.get(area) ?? [])].toSorted(byText)) {
    for (const [target, trains] of graph.out.get(berthKey(area, from)) ?? []) {
      const { area: targetArea, berth: to } = splitBerthKey(target);
      if (targetArea !== area) continue;
      const back = graph.out.get(target)?.get(berthKey(area, from)) ?? 0;
      if (back > trains || (back === trains && to < from)) continue;
      lines.push({ from, to, trains, bidirectional: back > 0 });
    }
  }
  return lines.toSorted((a, b) => byText(a.from, b.from) || byText(a.to, b.to));
}

function groupBy<A, K>(items: Iterable<A>, keyOf: (item: A) => K): Map<K, A[]> {
  const groups = new Map<K, A[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function components(berths: readonly string[], lines: readonly Line[]): string[][] {
  const root = new Map(berths.map((berth) => [berth, berth]));
  const find = (berth: string): string => {
    let at = berth;
    while (root.get(at) !== at) at = root.get(at)!;
    root.set(berth, at);
    return at;
  };
  for (const { from, to } of lines) {
    const [a, b] = [find(from), find(to)].toSorted(byText);
    root.set(b!, a!);
  }
  const groups = groupBy(berths, find);
  return [...groups.values()].toSorted((a, b) => b.length - a.length || byText(a[0]!, b[0]!));
}

/** Layers the berths left to right along the ways given. One that would close a circle is laid out as if reversed. */
function columnsOf(berths: readonly string[], ways: readonly Way[]): Map<string, number> {
  const ahead = groupBy(ways, (way) => way.from);
  const entered = new Set(ways.map((way) => way.to));
  const done: string[] = [];
  const state = new Map<string, "open" | "done">();
  const forward: (readonly [string, string])[] = [];
  const visit = (start: string): void => {
    const stack = [{ berth: start, next: 0 }];
    state.set(start, "open");
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const line = ahead.get(top.berth)?.[top.next++];
      if (!line) {
        state.set(top.berth, "done");
        done.push(top.berth);
        stack.pop();
      } else if (state.get(line.to) === "open") {
        forward.push([line.to, line.from]);
      } else {
        forward.push([line.from, line.to]);
        if (!state.has(line.to)) {
          state.set(line.to, "open");
          stack.push({ berth: line.to, next: 0 });
        }
      }
    }
  };
  for (const berth of berths) if (!entered.has(berth)) visit(berth);
  for (const berth of berths) if (!state.has(berth)) visit(berth);

  const column = new Map(berths.map((berth) => [berth, 0]));
  const outward = groupBy(forward, ([from]) => from);
  const inward = new Set(forward.map(([, to]) => to));
  for (const berth of done.toReversed()) {
    for (const [, to] of outward.get(berth) ?? []) {
      column.set(to, Math.max(column.get(to)!, column.get(berth)! + 1));
    }
  }
  for (const berth of berths) {
    const targets = outward.get(berth);
    if (inward.has(berth) || !targets) continue;
    column.set(berth, Math.min(...targets.map(([, to]) => column.get(to)!)) - 1);
  }
  return column;
}

/**
 * Gives every berth a lane. The busiest line keeps the lane it arrives on and the rest take the
 * nearest free one. A line spanning several columns reserves a lane in each, so it never runs
 * through a berth.
 */
function place(berths: readonly string[], lines: readonly Line[], outward: ReadonlyMap<string, number>): Placed {
  const isInward = ({ from, to }: Line): boolean => (outward.get(from) ?? 0) > (outward.get(to) ?? 0);
  const column = columnsOf(berths, lines.map((line) => (isInward(line) ? { from: line.to, to: line.from } : line)));
  const arrivals = new Map<string, { readonly from: string; readonly trains: number }[]>();
  const arrive = (to: string, from: string, trains: number): void => {
    const known = arrivals.get(to);
    if (known) known.push({ from, trains });
    else arrivals.set(to, [{ from, trains }]);
  };
  const stops = [...berths];
  const bends = new Map<Line, readonly string[]>();
  for (const line of lines) {
    const reversed = column.get(line.from)! > column.get(line.to)!;
    const [start, end] = reversed ? [line.to, line.from] : [line.from, line.to];
    const via: string[] = [];
    let previous = start;
    for (let x = column.get(start)! + 1; x < column.get(end)!; x++) {
      const bend = `${start}>${end}@${x}`;
      column.set(bend, x);
      stops.push(bend);
      arrive(bend, previous, line.trains);
      via.push(bend);
      previous = bend;
    }
    arrive(end, previous, line.trains);
    bends.set(line, reversed ? via.toReversed() : via);
  }

  const lane = new Map<string, number>();
  const layers = groupBy(stops, (stop) => column.get(stop)!);
  for (const x of [...layers.keys()].toSorted((a, b) => a - b)) {
    const taken = new Set<number>();
    const wants = layers.get(x)!.map((stop) => {
      const best = (arrivals.get(stop) ?? [])
        .filter(({ from }) => lane.has(from))
        .toSorted((a, b) => b.trains - a.trains || byText(a.from, b.from))[0];
      return { stop, lane: best ? lane.get(best.from)! : 0, trains: best?.trains ?? 0 };
    });
    for (const want of wants.toSorted((a, b) => b.trains - a.trains || byText(a.stop, b.stop))) {
      let offset = 0;
      while (taken.has(want.lane + offset)) offset = offset > 0 ? -offset : 1 - offset;
      taken.add(want.lane + offset);
      lane.set(want.stop, want.lane + offset);
    }
  }
  return { column, lane, bends };
}

/** +1 when two sets of columns run the same way, -1 when they run opposite ways. */
function heading(pairs: readonly (readonly [own: number, placed: number])[]): 1 | -1 {
  let agreement = 0;
  for (const [a, p] of pairs) for (const [b, q] of pairs) agreement += Math.sign((a - b) * (p - q));
  return agreement < 0 ? -1 : 1;
}

type Link = Omit<Schematic["links"][number], "x" | "y"> & { readonly trains: number };

/** The way out of a berth into another area, or the way in. It is placed as a berth is, so nothing else can be drawn there. */
const exitOf = ({ berth, area }: Pick<Link, "berth" | "area">): string => `${berth}|${area}`;

/** Which side of the drawing an exit is on: -1 towards London, 1 away from it, 0 when no main line says. */
function sideOf(area: string, neighbour: string): number {
  const [here, there] = [areasFromLondon(area), areasFromLondon(neighbour)];
  return here === null || there === null ? 0 : Math.sign(there - here);
}

/** How many steps each stop is from the nearest of `starts`, going along the lines either way. */
function stepsFrom(starts: readonly string[], lines: readonly Line[]): ReadonlyMap<string, number> {
  const beside = groupBy(lines.flatMap(({ from, to }) => [[from, to], [to, from]] as const), ([stop]) => stop);
  const steps = new Map(starts.map((stop) => [stop, 0]));
  for (const stop of steps.keys()) {
    for (const [, next] of beside.get(stop) ?? []) if (!steps.has(next)) steps.set(next, steps.get(stop)! + 1);
  }
  return steps;
}

/**
 * How far out from London each stop is, for comparing one with the next. It goes by the way round the track and not by the
 * way trains run, because the lines to and from London are often joined, and at a terminus they are one. Empty when the
 * stops have no exit that a main line knows.
 */
function outwardOf(area: string, exits: readonly { readonly exit: string; readonly neighbour: string }[], lines: readonly Line[]): ReadonlyMap<string, number> {
  const on = (side: number): string[] => exits.flatMap(({ exit, neighbour }) => (sideOf(area, neighbour) === side ? [exit] : []));
  const [fromLondon, fromFar] = [stepsFrom(on(-1), lines), stepsFrom(on(1), lines)];
  return new Map([...new Set([...fromLondon.keys(), ...fromFar.keys()])].map((stop) => [stop, (fromLondon.get(stop) ?? 0) - (fromFar.get(stop) ?? 0)]));
}

/**
 * Draws one area. The drawing depends only on the steps learned, never on their order. Separate
 * lines that call at the same stations are turned to run the same way and lined up on them. On a
 * main line, London is on the left, and lines that mostly run away from it come first.
 */
export function layoutArea(
  graph: BerthGraph,
  area: string,
  placeOf: (berth: string) => { readonly tiploc: string; readonly platform: string | null } | null,
): Schematic {
  const lines = linesWithin(graph, area);
  const links = linksOf(graph, area);
  const exits = [...groupBy(links, exitOf)].map(([exit, ways]) => {
    const isWayOut = ways.some(({ direction }) => direction === "out");
    const [from, to] = isWayOut ? [ways[0]!.berth, exit] : [exit, ways[0]!.berth];
    return { exit, neighbour: ways[0]!.area, line: { from, to, trains: ways.reduce((sum, { trains }) => sum + trains, 0), bidirectional: false } };
  });
  const isExit = new Set(exits.map(({ exit }) => exit));
  const drawn = [...lines, ...exits.map(({ line }) => line)];
  const stops = [...new Set(drawn.flatMap(({ from, to }) => [from, to]))].toSorted(byText);
  const tiplocOf = (stop: string): string | null => (isExit.has(stop) ? null : (placeOf(stop)?.tiploc ?? null));

  const position = new Map<string, readonly [x: number, y: number]>();
  const stationColumns = new Map<string, number>();
  const bendsOf = new Map<Line, readonly string[]>();
  let floor = 0;

  const groups = components(stops, drawn).map((group) => {
    const members = new Set(group);
    let away = 0;
    for (const link of links) {
      if (members.has(link.berth)) away += sideOf(area, link.area) * (link.direction === "out" ? link.trains : -link.trains);
    }
    return { group, members, away: Math.sign(away) };
  });
  for (const { group, members } of groups.toSorted((a, b) => b.away - a.away)) {
    const own = drawn.filter((line) => members.has(line.from));
    const outward = outwardOf(area, exits.filter(({ exit }) => members.has(exit)), own);
    const placed = place(group, own, outward);
    for (const [line, via] of placed.bends) bendsOf.set(line, via.map((bend) => `${floor}/${bend}`));

    const shared = group.flatMap((stop) => {
      const known = stationColumns.get(tiplocOf(stop) ?? "");
      return known === undefined ? [] : [[placed.column.get(stop)!, known] as const];
    });
    const turn = outward.size > 0 ? 1 : heading(shared);
    const shifts = shared.map(([column, known]) => known - turn * column).toSorted((a, b) => a - b);
    // With no station to line up on, it starts at the left like the rest.
    const shift = shifts[shifts.length >> 1] ?? -Math.min(...[...placed.column.values()].map((column) => turn * column));
    const top = Math.min(...placed.lane.values());
    const start = floor;
    for (const [stop, lane] of placed.lane) {
      const x = turn * placed.column.get(stop)! + shift;
      const y = start + lane - top;
      position.set(members.has(stop) ? stop : `${start}/${stop}`, [x, y]);
      floor = Math.max(floor, y + 1);
    }
    for (const stop of group) {
      const tiploc = tiplocOf(stop);
      if (tiploc && !stationColumns.has(tiploc)) stationColumns.set(tiploc, position.get(stop)![0]);
    }
  }

  let origin = Number.POSITIVE_INFINITY;
  for (const [x] of position.values()) origin = Math.min(origin, x);
  const point = (stop: string): readonly [number, number] => {
    const [x, y] = position.get(stop)!;
    return [x - origin, y];
  };
  let width = 0;
  for (const [x] of position.values()) width = Math.max(width, x - origin + 1);
  return {
    area,
    version: graph.versions.get(area) ?? 0,
    width,
    height: floor,
    nodes: stops
      .filter((stop) => !isExit.has(stop))
      .map((berth) => {
        const [x, y] = point(berth);
        const at = placeOf(berth);
        return { berth, x, y, tiploc: at?.tiploc ?? null, platform: at?.platform ?? null };
      }),
    edges: lines.map((line) => ({
      from: line.from,
      to: line.to,
      bidirectional: line.bidirectional,
      points: [line.from, ...(bendsOf.get(line) ?? []), line.to].map(point),
    })),
    links: links.map((link) => {
      const [x, y] = point(exitOf(link));
      return { berth: link.berth, area: link.area, toBerth: link.toBerth, direction: link.direction, x, y };
    }),
  };
}

function linksOf(graph: BerthGraph, area: string): Link[] {
  const links: Link[] = [];
  for (const berth of [...(graph.berths.get(area) ?? [])].toSorted(byText)) {
    const key = berthKey(area, berth);
    const neighbours = [
      ...[...(graph.out.get(key) ?? [])].map(([other, trains]) => ({ other, trains, direction: "out" as const })),
      ...[...(graph.in.get(key) ?? [])].map((other) => ({
        other,
        trains: graph.out.get(other)?.get(key) ?? 0,
        direction: "in" as const,
      })),
    ];
    for (const { other, trains, direction } of neighbours.toSorted((a, b) => byText(a.other, b.other))) {
      const far = splitBerthKey(other);
      if (far.area !== area) links.push({ berth, area: far.area, toBerth: far.berth, direction, trains });
    }
  }
  return links;
}
