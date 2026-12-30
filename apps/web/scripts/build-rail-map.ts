/**
 * Writes the geography under the live map to `apps/web/src/assets/map/`: Great Britain's coast, and
 * one line along the track between each pair of neighbouring stations. Run it when the railway
 * changes, look at the map, then commit both files:
 *
 *   bun apps/web/scripts/build-rail-map.ts
 *
 * Tracks are © OpenStreetMap contributors, under the Open Database Licence. The coast is from the
 * Office for National Statistics under the Open Government Licence v3.0, and contains OS data
 * © Crown copyright and database right 2024.
 */
import { join } from "node:path";
import { getGbStations } from "@open-gbr/rail-core";
import { encodeLine, type Position } from "../src/lib/polyline.ts";

const OUT = join(import.meta.dir, "..", "src", "assets", "map");
const TRACKS_URL = "https://overpass-api.de/api/interpreter";
const TRACKS_QUERY = `[out:json][timeout:600][maxsize:1500000000];
(area["ISO3166-2"="GB-ENG"];area["ISO3166-2"="GB-SCT"];area["ISO3166-2"="GB-WLS"];)->.gb;
way(area.gb)["railway"="rail"][!"service"];
out body geom qt;`;
const COAST_URL =
  "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/Countries_December_2024_Boundaries_UK_BGC/FeatureServer/0/query?where=1%3D1&outFields=CTRY24NM&outSR=4326&geometryPrecision=5&f=geojson";

/** Lines no timetabled train uses. */
const UNUSED = new Set(["tourism", "test", "industrial", "military", "education", "crane", "training", "siding", "heritage"]);
const STANDARD_GAUGE = "1435";

const METRES_PER_DEGREE = 111_320;
/** Degrees of longitude are about this much shorter than degrees of latitude across Great Britain. */
const LON_SHRINK = Math.cos((54 * Math.PI) / 180);
/** Every track this close to a station belongs to it, so no fast line slips past unnoticed. */
const STATION_RADIUS = 150;
const STATION_SEARCH_LIMIT = 400;
const LONGEST_GAP = 110_000;
const TRACK_TOLERANCE = 8;
const COAST_TOLERANCE = 60;
const SMALLEST_ISLAND = 1_000_000;
const CELL = 500;

type Point = readonly [x: number, y: number];
const cellOf = (metres: number): number => Math.floor(metres / CELL);
const toMetres = ([lon, lat]: Position): Point => [lon * METRES_PER_DEGREE * LON_SHRINK, lat * METRES_PER_DEGREE];

/** How far `p` is from the line between `a` and `b`, and how far along it the nearest place is, from 0 to 1. */
function nearest([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): { readonly distance: number; readonly along: number } {
  const [dx, dy] = [bx - ax, by - ay];
  const square = dx * dx + dy * dy;
  const along = square === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / square));
  return { distance: Math.hypot(ax + along * dx - px, ay + along * dy - py), along };
}

/** Drops every place that moves the line by less than `tolerance` metres (Douglas-Peucker). */
function simplify(line: readonly Position[], tolerance: number): Position[] {
  const points = line.map(toMetres);
  const kept = new Set([0, line.length - 1]);
  const spans: [number, number][] = [[0, line.length - 1]];
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [from, to] = span;
    let [furthest, most] = [-1, tolerance];
    for (let i = from + 1; i < to; i++) {
      const { distance } = nearest(points[i]!, points[from]!, points[to]!);
      if (distance > most) [furthest, most] = [i, distance];
    }
    if (furthest < 0) continue;
    kept.add(furthest);
    spans.push([from, furthest], [furthest, to]);
  }
  return line.filter((_, i) => kept.has(i));
}

class Queue<A> {
  readonly #items: { readonly cost: number; readonly item: A }[] = [];
  push(cost: number, item: A): void {
    const items = this.#items;
    let at = items.push({ cost, item }) - 1;
    for (let up = (at - 1) >> 1; at > 0 && items[up]!.cost > cost; at = up, up = (at - 1) >> 1) {
      [items[up], items[at]] = [items[at]!, items[up]!];
    }
  }
  pop(): { readonly cost: number; readonly item: A } | undefined {
    const items = this.#items;
    const first = items[0];
    const last = items.pop();
    if (last && items.length > 0) {
      items[0] = last;
      for (let at = 0; ; ) {
        let down = 2 * at + 1;
        if (down >= items.length) break;
        if (down + 1 < items.length && items[down + 1]!.cost < items[down]!.cost) down++;
        if (items[at]!.cost <= items[down]!.cost) break;
        [items[at], items[down]] = [items[down]!, items[at]!];
        at = down;
      }
    }
    return first;
  }
}

