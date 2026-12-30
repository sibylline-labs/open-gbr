import { expect, test } from "bun:test";
import { matchOptions } from "../src/lib/sibylline-match.ts";
import { stationOptions } from "../src/lib/stations.ts";

const codes = (query: string) => matchOptions(stationOptions("en-GB"), query).map((option) => option.value);

// admits: algorithmic: three sort tiers over 2,632 stations, and a mistyped code would silently drop a terminal to the A-Z part.
test("an unsearched list opens on the major terminals, then the other big stations A to Z", () => {
  const options = stationOptions("en-GB");
  expect(options.slice(0, 24).map((option) => option.value)).toEqual([
    "PAD", "EUS", "KGX", "WAT", "VIC", "STP", "LST", "MAN", "BHM", "EDB", "GLC", "CDF",
    "BRI", "LDS", "YRK", "LIV", "NCL", "SHF", "BTN", "RDG", "OXF", "CBG", "EXD", "SWA",
  ]);
  expect(options.slice(24, 27).map((option) => option.label)).toEqual(["Aberdeen", "Aberystwyth", "Alnmouth"]);
  expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
});

// admits: algorithmic: the terminal order must not outrank an exact code or the start of a name.
test("a typed code or name still finds its station first", () => {
  expect(codes("abd")[0]).toBe("ABD");
  expect(codes("ths")[0]).toBe("THS");
  expect(codes("thurso")[0]).toBe("THS");
  expect(codes("padd")[0]).toBe("PAD");
});
