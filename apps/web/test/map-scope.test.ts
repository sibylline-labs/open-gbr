import { describe, expect, test } from "bun:test";
import type { LiveScope } from "@open-gbr/live-rail";
import { GREAT_BRITAIN, scopeFor, type Bounds } from "../src/lib/map-scope.ts";

const around = (lon: number, lat: number, across: number, up: number): Bounds => ({
  west: lon - across / 2, east: lon + across / 2, south: lat - up / 2, north: lat + up / 2,
});

describe("the part of the country the map asks for", () => {
  // admits: algorithmic: every new box costs a new picture, and one that is too small leaves the edge of the map empty.
  test("holds its box while the map moves inside it, and changes when it leaves, zooms far in or shows most of Britain", () => {
    const reading = scopeFor(around(-0.97, 51.46, 0.9, 0.5), GREAT_BRITAIN);
    expect(reading).toEqual({ kind: "bbox", west: -2, south: 51, east: 0, north: 52 });
    expect(scopeFor(around(-0.6, 51.5, 0.9, 0.5), reading)).toBe(reading);
    const london = scopeFor(around(-0.1, 51.5, 0.9, 0.5), reading);
    expect(london).toEqual({ kind: "bbox", west: -1, south: 51, east: 0.5, north: 52 });
    const south = scopeFor(around(-1, 52, 6, 3.5), london);
    expect(scopeFor(around(-0.1, 51.5, 0.9, 0.5), south)).toEqual(london);
    expect(scopeFor(around(-3, 54.5, 20, 10), london)).toBe(GREAT_BRITAIN);
  });

  // admits: algorithmic: most of a coastal view is sea, which no box covers, and that must not make it ask again each second.
  test("is content on a coast, and keeps what it has out at sea", () => {
    let scope: LiveScope = scopeFor(around(-5.5, 50.1, 6, 2), GREAT_BRITAIN);
    expect(scope).toMatchObject({ kind: "bbox", west: -8.5, south: 49.5 });
    expect(scopeFor(around(-5.5, 50.1, 6, 2), scope)).toBe(scope);
    scope = scopeFor(around(-15, 47, 2, 1), scope);
    expect(scope).toMatchObject({ kind: "bbox", west: -8.5 });
  });
});
