import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  GB_STATION_COUNT,
  STATION_GROUPS,
  GB_STATION_DATA_ATTRIBUTION,
  autocompleteGbStations,
  getGbStation,
  getGbStations,
  getTopUkHubs,
  isValidGbCrs,
  lookupGbStation,
  searchGbStations,
} from "../src/index.ts";

describe("Great Britain National Rail OGL v3.0 station directory", () => {
  // admits: boundary-io: verifies the bundled DfT NaPTAN/NPTG OGL v3.0 station payload decodes with >=2,580 unique valid CRS codes, valid GB coordinates, regions, TOCs, and zero malformed rows.
  test("bundles ~2,580+ active GB National Rail stations with unique CRS codes, valid GB coordinates, regions, and TOCs", () => {
    const stations = getGbStations();
    expect(stations.length).toBe(GB_STATION_COUNT);
    expect(stations.length).toBeGreaterThanOrEqual(2580);
    expect(GB_STATION_DATA_ATTRIBUTION).toContain("Open Government Licence v3.0");

    const seenCrs = new Set<string>();
    for (const st of stations) {
      expect(st.crs).toMatch(/^[A-Z]{3}$/);
      expect(seenCrs.has(st.crs)).toBe(false);
      seenCrs.add(st.crs);
      expect(st.name.length).toBeGreaterThan(0);
      expect(st.tiploc.length).toBeGreaterThan(0);
      expect(st.lat).toBeGreaterThanOrEqual(49.8);
      expect(st.lat).toBeLessThanOrEqual(61.0);
      expect(st.lon).toBeGreaterThanOrEqual(-8.5);
      expect(st.lon).toBeLessThanOrEqual(2.0);
      expect(st.regionName.length).toBeGreaterThan(0);
      expect(st.tocCodes.length).toBeGreaterThanOrEqual(1);
      expect(st.changeMinutes).toBeGreaterThanOrEqual(5);
    }

    // Key stations across England, Wales, Scotland, London Group, and newly opened stations.
    for (const crs of [
      "PAD", "KGX", "EUS", "VIC", "WAT", "LST", "STP", "LBG", "MYB", "CHX", "BFR", "FST", "ZFD",
      "SWA", "YRK", "BTN", "EDB", "INV", "BRI", "EXD", "CDF", "MAN", "GLC", "GLQ", "BHM",
      "LDS", "NCL", "LIV", "PNZ", "ABD", "NRW", "SHF", "NOT", "LEI", "SOU", "OXF", "CBG",
      "PLY", "CAR", "CRE", "HHD", "AYW", "WCK", "KYL", "OBN", "FTW", "ASD", "BDS", "TCR",
    ]) {
      expect(isValidGbCrs(crs), `Expected ${crs} in GB directory`).toBe(true);
    }
    expect(isValidGbCrs("ZZZ")).toBe(false);
    expect(getGbStation("PAD")).toMatchObject({
      crs: "PAD",
      tiploc: "PADTON",
      region: "L",
      isHub: true,
      londonGroup: true,
    });
    expect(getGbStation("SWA")).toMatchObject({ crs: "SWA", region: "W", isHub: true });
    expect(getGbStation("EDB")).toMatchObject({ crs: "EDB", region: "S", isHub: true });
  });

  // admits: algorithmic: verifies CRS/exact/hub-prefix/alias ranking precedence and <5ms query latency across all 2,632 GB stations.
  test("ranks CRS codes, hubs, prefixes, and aliases cleanly in <5ms across all ~2,632 stations", async () => {
    // Warm the lazy isolate index once, then assert every autocomplete query stays well under 5ms.
    getGbStations();

    const queries: readonly { readonly q: string; readonly expectedFirstCrs: string }[] = [
      { q: "SWA", expectedFirstCrs: "SWA" },
      { q: "YRK", expectedFirstCrs: "YRK" },
      { q: "BTN", expectedFirstCrs: "BTN" },
      { q: "VIC", expectedFirstCrs: "VIC" },
      { q: "EDB", expectedFirstCrs: "EDB" },
      { q: "INV", expectedFirstCrs: "INV" },
      { q: "BRI", expectedFirstCrs: "BRI" },
      { q: "EXD", expectedFirstCrs: "EXD" },
      { q: "CDF", expectedFirstCrs: "CDF" },
      { q: "PAD", expectedFirstCrs: "PAD" },
      { q: "swansea", expectedFirstCrs: "SWA" },
      { q: "brighton", expectedFirstCrs: "BTN" },
      { q: "inverness", expectedFirstCrs: "INV" },
      { q: "king", expectedFirstCrs: "KGX" },
      { q: "kings cross", expectedFirstCrs: "KGX" },
      { q: "st pancras", expectedFirstCrs: "STP" },
      { q: "waterloo", expectedFirstCrs: "WAT" },
      { q: "waverley", expectedFirstCrs: "EDB" },
      { q: "ashley down", expectedFirstCrs: "ASD" },
      { q: "wick", expectedFirstCrs: "WCK" },
    ];

    let maxMs = 0;
    for (const { q, expectedFirstCrs } of queries) {
      const t0 = performance.now();
      const results = searchGbStations(q, 15);
      const elapsed = performance.now() - t0;
      if (elapsed > maxMs) maxMs = elapsed;
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results.length).toBeLessThanOrEqual(15);
      expect(results[0]!.crs, `Query "${q}" should rank ${expectedFirstCrs} first`).toBe(
        expectedFirstCrs,
      );
    }
    expect(maxMs).toBeLessThan(5);

    // Empty query returns top national UK hubs in prominence order.
    const hubs = searchGbStations("", 10);
    expect(hubs).toEqual(getTopUkHubs(10));
    expect(hubs[0]!.crs).toBe("PAD");
    expect(hubs.every((h) => "isHub" in h && h.isHub)).toBe(true);

    // Effect v4 Hera wrappers match synchronous lookups.
    const lookup = await Effect.runPromise(lookupGbStation("swa"));
    expect(lookup?.crs).toBe("SWA");
    const auto = await Effect.runPromise(autocompleteGbStations({ query: "exeter", limit: 5 }));
    expect(auto.slice(0, 2).map(({ crs }) => crs)).toEqual(["GRP:EXETER", "EXD"]);
  });
});

