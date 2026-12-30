/** Gives the berth diagram its size. The layout says which column and lane everything is in, and this says where that is. */
import type { Schematic } from "@open-gbr/live-rail";

const COLUMN = 112;
const LANE = 80;
/** Room over the first lane for the name of a station, and beside the first column for a long one. */
const HEAD = 20;
const SIDE = 36;
export const BOX = { width: 68, height: 28 } as const;
/** From the middle of a berth to the signal at the end of it, along the track and away from it. */
const SIGNAL = { along: BOX.width / 2 + 9, away: 13 } as const;
/** The width of a letter in a station's name, on average, and the least room between two names. */
const LETTER = 7.4;
const GAP = 10;
/** Where a line starts to slant towards another lane: just past the signal. */
const SLANT = SIGNAL.along + 8;

type Grid = readonly [x: number, y: number];
export interface Spot {
  readonly x: number;
  readonly y: number;
}

const spotAt = ([x, y]: Grid): Spot => ({ x: SIDE + (x + 0.5) * COLUMN, y: HEAD + (y + 0.5) * LANE });
const sizeOf = ({ width, height }: Schematic): { readonly width: number; readonly height: number } => ({
  width: 2 * SIDE + width * COLUMN,
  height: HEAD + height * LANE,
});

/** The line between places a column apart, and `beyond` the last. It keeps to its lane past the signal and only then slants. */
function linePath(points: readonly Grid[], beyond = 0): string {
  const start = spotAt(points[0]!);
  let path = `M${start.x} ${start.y}`;
  for (const [i, point] of points.entries()) {
    if (i === 0) continue;
    const [from, to] = [spotAt(points[i - 1]!), spotAt(point)];
    const way = Math.sign(to.x - from.x);
    if (from.y !== to.y) path += `H${from.x + way * SLANT}L${to.x - (way * BOX.width) / 2} ${to.y}`;
    path += `H${to.x + way * (i === points.length - 1 ? beyond : 0)}`;
  }
  return path;
}

export interface Berth extends Spot {
  readonly berth: string;
  readonly tiploc: string | null;
  readonly platform: string | null;
  /** 1 when trains here run to the right, -1 to the left. */
  readonly way: 1 | -1;
}

export interface Exit extends Spot {
  readonly area: string;
  /** Which side of the diagram it leads off. */
  readonly side: 1 | -1;
}

export interface Diagram {
  readonly width: number;
  readonly height: number;
  readonly berths: ReadonlyMap<string, Berth>;
  /** All of the track as one line, so that where two meet neither shows through the other. */
  readonly track: string;
  /** The way from a berth to the signal at the end of the next, under `from>to`, for either way along the line. */
  readonly routes: ReadonlyMap<string, string>;
  readonly exits: readonly Exit[];
  /** Each station once, over the first of its berths. `letters` is how much of its name there is room for. */
  readonly stations: readonly (Spot & { readonly tiploc: string; readonly hasPlatform: boolean; readonly letters: number })[];
}

export const signalSpot = ({ x, y, way }: Berth): Spot => ({ x: x + way * SIGNAL.along, y: y - way * SIGNAL.away });

export function drawDiagram(schematic: Schematic): Diagram {
  const { nodes, edges, links } = schematic;
  const grid = new Map(nodes.map(({ berth, x, y }) => [berth, [x, y] as const]));
  /** Trains leave a berth one way or the other, or else have only been seen to come in. */
  const ways = new Map<string, number>();
  const lean = (berth: string, along: number, weight: number): void => void ways.set(berth, (ways.get(berth) ?? 0) + Math.sign(along) * weight);
  for (const { from, to } of edges) {
    const along = grid.get(to)![0] - grid.get(from)![0];
    lean(from, along, 100);
    lean(to, along, 1);
  }
  for (const { berth, direction, x } of links) {
    const along = x - grid.get(berth)![0];
    lean(berth, direction === "out" ? along : -along, direction === "out" ? 100 : 1);
  }

  const berths = nodes
    .map(({ berth, x, y, tiploc, platform }): Berth => {
      return { berth, tiploc, platform, ...spotAt([x, y]), way: (ways.get(berth) ?? 1) < 0 ? -1 : 1 };
    })
    .toSorted((a, b) => a.y - b.y || a.x - b.x);
  const stations = new Map<string, Omit<Diagram["stations"][number], "letters">>();
  for (const { tiploc, platform, x, y } of berths) {
    if (tiploc !== null && !stations.has(tiploc)) stations.set(tiploc, { tiploc, x, y, hasPlatform: platform !== null });
  }
  /** Names stand in the middle over their berths, so two in a row share out what is between them. */
  const lettersAt = ({ tiploc, x, y }: Spot & { readonly tiploc: string }): number => {
    const beside = [...stations.values()].filter((other) => other.y === y && other.tiploc !== tiploc).map((other) => Math.abs(other.x - x));
    return Math.floor((Math.min(...beside) - GAP) / LETTER);
  };
  const track = edges.map(({ points }) => linePath(points));
  const exits = new Map<string, Exit>();
  for (const { berth, area, x, y } of links) {
    const at = grid.get(berth)!;
    const name = `${berth} ${area}`;
    if (!exits.has(name)) track.push(linePath([at, [x, y]]));
    exits.set(name, { area, side: x < at[0] ? -1 : 1, ...spotAt([x, y]) });
  }
  return {
    ...sizeOf(schematic),
    berths: new Map(berths.map((berth) => [berth.berth, berth])),
    track: track.join(""),
    routes: new Map([
      // A route may be set against the way that trains usually run. Where both ways have a line of their own, that one stands.
      ...edges.map(({ from, to, points }) => [`${to}>${from}`, linePath(points.toReversed(), SIGNAL.along)] as const),
      ...edges.map(({ from, to, points }) => [`${from}>${to}`, linePath(points, SIGNAL.along)] as const),
    ]),
    exits: [...exits.values()].toSorted((a, b) => a.y - b.y || a.x - b.x),
    stations: [...stations.values()].map((station) => ({ ...station, letters: lettersAt(station) })),
  };
}
