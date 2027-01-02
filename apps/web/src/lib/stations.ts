/** Every Great Britain station, for the search fields and for naming the stations in a journey. */
import { getGbStation, getGbStations, getStationGroup, STATION_GROUPS, stationGroupName, WELSH_STATION_NAMES } from "@open-gbr/rail-core";
import type { SearchOption } from "@/lib/sibylline-match";
import { STATION_NAMES_BILINGUAL } from "./corridors.ts";
import { t, type Locale } from "./i18n.ts";

/** The name to show for a station or a city, or the code when neither has it. */
export function stationName(crs: string, locale: Locale): string {
  const asked = getStationGroup(crs);
  if (asked) return stationGroupName(asked, locale);
  if (locale === "cy-GB") {
    const welsh = WELSH_STATION_NAMES[crs];
    if (welsh !== undefined) return welsh;
  }
  const names = STATION_NAMES_BILINGUAL[crs];
  if (names) return locale === "cy-GB" ? names.cy : names.en;
  const name = getGbStation(crs)?.name ?? crs;
  if (locale === "en-GB") return name;
  // A list of one city's stations gives them all the same name for the city.
  const group = STATION_GROUPS.find(({ city, memberCrs }) => memberCrs.includes(crs) && name.startsWith(`${city} `));
  return group ? group.cityCy + name.slice(group.city.length) : name;
}

let englishNames: ReadonlyMap<string, string> | null = null;
function crsByEnglishName(): ReadonlyMap<string, string> {
  if (englishNames !== null) return englishNames;
  const map = new Map<string, string>();
  for (const { crs, name } of getGbStations()) map.set(name.toLowerCase(), crs);
  for (const [crs, { en }] of Object.entries(STATION_NAMES_BILINGUAL)) map.set(en.toLowerCase(), crs);
  englishNames = map;
  return map;
}

/** The name of a station given as plain text (for example from a live feed) in the chosen language, when it matches a known station. */
export function localiseStationName(name: string, locale: Locale): string {
  if (locale === "en-GB") return name;
  const crs = crsByEnglishName().get(name.trim().toLowerCase());
  return crs === undefined ? name : stationName(crs, locale);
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
    .map(({ crs, name, aliases, isHub }) => {
      const label = stationName(crs, locale);
      return {
        value: crs,
        label,
        hint: crs,
        // Any word of a big station's name finds it first, and Welsh-labelled stations stay searchable in English.
        keywords: [...(isHub || label !== name ? [name] : []), ...aliases].join(" "),
      };
    });
  built.set(locale, options);
  return options;
}

const builtWithCities = new Map<Locale, readonly SearchOption[]>();

/**
 * The same list with cities, for a search that can compare stations. A city stands above the first of its stations and
 * above any other that its name finds, such as London Liverpool Street, so that typing the name offers the city first.
 */
export function stationAndCityOptions(locale: Locale): readonly SearchOption[] {
  const existing = builtWithCities.get(locale);
  if (existing) return existing;
  const waiting = new Set(STATION_GROUPS);
  const options = stationOptions(locale).flatMap((station) => {
    const words = ` ${station.label} ${station.keywords ?? ""}`;
    const group = [...waiting].find(({ city, memberCrs }) => memberCrs.includes(station.value) || words.includes(` ${city}`));
    if (!group) return [station];
    waiting.delete(group);
    const city = {
      value: group.id,
      label: locale === "cy-GB" ? group.cityCy : group.city,
      hint: t(locale, "search.anyStation"),
      keywords: `${group.city} ${group.cityCy}`,
    };
    return [city, station];
  });
  builtWithCities.set(locale, options);
  return options;
}
