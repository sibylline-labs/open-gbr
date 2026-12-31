/**
 * Draws the live map. MapLibre draws what stays still: the land, the railway and the stations. The
 * trains go on a canvas over it, because they move on every frame and the map under them need not be
 * drawn again for that. Loaded only by the Map tab, with its library and its geography.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import {
  Map as GlMap,
  setWorkerUrl,
  type ExpressionSpecification,
  type PointLike,
  type StyleSpecification,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { getGbStation, getGbStations } from "@open-gbr/rail-core";
import type { LiveTrain } from "@open-gbr/live-rail";
import landUrl from "../assets/map/gb-land.json?url";
import railUrl from "../assets/map/gb-rail.json?url";
import { t, type Locale } from "./i18n.ts";
import { bandOf, type Band } from "./live-trains.ts";
import { coverOf } from "./panel-cover.ts";
import type { Bounds } from "./map-scope.ts";
import type { Position } from "./polyline.ts";
import { createRailMap, metresBetween, placeTrain, type RailMap, type RailMapFiles } from "./rail-map.ts";
import { MAIN_LINE_STOPS } from "./signal-areas.ts";
import { stationName } from "./stations.ts";
import { TRAIN_MARKS } from "./train-marks.ts";

const GREAT_BRITAIN: [number, number, number, number] = [-7.8, 49.8, 2, 58.8];
const ROAMING: [number, number, number, number] = [-20, 46, 13, 63];
const FOLLOW_ZOOM = 10.5;
/** An area of several stations is shown whole, but one with a single station is not shown closer than this. */
const AREA_ZOOM = 10.5;
const LABEL_ZOOM = 8.5;
const AREA_LABEL_ZOOM = 7.5;
const MOVE_MS = 900;
const ZOOM_MS = 250;
/** How far from a train a press still counts, in pixels. Half of a 44px target. */
const REACH = 22;
/** Corrections to a train's place are eased in over about this long. */
const EASE_MS = 350;
/** Further than this and the train was somewhere else all along, so it is moved at once. */
const LARGEST_EASE_METRES = 20_000;
const REPORT_MS = 1_000;

export interface MapReport {
  /** The station nearest the middle of the map, or `null` while the map shows too much for that to mean anything. */
  readonly near: string | null;
  readonly trains: number;
  /** What the map shows. */
  readonly view: Bounds;
}

export interface MapViewOptions {
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly label: string;
  readonly locale: Locale;
  /** The signalling area to open on. Without one the map opens on all of Great Britain. */
  readonly area: string | undefined;
  /** The time by the feed's clock. */
  readonly now: () => number;
  readonly onTrain: (train: LiveTrain) => void;
  readonly onStation: (crs: string) => void;
  readonly onArea: (area: string) => void;
  /** The visitor took hold of the map. */
  readonly onGrab: () => void;
  readonly onReport: (report: MapReport) => void;
  /** Takes the map down. */
  readonly signal: AbortSignal;
}

export interface MapView {
  readonly setTrains: (trains: readonly LiveTrain[]) => void;
  /** Rings a train and, when `isFollowed`, keeps the map on it. */
  readonly setChosen: (id: string | null, isFollowed: boolean) => void;
  /** Reads the colours and fonts again, after the skin has changed. */
  readonly restyle: () => void;
  readonly zoomBy: (steps: number) => void;
  readonly showAll: () => void;
}

const COLOURS = ["sunken", "panel", "hairline-strong", "control-line", "ink", "ink-2", "ok", "warn", "danger", "focus"] as const;

interface Theme {
  readonly colour: Readonly<Record<(typeof COLOURS)[number], string>>;
  readonly sans: string;
  readonly mono: string;
}

/**
 * A font list without the stand-in faces that hold the page still while the brand faces load. Each borrows a font from
 * the device, and where that font is missing the browser refuses to load anything else on the list.
 */
