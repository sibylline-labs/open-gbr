/** Every Great Britain station, for the search fields and for naming the stations in a journey. */
import { getGbStation, getGbStations } from "@open-gbr/rail-core";
import type { SearchOption } from "@/lib/sibylline-match";
import { STATION_NAMES_BILINGUAL } from "./corridors.ts";
import type { Locale } from "./i18n.ts";

/** The name to show for a station, or its code when no station has it. */
export function stationName(crs: string, locale: Locale): string {
  const names = STATION_NAMES_BILINGUAL[crs];
  if (names) return locale === "cy-GB" ? names.cy : names.en;
  return getGbStation(crs)?.name ?? crs;
}

/** The busiest long-distance terminals, in the order an unsearched list shows them. */
const TERMINALS = [
  "PAD", "EUS", "KGX", "WAT", "VIC", "STP", "LST", "MAN", "BHM", "EDB", "GLC", "CDF",
  "BRI", "LDS", "YRK", "LIV", "NCL", "SHF", "BTN", "RDG", "OXF", "CBG", "EXD", "SWA",
];
const TERMINAL_ORDER = new Map(TERMINALS.map((crs, at) => [crs, at]));
const terminalOrder = (crs: string): number => TERMINAL_ORDER.get(crs) ?? TERMINALS.length;

const built = new Map<Locale, readonly SearchOption[]>();

/** The major terminals, then the other big stations, then the rest, so an unsearched list opens on the likely ones. */
export function stationOptions(locale: Locale): readonly SearchOption[] {
  const existing = built.get(locale);
  if (existing) return existing;
  const options = getGbStations()
    .toSorted(
      (a, b) =>
        terminalOrder(a.crs) - terminalOrder(b.crs) ||
        Number(b.isHub) - Number(a.isHub) ||
        a.name.localeCompare(b.name),
    )
    .map(({ crs, name, aliases, isHub }) => ({
      value: crs,
      label: stationName(crs, locale),
      hint: crs,
      // Any word of a big station's name finds it first: `paddington` means the terminal.
      keywords: [...(isHub ? [name] : []), ...aliases].join(" "),
    }));
  built.set(locale, options);
  return options;
}
