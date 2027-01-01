/** Cities with more than one station, for a passenger who knows the city and not which station to use. */
import * as Schema from "effect/Schema";

export interface StationGroup {
  /** Never a station code: a code is three letters, and this has a colon. */
  readonly id: StationGroupId;
  readonly city: string;
  readonly cityCy: string;
  /** Principal station first. A train that calls at several is taken to be for the first of them. */
  readonly memberCrs: readonly string[];
}

const GROUPS = {
  "GRP:LONDON": {
    city: "London",
    cityCy: "Llundain",
    memberCrs: ["PAD", "EUS", "KGX", "STP", "WAT", "VIC", "LST", "MYB", "LBG", "CHX", "CST", "BFR", "FST", "ZFD", "WAE"],
  },
  "GRP:BIRMINGHAM": { city: "Birmingham", cityCy: "Birmingham", memberCrs: ["BHM", "BMO", "BSW"] },
  "GRP:MANCHESTER": { city: "Manchester", cityCy: "Manceinion", memberCrs: ["MAN", "MCV", "MCO", "DGT"] },
  "GRP:GLASGOW": { city: "Glasgow", cityCy: "Glasgow", memberCrs: ["GLC", "GLQ"] },
  "GRP:BRISTOL": { city: "Bristol", cityCy: "Bryste", memberCrs: ["BRI", "BPW"] },
  "GRP:EDINBURGH": { city: "Edinburgh", cityCy: "Caeredin", memberCrs: ["EDB", "HYM"] },
  "GRP:LIVERPOOL": { city: "Liverpool", cityCy: "Lerpwl", memberCrs: ["LIV", "LVC", "LVJ"] },
  "GRP:CARDIFF": { city: "Cardiff", cityCy: "Caerdydd", memberCrs: ["CDF", "CDQ"] },
  "GRP:EXETER": { city: "Exeter", cityCy: "Caerwysg", memberCrs: ["EXD", "EXC"] },
  "GRP:WAKEFIELD": { city: "Wakefield", cityCy: "Wakefield", memberCrs: ["WKF", "WKK"] },
  "GRP:BRADFORD": { city: "Bradford", cityCy: "Bradford", memberCrs: ["BDI", "BDQ"] },
  "GRP:READING": { city: "Reading", cityCy: "Reading", memberCrs: ["RDG", "RDW"] },
  "GRP:SOUTHEND": { city: "Southend", cityCy: "Southend", memberCrs: ["SOV", "SOC"] },
  "GRP:WIGAN": { city: "Wigan", cityCy: "Wigan", memberCrs: ["WGN", "WGW"] },
  "GRP:DORCHESTER": { city: "Dorchester", cityCy: "Dorchester", memberCrs: ["DCH", "DCW"] },
} as const satisfies Readonly<Record<`GRP:${string}`, Omit<StationGroup, "id">>>;

const GROUP_IDS = Object.keys(GROUPS) as readonly (keyof typeof GROUPS)[];

export const StationGroupId = Schema.Literals(GROUP_IDS).annotate({
  identifier: "StationGroupId",
  description: "Every main station of a city, such as GRP:LONDON. GET /v1/stations finds them",
});
export type StationGroupId = typeof StationGroupId.Type;

export const STATION_GROUPS: readonly StationGroup[] = GROUP_IDS.map((id) => ({ id, ...GROUPS[id] }));

export const isStationGroupId = (code: string): code is StationGroupId => Object.hasOwn(GROUPS, code);

export const getStationGroup = (code: string): StationGroup | undefined =>
  isStationGroupId(code) ? { id: code, ...GROUPS[code] } : undefined;

export const stationGroupName = ({ city, cityCy }: StationGroup, locale: "en-GB" | "cy-GB" = "en-GB"): string =>
  locale === "cy-GB" ? `${cityCy} (Unrhyw orsaf)` : `${city} (Any)`;

/** The stations a code or a group id stands for. */
export const stationsOf = (code: string): readonly string[] => getStationGroup(code)?.memberCrs ?? [code];

/** True when the two ends of a search have a station in common, so there is no journey to look for. */
export function shareAStation(a: string, b: string): boolean {
  const others = stationsOf(b);
  return stationsOf(a).some((crs) => others.includes(crs));
}
