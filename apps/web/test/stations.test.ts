import { expect, test } from "bun:test";
import { matchOptions } from "../src/lib/sibylline-match.ts";
import { localiseStationName, stationAndCityOptions, stationOptions } from "../src/lib/stations.ts";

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

// admits: algorithmic: a city is placed among 2,632 sorted stations and must still come first when its name is typed in either language.
test("a city stands above its stations, and its name finds it first", () => {
  const options = stationAndCityOptions("en-GB");
  expect(options.slice(0, 3).map(({ value }) => value)).toEqual(["GRP:LONDON", "PAD", "EUS"]);
  expect(options.length).toBe(stationOptions("en-GB").length + 15);
  const first = (query: string) => matchOptions(options, query)[0]?.value;
  for (const city of ["London", "Manchester", "Birmingham", "Glasgow", "Bristol", "Cardiff", "Edinburgh", "Liverpool", "Exeter", "Wakefield", "Bradford", "Southend", "Wigan", "Reading", "Dorchester"]) {
    expect(first(city)).toBe(`GRP:${city.toUpperCase()}`);
  }
  expect(first("man")).toBe("MAN");
  expect(matchOptions(stationAndCityOptions("cy-GB"), "llundain")[0]).toMatchObject({ value: "GRP:LONDON", label: "Llundain", hint: "Unrhyw orsaf" });
});

// admits: algorithmic: live feeds emit English station text without CRS codes, so Welsh display must reverse-lookup exact names case-insensitively and leave unknown text untouched.
test("localiseStationName translates known station text in Welsh and leaves unknown text or English untouched", () => {
  expect(localiseStationName("Cardiff Central", "cy-GB")).toBe("Caerdydd Canolog");
  expect(localiseStationName("CARDIFF CENTRAL", "cy-GB")).toBe("Caerdydd Canolog");
  expect(localiseStationName("London Paddington", "cy-GB")).toBe("Llundain Paddington");
  expect(localiseStationName("Swansea", "cy-GB")).toBe("Abertawe");
  expect(localiseStationName("Newport (South Wales)", "cy-GB")).toBe("Casnewydd");
  expect(localiseStationName("Cardiff Central", "en-GB")).toBe("Cardiff Central");
  expect(localiseStationName("Swansea", "en-GB")).toBe("Swansea");
  expect(localiseStationName("Unknown Sidings", "cy-GB")).toBe("Unknown Sidings");
});