const found = (query: string) => searchGbStations(query, 3).map(({ crs }) => crs);

describe("cities with more than one station", () => {
  // admits: algorithmic: the directory is packed text, so no type can see that an id stays clear of every station code or that a member exists.
  test("no city id is a station code, and each city's stations exist and belong to it alone", () => {
    const codes = new Set(getGbStations().map(({ crs }) => crs));
    expect(codes.size).toBe(GB_STATION_COUNT);
    expect(STATION_GROUPS.filter(({ id }) => codes.has(id) || getGbStation(id) !== undefined)).toEqual([]);
    const members = STATION_GROUPS.flatMap(({ memberCrs }) => memberCrs);
    expect(members.filter((crs) => !codes.has(crs))).toEqual([]);
    expect(new Set(members).size).toBe(members.length);
  });

  // admits: algorithmic: two lists are ranked against each other, in two languages, and an exact code has to win over a city that starts with it.
  test("a city's name finds the city before its stations, and a code typed in full still finds the station", () => {
    for (const { id, city, memberCrs } of STATION_GROUPS) {
      const [first, ...rest] = searchGbStations(city);
      expect(first).toMatchObject({ kind: "group", crs: id, name: `${city} (Any)`, memberCrs });
      expect(rest.some(({ crs }) => memberCrs.includes(crs))).toBe(true);
    }
    expect(found("llundain")[0]).toBe("GRP:LONDON");
    expect(found("Caerdydd (Unrhyw")[0]).toBe("GRP:CARDIFF");
    expect(found("MAN").slice(0, 2)).toEqual(["MAN", "GRP:MANCHESTER"]);
    expect(found("paddington")[0]).toBe("PAD");
    expect(found("g").filter((crs) => crs.startsWith("GRP:"))).toEqual(["GRP:GLASGOW"]);
  });
});