interface Way {
  readonly nodes: readonly number[];
  readonly geometry: readonly { readonly lat: number; readonly lon: number }[];
  readonly tags: Readonly<Record<string, string>>;
}

interface Step {
  readonly from: number;
  readonly to: number;
  readonly before: Step | null;
}

/** The track between each station and the next one along every line out of it. */
function joinStations(ways: readonly Way[]): (readonly [from: string, to: string, line: string])[] {
  const places: Position[] = [];
  const points: Point[] = [];
  const addPlace = (place: Position): number => {
    points.push(toMetres(place));
    return places.push(place) - 1;
  };
  const known = new Map<number, number>();
  const placeOf = (id: number, { lon, lat }: Way["geometry"][number]): number => {
    const index = known.get(id) ?? addPlace([lon, lat]);
    known.set(id, index);
    return index;
  };

  const rails = ways.flatMap(({ nodes, geometry }) =>
    nodes.slice(1).map((node, i) => [placeOf(nodes[i]!, geometry[i]!), placeOf(node, geometry[i + 1]!)] as const),
  );
  const cells = new Map<string, number[]>();
  rails.forEach(([a, b], rail) => {
    const [[ax, ay], [bx, by]] = [points[a]!, points[b]!];
    for (let x = cellOf(Math.min(ax, bx)); x <= cellOf(Math.max(ax, bx)); x++) {
      for (let y = cellOf(Math.min(ay, by)); y <= cellOf(Math.max(ay, by)); y++) {
        const cell = cells.get(`${x},${y}`);
        if (cell) cell.push(rail);
        else cells.set(`${x},${y}`, [rail]);
      }
    }
  });

  const stations = getGbStations();
  const stationAt = new Map<number, number>();
  const platforms: number[][] = stations.map(() => []);
  const cuts = new Map<number, { readonly along: number; readonly place: number }[]>();
  const adrift: string[] = [];
  stations.forEach(({ crs, lon, lat }, station) => {
    const point = toMetres([lon, lat]);
    const [cx, cy] = [cellOf(point[0]), cellOf(point[1])];
    const close = new Set<number>();
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) for (const rail of cells.get(`${x},${y}`) ?? []) close.add(rail);
    }
    const near = [...close]
      .map((rail) => ({ rail, ...nearest(point, points[rails[rail]![0]]!, points[rails[rail]![1]]!) }))
      .toSorted((a, b) => a.distance - b.distance);
    if (!near[0] || near[0].distance > STATION_SEARCH_LIMIT) {
      adrift.push(crs);
      return;
    }
    const reach = Math.max(STATION_RADIUS, near[0].distance + STATION_RADIUS / 2);
    for (const { rail, along } of near.filter(({ distance }) => distance <= reach)) {
      const [a, b] = rails[rail]!;
      let place = along === 0 ? a : b;
      if (along > 0 && along < 1) {
        const [from, to] = [places[a]!, places[b]!];
        place = addPlace([from[0] + along * (to[0] - from[0]), from[1] + along * (to[1] - from[1])]);
        cuts.set(rail, [...(cuts.get(rail) ?? []), { along, place }]);
      }
      if (stationAt.has(place)) continue;
      stationAt.set(place, station);
      platforms[station]!.push(place);
    }
  });
  if (adrift.length > 0) console.log(`no track found near: ${adrift.join(", ")}`);

  const next: number[][] = places.map(() => []);
  rails.forEach(([a, b], rail) => {
    const along = [a, ...(cuts.get(rail) ?? []).toSorted((p, q) => p.along - q.along).map(({ place }) => place), b];
    along.slice(1).forEach((place, i) => {
      next[along[i]!]!.push(place);
      next[place]!.push(along[i]!);
    });
  });

  const between = (a: number, b: number): Point => [points[b]![0] - points[a]![0], points[b]![1] - points[a]![1]];
  const shortest = new Map<string, { readonly length: number; readonly from: number; readonly to: number; readonly line: Position[] }>();
  stations.forEach((_, home) => {
    const queue = new Queue<Step>();
    const done = new Set<string>();
    for (const from of platforms[home]!) {
      for (const to of next[from]!) {
        if (stationAt.get(to) !== home) queue.push(Math.hypot(...between(from, to)), { from, to, before: null });
      }
    }
    for (let first = queue.pop(); first && first.cost <= LONGEST_GAP; first = queue.pop()) {
      const { cost, item: step } = first;
      const key = `${step.from}>${step.to}`;
      if (done.has(key)) continue;
      done.add(key);
      const station = stationAt.get(step.to);
      if (station !== undefined) {
        // Each pair is found from both ends, and the second find is the same line.
        if (station <= home) continue;
        const pair = `${home}-${station}`;
        if ((shortest.get(pair)?.length ?? Infinity) <= cost) continue;
        const line = [places[step.to]!];
        for (let at: Step | null = step; at; at = at.before) line.push(places[at.from]!);
        shortest.set(pair, { length: cost, from: home, to: station, line: line.toReversed() });
        continue;
      }
      const [dx, dy] = between(step.from, step.to);
      for (const to of next[step.to]!) {
        const [ex, ey] = between(step.to, to);
        const length = Math.hypot(ex, ey);
        // Trains do not double back at a junction to reach the other branch.
        const isSharp = dx * ex + dy * ey <= 0 && length > 1 && Math.hypot(dx, dy) > 1;
        if (to !== step.from && !isSharp) queue.push(cost + length, { from: step.to, to, before: step });
      }
    }
  });
  return [...shortest.values()].map(
    ({ from, to, line }) => [stations[from]!.crs, stations[to]!.crs, encodeLine(simplify(line, TRACK_TOLERANCE))] as const,
  );
}

