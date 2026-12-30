/** The board a visitor is looking at, as it is held in the address of `/live`. */
export interface LiveSearch {
  readonly station?: string | undefined;
  /** Shows only trains that call here. */
  readonly to?: string | undefined;
}

const crs = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : undefined;

export function parseLiveSearch(raw: Record<string, unknown>): LiveSearch {
  const station = crs(raw["station"]);
  const to = crs(raw["to"]);
  return { ...(station ? { station } : {}), ...(to && to !== station ? { to } : {}) };
}
