/** The railway as lines between neighbouring stations: what the map draws, and the way trains move along it. */
import { positionAt, type LiveTrain } from "@open-gbr/live-rail";
import { decodeLine, type Position } from "./polyline.ts";

const METRES_PER_DEGREE = 111_320;
/** A way round longer than this means the direct line is missing, so the train is drawn straight across. */
const MOST_DETOUR = 1.8;
const DETOUR_ALLOWANCE = 5_000;

export interface RailPath {
  readonly line: readonly Position[];
  /** Metres from the start of the line to each place on it. */
  readonly reach: readonly number[];
}

export interface RailMap {
  readonly land: readonly (readonly Position[])[];
  readonly lines: readonly (readonly Position[])[];
  /** The track from one station to another by CRS code, or `null` when the lines do not join them. */
  readonly pathBetween: (from: string, to: string) => RailPath | null;
}

export interface RailMapFiles {
  readonly land: { readonly land: readonly string[] };
  readonly rail: { readonly lines: readonly (readonly string[])[] };
}

export function metresBetween([lonA, latA]: Position, [lonB, latB]: Position): number {
  const shrink = Math.cos((((latA + latB) / 2) * Math.PI) / 180);
  return Math.hypot((lonB - lonA) * shrink, latB - latA) * METRES_PER_DEGREE;
}

function measure(line: readonly Position[]): RailPath {
  const reach = [0];
  for (let i = 1; i < line.length; i++) reach.push(reach[i - 1]! + metresBetween(line[i - 1]!, line[i]!));
  return { line, reach };
}

const lengthOf = ({ reach }: RailPath): number => reach.at(-1) ?? 0;

/** One way along a line. `line` is written from the station that comes first in the file. */
interface Way {
  readonly to: string;
  readonly path: RailPath;
  readonly isReversed: boolean;
}

export function createRailMap({ land, rail }: RailMapFiles): RailMap {
  const lines: (readonly Position[])[] = [];
  const ways = new Map<string, Way[]>();
  const addWay = (from: string, way: Way): void => {
    const known = ways.get(from);
    if (known) known.push(way);
    else ways.set(from, [way]);
  };
  for (const [from, to, text] of rail.lines) {
    if (from === undefined || to === undefined || text === undefined) continue;
    const path = measure(decodeLine(text));
    lines.push(path.line);
    addWay(from, { to, path, isReversed: false });
    addWay(to, { to: from, path, isReversed: true });
  }

  const search = (from: string, to: string): RailPath | null => {
    const start = ways.get(from)?.[0];
    const end = ways.get(to)?.[0];
    if (!start || !end || from === to) return null;
    const startOf = ({ path, isReversed }: Way): Position => (isReversed ? path.line.at(-1)! : path.line[0]!);
    const limit = metresBetween(startOf(start), startOf(end)) * MOST_DETOUR + DETOUR_ALLOWANCE;
    const best = new Map<string, { readonly length: number; readonly before: string; readonly way: Way | null }>([
      [from, { length: 0, before: from, way: null }],
    ]);
    const open = new Set([from]);
    while (open.size > 0) {
      let here = "";
      for (const crs of open) if (here === "" || best.get(crs)!.length < best.get(here)!.length) here = crs;
      if (here === to) break;
      open.delete(here);
      for (const way of ways.get(here) ?? []) {
        const length = best.get(here)!.length + lengthOf(way.path);
        if (length > limit || length >= (best.get(way.to)?.length ?? Infinity)) continue;
        best.set(way.to, { length, before: here, way });
        open.add(way.to);
      }
    }
    const steps: Way[] = [];
    for (let at = best.get(to); at?.way; at = best.get(at.before)) steps.push(at.way);
    if (steps.length === 0) return null;
    return measure(steps.toReversed().flatMap(({ path, isReversed }) => (isReversed ? path.line.toReversed() : path.line)));
  };

  const found = new Map<string, RailPath | null>();
  return {
    land: land.land.map(decodeLine),
    lines,
    pathBetween: (from, to) => {
      const key = `${from}>${to}`;
      let path = found.get(key);
      if (path === undefined) found.set(key, (path = search(from, to)));
      return path;
    },
  };
}

/** The place `share` of the way along a path, from 0 to 1. */
export function alongPath({ line, reach }: RailPath, share: number): Position {
  const wanted = share * (reach.at(-1) ?? 0);
  let [low, high] = [0, reach.length - 1];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (reach[middle]! <= wanted) low = middle;
    else high = middle;
  }
  const [from, to] = [line[low]!, line[high]!];
  const span = reach[high]! - reach[low]!;
  const part = span === 0 ? 0 : (wanted - reach[low]!) / span;
  return [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part];
}

/** Where to draw a train at `now`: on the track if the map knows it, else on the straight line between its two places. */
export function placeTrain({ segment }: LiveTrain, now: number, map: RailMap | null): Position | null {
  if (segment === null) return null;
  const { from, to } = segment;
  const path = map && from.crs !== null && to?.crs ? map.pathBetween(from.crs, to.crs) : null;
  if (path && to && to.at > from.at) return alongPath(path, Math.min(1, Math.max(0, (now - from.at) / (to.at - from.at))));
  const { lon, lat } = positionAt(segment, now);
  return [lon, lat];
}