const installed = (families: string): string =>
  families
    .split(",")
    .filter((family) => !/ Fallback["']?\s*$/.test(family))
    .join(",");

/** The design tokens as they stand where the map is. */
function readTheme(element: HTMLElement): Theme {
  const style = getComputedStyle(element);
  const read = (name: string): string => style.getPropertyValue(name).trim();
  return {
    colour: Object.fromEntries(COLOURS.map((name) => [name, read(`--color-${name}`)])) as Theme["colour"],
    sans: installed(read("--font-sans")),
    mono: installed(read("--font-mono")),
  };
}

const byZoom = (...stops: number[]): ExpressionSpecification =>
  ["interpolate", ["linear"], ["zoom"], ...stops] as unknown as ExpressionSpecification;

const stationsAsGeoJson = (locale: Locale) => ({
  type: "FeatureCollection" as const,
  features: getGbStations().map(({ crs, lon, lat, isHub }) => ({
    type: "Feature" as const,
    properties: { crs, name: stationName(crs, locale), isHub },
    geometry: { type: "Point" as const, coordinates: [lon, lat] },
  })),
});

/** Each main line station names the signalling area it is in, a line below its own name. */
const areasAsGeoJson = (locale: Locale) => ({
  type: "FeatureCollection" as const,
  features: MAIN_LINE_STOPS.flatMap(({ crs, area }) => {
    const station = getGbStation(crs);
    if (!station) return [];
    return {
      type: "Feature" as const,
      properties: { area, name: t(locale, "map.signals", { area }) },
      geometry: { type: "Point" as const, coordinates: [station.lon, station.lat] },
    };
  }),
});

/** The box around an area's stations, or `null` when none of them is known. */
function boundsOf(area: string): [number, number, number, number] | null {
  const places = MAIN_LINE_STOPS.flatMap((stop) => (stop.area === area ? (getGbStation(stop.crs) ?? []) : []));
  if (places.length === 0) return null;
  const [lons, lats] = [places.map(({ lon }) => lon), places.map(({ lat }) => lat)];
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

function styleOf(theme: Theme, map: RailMap, locale: Locale): StyleSpecification {
  const { colour } = theme;
  const font = theme.sans.split(",").map((family) => family.trim().replaceAll('"', ""));
  const label = {
    type: "symbol" as const,
    source: "stations",
    layout: {
      "text-field": ["get", "name"] as ExpressionSpecification,
      "text-font": font,
      "text-size": byZoom(6, 11, 12, 14),
      "text-anchor": "left" as const,
      "text-offset": [0.7, 0] as [number, number],
      "text-max-width": 9,
      "text-justify": "left" as const,
    },
    paint: { "text-color": colour["ink-2"], "text-halo-color": colour.panel, "text-halo-width": 1.5 },
  };
  return {
    version: 8,
    sources: {
      land: {
        type: "geojson",
        data: {
          type: "Feature",
          properties: {},
          geometry: { type: "MultiPolygon", coordinates: map.land.map((ring) => [ring as [number, number][]]) },
        },
      },
      rail: {
        type: "geojson",
        tolerance: 0.2,
        data: {
          type: "Feature",
          properties: {},
          geometry: { type: "MultiLineString", coordinates: map.lines as [number, number][][] },
        },
      },
      stations: { type: "geojson", data: stationsAsGeoJson(locale) },
      areas: { type: "geojson", data: areasAsGeoJson(locale) },
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": colour.sunken } },
      { id: "land", type: "fill", source: "land", paint: { "fill-color": colour.panel } },
      { id: "coast", type: "line", source: "land", paint: { "line-color": colour["hairline-strong"], "line-width": 1 } },
      {
        id: "rail",
        type: "line",
        source: "rail",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": colour["control-line"], "line-width": byZoom(5, 0.6, 9, 1.5, 14, 4) },
      },
      {
        id: "stops",
        type: "circle",
        source: "stations",
        minzoom: 8.5,
        paint: {
          "circle-radius": byZoom(8.5, 1.5, 14, 6),
          "circle-color": colour.panel,
          "circle-stroke-color": colour["ink-2"],
          "circle-stroke-width": 1.25,
        },
      },
      {
        id: "hubs",
        type: "circle",
        source: "stations",
        filter: ["get", "isHub"],
        paint: {
          "circle-radius": byZoom(5, 1.4, 14, 8),
          "circle-color": colour.panel,
          "circle-stroke-color": colour.ink,
          "circle-stroke-width": byZoom(5, 0.75, 14, 2),
        },
      },
      {
        ...label,
        id: "area-names",
        source: "areas",
        minzoom: AREA_LABEL_ZOOM,
        layout: { ...label.layout, "text-offset": [0.8, 1.7], "text-size": 12, "text-padding": 0 },
        paint: { ...label.paint, "text-color": colour.ink },
      },
      { ...label, id: "stop-names", minzoom: 10.5, filter: ["!", ["get", "isHub"]] },
      { ...label, id: "hub-names", minzoom: 6.5, filter: ["get", "isHub"], paint: { ...label.paint, "text-color": colour.ink } },
    ],
  };
}

async function readJson<A>(url: string): Promise<A> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The map's geography could not be loaded (HTTP ${response.status})`);
  return (await response.json()) as A;
}

let geography: Promise<RailMap> | null = null;

/** Read once, and again only after a failure. */
function loadGeography(): Promise<RailMap> {
  geography ??= Promise.all([readJson<RailMapFiles["land"]>(landUrl), readJson<RailMapFiles["rail"]>(railUrl)]).then(
    ([land, rail]) => createRailMap({ land, rail }),
    (error: unknown) => {
      geography = null;
      throw error;
    },
  );
  return geography;
}

interface Drawn {
  readonly train: LiveTrain;
  readonly band: Band;
  place: Position;
}

/** Fails when the browser has no WebGL or the geography cannot be read. */
export async function createMapView(options: MapViewOptions): Promise<MapView> {
  const { container, canvas, label, locale, area, now, onTrain, onStation, onArea, onGrab, onReport, signal } = options;
  const railMap = await loadGeography();
  let theme = readTheme(container);
  await document.fonts.load(`500 14px ${theme.sans}`).catch(() => []);
  signal.throwIfAborted();

  let frame = 0;
  setWorkerUrl(new URL(workerUrl, location.href).href);
  const map = new GlMap({
    container,
    style: styleOf(theme, railMap, locale),
    bounds: (area !== undefined && boundsOf(area)) || GREAT_BRITAIN,
    fitBoundsOptions: { maxZoom: AREA_ZOOM, padding: 60 },
    maxBounds: ROAMING,
    minZoom: 4,
    maxZoom: 15,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    locale: { "Map.Title": label },
  });
  signal.addEventListener("abort", () => {
    cancelAnimationFrame(frame);
    map.remove();
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  const isStill = matchMedia("(prefers-reduced-motion: reduce)");
  const pen = canvas.getContext("2d")!;
  const shapes = new Map(Object.entries(TRAIN_MARKS).map(([band, { path }]) => [band as Band, new Path2D(path)]));
  let trains = new Map<string, Drawn>();
  let chosen: string | null = null;
  let isFollowed = false;
  let isArriving = false;
  /** Until then the camera is on its way somewhere and is left alone. */
  let travelsUntil = 0;
  let lastFrame = performance.now();
  let lastReport = 0;

  const move = (time: number): void => {
    const blend = isStill.matches ? 1 : 1 - Math.exp((lastFrame - time) / EASE_MS);
    lastFrame = time;
    const at = now();
    for (const drawn of trains.values()) {
      const target = placeTrain(drawn.train, at, railMap);
      if (target === null) continue;
      const share = metresBetween(drawn.place, target) > LARGEST_EASE_METRES ? 1 : blend;
      const [lon, lat] = drawn.place;
      drawn.place = [lon + (target[0] - lon) * share, lat + (target[1] - lat) * share];
    }
  };

  const paint = (): void => {
    const { clientWidth: width, clientHeight: height } = container;
    const ratio = window.devicePixelRatio;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, width, height);
    const zoom = map.getZoom();
    const size = Math.min(9, Math.max(3.5, 3.5 + (zoom - 5) * 0.8));
    const edge = theme.colour.sunken;
    pen.lineJoin = "round";
    pen.font = `600 12px ${theme.mono}`;
    pen.textAlign = "center";
    const taken: { readonly x: number; readonly y: number }[] = [];

    const draw = (drawn: Drawn, isChosen: boolean): void => {
      const { x, y } = map.project(drawn.place as [number, number]);
      if (x < -20 || y < -20 || x > width + 20 || y > height + 20) return;
      pen.save();
      pen.translate(x, y);
      pen.scale(size, size);
      const shape = shapes.get(drawn.band)!;
      pen.strokeStyle = edge;
      pen.lineWidth = 3 / size;
      pen.stroke(shape);
      pen.fillStyle = theme.colour[TRAIN_MARKS[drawn.band].token];
      pen.fill(shape);
      pen.restore();
      if (isChosen) {
        pen.beginPath();
        pen.arc(x, y, size + 6, 0, 2 * Math.PI);
        pen.strokeStyle = theme.colour.focus;
        pen.lineWidth = 2.5;
        pen.stroke();
      }
      if (!isChosen && (zoom < LABEL_ZOOM || taken.some((other) => Math.abs(other.x - x) < 36 && Math.abs(other.y - y) < 16))) return;
      taken.push({ x, y });
      const top = y + size + (isChosen ? 20 : 14);
      pen.strokeStyle = edge;
      pen.lineWidth = 4;
      pen.strokeText(drawn.train.headcode, x, top);
      pen.fillStyle = theme.colour.ink;
      pen.fillText(drawn.train.headcode, x, top);
    };

    const ringed = chosen === null ? undefined : trains.get(chosen);
    if (ringed) taken.push(map.project(ringed.place as [number, number]));
    for (const drawn of trains.values()) if (drawn !== ringed) draw(drawn, false);
    if (ringed) draw(ringed, true);
  };

  const report = (time: number): void => {
    if (time - lastReport < REPORT_MS) return;
    lastReport = time;
    const bounds = map.getBounds();
    const { lng, lat } = map.getCenter();
    let [near, least]: [string | null, number] = [null, Infinity];
    for (const station of map.getZoom() < LABEL_ZOOM ? [] : getGbStations()) {
      const distance = metresBetween([lng, lat], [station.lon, station.lat]);
      if (distance < least) [near, least] = [station.crs, distance];
    }
    onReport({
      near,
      trains: [...trains.values()].filter(({ place }) => bounds.contains(place as [number, number])).length,
      view: { west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() },
    });
  };

  const travel = (ms: number): number => {
    const duration = isStill.matches ? 0 : ms;
    travelsUntil = performance.now() + duration;
    return duration;
  };

  const follow = (time: number): void => {
    const target = isFollowed && chosen !== null ? trains.get(chosen) : undefined;
    if (!target) return;
    const center = target.place as [number, number];
    if (isArriving) {
      isArriving = false;
      map.easeTo({
        center,
        zoom: Math.max(map.getZoom(), FOLLOW_ZOOM),
        padding: coverOf(container),
        duration: travel(MOVE_MS),
        essential: true,
      });
    } else if (time > travelsUntil && !map.isZooming()) {
      map.jumpTo({ center, padding: coverOf(container) });
    }
  };

  const tick = (time: number): void => {
    frame = requestAnimationFrame(tick);
    // With motion turned down, trains step on once a second, as each report comes in.
    if (isStill.matches && time - lastFrame < REPORT_MS && !isArriving) return;
    move(time);
    follow(time);
    paint();
    report(time);
  };

  const grab = (): void => {
    if (!isFollowed) return;
    isFollowed = false;
    onGrab();
  };
  map.on("render", paint);
  map.on("dragstart", grab);
  // Ahead of the map's own handler, so that the camera is free by the time it moves.
  container.addEventListener("keydown", ({ key }) => key.startsWith("Arrow") && grab(), { capture: true, signal });
  const trainAt = ({ x, y }: { readonly x: number; readonly y: number }): LiveTrain | null => {
    let [found, least]: [LiveTrain | null, number] = [null, REACH];
    for (const { train, place } of trains.values()) {
      const at = map.project(place as [number, number]);
      const distance = Math.hypot(at.x - x, at.y - y);
      if (distance < least) [found, least] = [train, distance];
    }
    return found;
  };
  /** The station or the signalling area whose name or mark is here. */
  const placeAt = ({ x, y }: { readonly x: number; readonly y: number }): { readonly crs?: string; readonly area?: string } | undefined => {
    const layers = ["area-names", "hub-names", "stop-names", "hubs", "stops"].filter((id) => map.getLayer(id));
    const near: [PointLike, PointLike] = [[x - 8, y - 8], [x + 8, y + 8]];
    // Two names stand close together, so the one pressed comes before one that is only near.
    const [found] = [...map.queryRenderedFeatures([x, y], { layers }), ...map.queryRenderedFeatures(near, { layers })];
    return found?.properties;
  };
  map.on("click", ({ point }) => {
    const train = trainAt(point);
    if (train) return onTrain(train);
    const place = placeAt(point);
    if (place?.area !== undefined) onArea(place.area);
    else if (place?.crs !== undefined) onStation(place.crs);
  });
  map.on("mousemove", ({ point }) => {
    map.getCanvas().style.cursor = trainAt(point) || placeAt(point) ? "pointer" : "";
  });

  await new Promise<void>((resolve) => void map.once("load", () => resolve()));
  frame = requestAnimationFrame(tick);

  return {
    setTrains: (next) => {
      const at = now();
      trains = new Map(
        next.flatMap((train) => {
          const place = trains.get(train.id)?.place ?? placeTrain(train, at, railMap);
          return place ? [[train.id, { train, band: bandOf(train), place }] as const] : [];
        }),
      );
      lastReport = 0;
    },
    setChosen: (id, followed) => {
      isArriving = followed && (id !== chosen || !isFollowed);
      chosen = id;
      isFollowed = followed;
      // The map ignores new settings for a gesture that is already on.
      map.scrollZoom.disable();
      map.scrollZoom.enable(followed ? { around: "center" } : undefined);
    },
    restyle: () => {
      theme = readTheme(container);
      map.setStyle(styleOf(theme, railMap, locale));
    },
    zoomBy: (steps) => void map.easeTo({ zoom: map.getZoom() + steps, duration: travel(ZOOM_MS), essential: true }),
    showAll: () => {
      map.setPadding(coverOf(container));
      map.fitBounds(GREAT_BRITAIN, { duration: travel(MOVE_MS), essential: true });
    },
  };
}