type Ring = readonly Position[];
interface Country {
  readonly properties: { readonly CTRY24NM: string };
  readonly geometry:
    | { readonly type: "Polygon"; readonly coordinates: readonly Ring[] }
    | { readonly type: "MultiPolygon"; readonly coordinates: readonly (readonly Ring[])[] };
}

function areaOf(ring: Ring): number {
  const points = ring.map(toMetres);
  return Math.abs(points.slice(1).reduce((sum, [x, y], i) => sum + points[i]![0] * y - x * points[i]![1], 0) / 2);
}

const outlines = (countries: readonly Country[]): string[] =>
  countries
    .filter(({ properties }) => properties.CTRY24NM !== "Northern Ireland")
    .flatMap(({ geometry }) => (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates))
    .map(([outer]) => outer!)
    .filter((ring) => areaOf(ring) >= SMALLEST_ISLAND)
    .map((ring) => encodeLine(simplify(ring, COAST_TOLERANCE)));

async function download<A>(url: string, init: RequestInit = {}): Promise<A> {
  const response = await fetch(url, { ...init, headers: { "user-agent": "rail-geometry-fetch/1.0" } });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return (await response.json()) as A;
}

const { elements } = await download<{ readonly elements: readonly Way[] }>(TRACKS_URL, {
  method: "POST",
  body: new URLSearchParams({ data: TRACKS_QUERY }),
});
const lines = joinStations(
  elements.filter(({ tags }) => !UNUSED.has(tags["usage"] ?? "") && (tags["gauge"] ?? STANDARD_GAUGE).includes(STANDARD_GAUGE)),
);
const { features } = await download<{ readonly features: readonly Country[] }>(COAST_URL);
const land = outlines(features);

const save = (name: string, value: object) => Bun.write(join(OUT, name), `${JSON.stringify(value)}\n`);
console.log(`gb-rail.json: ${lines.length} lines, ${await save("gb-rail.json", { source: "© OpenStreetMap contributors, ODbL 1.0", lines })} bytes`);
console.log(
  `gb-land.json: ${land.length} outlines, ${await save("gb-land.json", { source: "Office for National Statistics, OGL v3.0. Contains OS data © Crown copyright and database right 2024", land })} bytes`,
);
