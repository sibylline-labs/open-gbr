/** What a visitor is looking at on `/live`, as it is held in the address. */
export const LIVE_VIEWS = ["map", "signals", "board"] as const;
export type LiveView = (typeof LIVE_VIEWS)[number];

export interface LiveSearch {
  readonly view?: LiveView | undefined;
  readonly station?: string | undefined;
  /** Shows only trains that call here. */
  readonly to?: string | undefined;
  /** A signalling area, by its two-character train describer code. */
  readonly area?: string | undefined;
  /** The train to show: its Darwin id, its id in the live feed, or its headcode. */
  readonly train?: string | undefined;
}

const match = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

const crs = (value: unknown): string | undefined => match(value, /^[A-Za-z]{3}$/)?.toUpperCase();

/** The router reads a train id made only of digits as a number. */
const asText = (value: unknown): unknown => (typeof value === "number" ? String(value) : value);

export function parseLiveSearch(raw: Record<string, unknown>): LiveSearch {
  const view = LIVE_VIEWS.find((name) => name === raw["view"]);
  const station = crs(raw["station"]);
  const to = crs(raw["to"]);
  const area = match(asText(raw["area"]), /^[A-Za-z0-9]{2}$/)?.toUpperCase();
  const train = match(asText(raw["train"]), /^[A-Za-z0-9:*._-]{1,64}$/);
  return {
    ...(view ? { view } : {}),
    ...(station ? { station } : {}),
    ...(to && to !== station ? { to } : {}),
    ...(area ? { area } : {}),
    ...(train ? { train } : {}),
  };
}

/** The tab an address opens. Links made before there were tabs name only a station, and still open its board. */
export function liveView({ view, station, to, area, train }: LiveSearch): LiveView {
  if (view) return view;
  if (train) return "map";
  if (area) return "signals";
  return station || to ? "board" : "map";
}
