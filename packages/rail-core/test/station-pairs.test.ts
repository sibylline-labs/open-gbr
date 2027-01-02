import { expect, test } from "bun:test";
import { mergeStationPairs, rankStationPairs, stationsOf, type PairedJourney } from "../src/index.ts";

const ride = (trains: string, departure: number, arrival: number, pence: number | null, changes = 0): PairedJourney => ({ trains, departure, arrival, changes, pence });
const names = (lists: readonly (readonly PairedJourney[])[], limit = 5) => mergeStationPairs(lists, limit).map(({ trains }) => trains);

const pairs = (from: string, to: string) => rankStationPairs(stationsOf(from), stationsOf(to)).map((pair) => `${pair.from}-${pair.to}`);

// admits: algorithmic: a journey stays only on the balance of four measures, and time alone would hide every cheaper station.
test("keeps the cheap slow train beside the quick dear one, and drops the one that is worse on every count", () => {
  const euston = [ride("E1", 600, 680, 6000), ride("E2", 640, 720, 6000)];
  const marylebone = [ride("M1", 605, 720, 3800), ride("M2", 610, 730, 6100), ride("M3", 612, 735, null)];
  expect(names([euston, marylebone])).toEqual(["E1", "M1", "E2"]);
});

// admits: algorithmic: one train that serves two stations of a city is found once for each.
test("shows a train once, for the principal station", () => {
  const merged = mergeStationPairs([[ride("A", 600, 700, 2000)], [ride("A", 600, 690, 1900)]], 5);
  expect(merged).toEqual([ride("A", 600, 700, 2000)]);
});

// admits: algorithmic: "later trains" searches again from the last one shown, so a train missing before it would never be seen.
test("stops where the first list that was cut short does, and drops no train for one it does not show", () => {
  const often = [ride("O1", 600, 800, 2000), ride("O2", 610, 810, 2000)];
  const seldom = [ride("S1", 605, 900, 1000), ride("S2", 700, 790, 1000)];
  // S2 beats both O1 and O2, but leaves after the last O that was read.
  expect(names([often, seldom], 2)).toEqual(["O1", "S1"]);
  expect(names([often, seldom], 3)).toEqual(["S2"]);
});

// admits: algorithmic: the shortcut of ranking one side at a time has to find the same mainline terminals as comparing them all.
test("ranks the modelled pairs without comparing every one", () => {
  expect(pairs("GRP:LONDON", "GRP:BIRMINGHAM")).toContain("EUS-BHM");
  expect(pairs("GRP:LONDON", "GRP:MANCHESTER")[0]).toBe("EUS-MAN");
  expect(pairs("GRP:BRISTOL", "GRP:LONDON").some((pair) => pair.endsWith("-PAD"))).toBe(true);
  expect(pairs("GRP:LONDON", "GRP:BIRMINGHAM").length).toBeLessThanOrEqual(4);
});
