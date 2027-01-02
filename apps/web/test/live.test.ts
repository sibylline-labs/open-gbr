import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FeedHealth, LiveSnapshot, LiveTrain } from "@open-gbr/live-rail";
import { CANCEL_REASONS, LATE_REASONS } from "../../../packages/live-rail/src/replay/network.ts";
import { getGbStation, pence } from "@open-gbr/rail-core";
import { mapGatewayDelayRepayPayload } from "../src/lib/corridors.ts";
import { drawnAt, feedStatus, pictureStatus } from "../src/lib/feed-status.ts";
import { liveView, parseLiveSearch } from "../src/lib/live-search.ts";
import { localiseDelayReason, lookupTrainsByStationTime, matchesFilter, refundsFor, stopsAhead, trainsNamed, type LiveCall } from "../src/lib/live-trains.ts";
import { createRailMap, metresBetween, placeTrain } from "../src/lib/rail-map.ts";
import type { Position } from "../src/lib/polyline.ts";

const readMap = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "../src/assets/map", name), "utf8"));
const railMap = createRailMap({ land: readMap("gb-land.json"), rail: readMap("gb-rail.json") });

const T0 = Date.UTC(2026, 11, 30, 12);
const placeOf = (crs: string): Position => {
  const { lon, lat } = getGbStation(crs)!;
  return [lon, lat];
};
const waypoint = (crs: string | null, [lon, lat]: Position, at: number) => ({ tiploc: crs ?? "NOWHERE", crs, name: crs, lon, lat, at });
const train = (over: Partial<LiveTrain>): LiveTrain => ({
  id: "202612308000001",
  headcode: "1S70",
  rid: "202612308000001",
  uid: null,
  runDate: null,
  operator: "GR",
  isPassenger: true,
  origin: "London King's Cross",
  destination: "Edinburgh",
  status: "running",
  minutesLate: 0,
  isDelayUnknown: false,
  reason: null,
  berths: [],
  segment: null,
  ...over,
});

describe("where a train is drawn", () => {
  const [berwick, edinburgh] = [placeOf("BWK"), placeOf("EDB")];
  const running = train({ segment: { from: waypoint("BWK", berwick, T0), to: waypoint("EDB", edinburgh, T0 + 40 * 60_000) } });

  // admits: algorithmic: a search over the station graph and a distance along the joined lines decide the place, in either direction of travel.
  test("runs along the track, at an even pace, both ways", () => {
    const start = placeTrain(running, T0, railMap)!;
    const end = placeTrain(running, T0 + 40 * 60_000, railMap)!;
    expect(metresBetween(start, berwick)).toBeLessThan(200);
    expect(metresBetween(end, edinburgh)).toBeLessThan(200);

    // Dunbar is on the line and 9 km north of the straight one.
    const dunbar = placeOf("DUN");
    const minutes = Array.from({ length: 401 }, (_, i) => placeTrain(running, T0 + i * 6_000, railMap)!);
    expect(Math.min(...minutes.map((place) => metresBetween(place, dunbar)))).toBeLessThan(200);
    const straight = Array.from({ length: 401 }, (_, i) => placeTrain(running, T0 + i * 6_000, null)!);
    expect(Math.min(...straight.map((place) => metresBetween(place, dunbar)))).toBeGreaterThan(5_000);

    const back = train({ segment: { from: waypoint("EDB", edinburgh, T0), to: waypoint("BWK", berwick, T0 + 40 * 60_000) } });
    expect(metresBetween(placeTrain(back, T0 + 10 * 60_000, railMap)!, placeTrain(running, T0 + 30 * 60_000, railMap)!)).toBeLessThan(1);
  });

  // admits: algorithmic: the search has to give up on a long way round, and a train that has not left or has arrived stays put.
  test("falls back to a straight line where no track joins two places, and waits at the ends", () => {
    const [ryde, portsmouth] = [placeOf("RYD"), placeOf("PMH")];
    const crossing = train({ segment: { from: waypoint("RYD", ryde, T0), to: waypoint("PMH", portsmouth, T0 + 60_000) } });
    const middle = placeTrain(crossing, T0 + 30_000, railMap)!;
    expect(middle[0]).toBeCloseTo((ryde[0] + portsmouth[0]) / 2, 6);
    expect(middle[1]).toBeCloseTo((ryde[1] + portsmouth[1]) / 2, 6);
    expect(placeTrain(running, T0 - 60_000, railMap)).toEqual(placeTrain(running, T0, railMap));
    expect(placeTrain(train({ segment: { from: waypoint("YRK", placeOf("YRK"), T0), to: null } }), T0, railMap)).toEqual(placeOf("YRK"));
    expect(placeTrain(train({}), T0, railMap)).toBeNull();
  });
});

describe("the address of the live page", () => {
  // admits: algorithmic: precedence between five parameters, where links made before the tabs must still open a board.
  test.each([
    ["", "board"],
    ["station=pad", "board"],
    ["station=PAD&to=CDF", "board"],
    ["area=y8", "signals"],
    ["train=1S70", "map"],
    ["view=signals&train=1S70", "signals"],
    ["view=board", "board"],
    ["view=nonsense&station=PAD", "board"],
    ["station=PAD&view=map", "map"],
  ])("/live?%s opens the %s tab", (query, view) => {
    expect(liveView(parseLiveSearch(Object.fromEntries(new URLSearchParams(query))))).toBe(view as ReturnType<typeof liveView>);
  });
});

describe("what may be said about the feed", () => {
  const common = { mode: "live" as const, sequenceGapCount: 0, areasStale: [], feedsStale: [] };
  const fresh: FeedHealth = { ...common, health: "fresh", lastFreshAt: T0 };
  const stale: FeedHealth = { ...common, health: "stale", reason: "sequence-gap", lastFreshAt: T0 };
  const off: FeedHealth = { ...common, health: "unavailable", reason: "disabled", lastFreshAt: null };

  // admits: algorithmic: the age is judged here as well as by the service, because a service that has died goes on claiming to be fresh.
  test("trusts neither an old claim to be fresh nor a simulated feed", () => {
    expect(feedStatus(fresh, T0 + 3_900)).toEqual({ isSimulated: false, state: "fresh", age: 3 });
    expect(feedStatus(fresh, T0 + 45_000).state).toBe("fresh");
    expect(feedStatus(fresh, T0 + 45_001).state).toBe("stale");
    expect(feedStatus(fresh, T0 + 300_001).state).toBe("unavailable");
    expect(feedStatus(stale, T0 + 1_000).state).toBe("stale");
    expect(feedStatus(off, T0).state).toBe("unavailable");
    expect(feedStatus({ ...off, reason: "connecting" }, T0).state).toBe("connecting");
    expect(feedStatus({ ...fresh, mode: "simulated" }, T0)).toEqual({ isSimulated: true, state: "fresh", age: 0 });
    expect(feedStatus({ ...stale, mode: "simulated" }, T0)).toEqual({ isSimulated: true, state: "stale", age: 0 });
    // Trains stop where they were last known to be.
    expect([3_000, 60_000, 600_000].map((ms) => drawnAt(fresh, T0 + ms) - T0)).toEqual([3_000, 0, 0]);
  });

  // admits: algorithmic: a picture can be missing, on its way or left over from before, and each has its own thing to say.
  test("says when nothing came, and marks invented trains even while it connects again", () => {
    const invented = { feed: { ...fresh, mode: "simulated" } } as LiveSnapshot;
    expect(pictureStatus({ link: "connecting", snapshot: null }, T0)).toEqual({ isSimulated: false, state: "connecting", age: null });
    expect(pictureStatus({ link: "connecting", snapshot: invented }, T0)).toEqual({ isSimulated: true, state: "connecting", age: null });
    expect(pictureStatus({ link: "lost", snapshot: null }, T0).state).toBe("unavailable");
    expect(pictureStatus({ link: "lost", snapshot: { feed: fresh } as LiveSnapshot }, T0 + 9_000)).toEqual({ isSimulated: false, state: "fresh", age: 9 });
  });
});

/** What each scheme pays on £149.51 now, and once it starts to pay. */
const refundsAt = (minutes: number, isReturn = false): unknown =>
  refundsFor(minutes, pence(14_951), isReturn).map(({ due, from }) => [due.refundPence, from.refundPence]);

const timeAt = (isActual: boolean) => ({ scheduled: T0, expected: T0, isActual, minutesLate: 0 });
const callAt = (crs: string, over: Partial<LiveCall>): LiveCall => ({
  tiploc: crs,
  crs,
  name: crs,
  isPublic: true,
  cancelled: false,
  platform: null,
  arrival: timeAt(false),
  departure: null,
  pass: null,
  loading: null,
  ...over,
});

describe("a chosen train", () => {
  // admits: algorithmic: an id names one train, but a headcode can name several, and guessing would show a passenger the wrong one.
  test("is found by id or headcode without guessing between two", () => {
    const [scotland, wales] = [train({}), train({ id: "td:C1:0001:1S70:1", rid: null })];
    const other = train({ id: "3", rid: "3", headcode: "1E23" });
    const all = [scotland, wales, other];
    expect(trainsNamed(all, "202612308000001")).toEqual([scotland]);
    expect(trainsNamed(all, "td:C1:0001:1S70:1")).toEqual([wales]);
    expect(trainsNamed(all, "1e23")).toEqual([other]);
    expect(trainsNamed(all, "1S70")).toEqual([scotland, wales]);
    expect(trainsNamed(all, "9Z99")).toEqual([]);
  });

  // admits: algorithmic: reports go missing, and a stop the train has passed or will skip is no place to change.
  test("offers only stops that are still ahead and still served", () => {
    const calls = [
      callAt("SLO", {}),
      callAt("RDG", { arrival: timeAt(true) }),
      callAt("DID", {}),
      callAt("CHI", { isPublic: false, arrival: null, pass: timeAt(true) }),
      callAt("SWI", { cancelled: true }),
      callAt("CPM", {}),
      callAt("BRI", {}),
    ];
    expect(stopsAhead({ calls }).map(({ crs }) => crs)).toEqual(["CPM", "BRI"]);
  });

  // admits: algorithmic: rounding and the start of each band differ by scheme, and a return pays both halves from two hours.
  test("pays back exact pence under each scheme, and says when it will start to", () => {
    expect(refundsAt(12)).toEqual([[0, 3_738], [0, 7_476]]);
    expect(refundsAt(19)).toEqual([[3_738, 3_738], [0, 7_476]]);
    expect(refundsAt(37)).toEqual([[7_476, 3_738], [7_476, 7_476]]);
    expect(refundsAt(120, true)).toEqual([[29_902, 3_738], [29_902, 7_476]]);
  });

  // admits: algorithmic: an activated origin service with no movement report has expectedDeparture: null and must render as scheduled rather than delayed.
  test("keeps unreported departure board services scheduled instead of marking them delayed", () => {
    const rows = mapGatewayDelayRepayPayload("dr15", {
      services: [
        { serviceId: "W76467", scheduledDeparture: "17:29", expectedDeparture: null, destination: "Reading", platform: "13", delay: null, cancelled: false },
        { serviceId: "Y02295", scheduledDeparture: "17:22", expectedDeparture: "17:26", destination: "Portsmouth Harbour", platform: "7", delay: { minutes: 4, basis: "arrival" }, cancelled: false },
        { serviceId: "W01265", scheduledDeparture: "17:33", expectedDeparture: "On time", destination: "Leeds", platform: "3", delay: { minutes: 0, basis: "arrival" }, cancelled: false },
        { serviceId: "Z99999", scheduledDeparture: "17:40", expectedDeparture: "Delayed", destination: "Bath Spa", platform: "1", delay: null, cancelled: false },
      ],
    });
    expect(rows?.map(({ serviceId, status, delayMinutes }) => [serviceId, status, delayMinutes])).toEqual([
      ["W76467", "scheduled", null],
      ["Y02295", "delayed", 4],
      ["W01265", "on-time", 0],
      ["Z99999", "delayed", null],
    ]);
  });

  // admits: algorithmic: passengers search by station and scheduled time rather than headcode, so matching must resolve by uid and filter within the time window.
  test("reverse-looks up a live train from a scheduled station departure and time", () => {
    const liveTrain = train({ id: "trust:771F25MS31", headcode: "1F25", uid: "Y02295", origin: "Cardiff Central", destination: "Portsmouth Harbour", minutesLate: 4 });
    const matches = lookupTrainsByStationTime({
      stationCrs: "BRI",
      direction: "departure",
      time: "17:22",
      trains: [liveTrain],
      departures: [
        { serviceId: "Y02295", operator: "Great Western Railway", operatorCode: "GW", origin: "Cardiff Central", destination: "Portsmouth Harbour", platform: "7", scheduledDeparture: "17:22", expectedDeparture: "17:26", cancelled: false, delay: { minutes: 4, basis: "arrival" } },
        { serviceId: "W01586", operator: "CrossCountry", operatorCode: "XC", origin: "Edinburgh", destination: "Plymouth", platform: "10", scheduledDeparture: "18:45", expectedDeparture: "On time", cancelled: false, delay: { minutes: 0, basis: "arrival" } },
      ],
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.train?.id).toBe("trust:771F25MS31");
    expect(matches[0]?.headcode).toBe("1F25");
  });

  // admits: algorithmic: Welsh search terms must match live trains whose feed payload only supplies English station names.
  test("matchesFilter matches Welsh station names when searching in cy-GB", () => {
    const gw = train({ id: "trust:gw", headcode: "1L07", origin: "London Paddington", destination: "Cardiff Central" });
    expect(matchesFilter(gw, { operator: null, band: null, text: "Caerdydd" }, "cy-GB")).toBe(true);
    expect(matchesFilter(gw, { operator: null, band: null, text: "Caerdydd" }, "en-GB")).toBe(false);
    expect(matchesFilter(gw, { operator: null, band: null, text: "Cardiff" }, "cy-GB")).toBe(true);
  });

  // admits: contract: every replay delay/cancel reason must have a Welsh translation while unknown external feed text passes through verbatim.
  test("localiseDelayReason translates known replay reasons in cy-GB and keeps unknown text verbatim", () => {
    for (const english of [...Object.values(LATE_REASONS), ...Object.values(CANCEL_REASONS)]) {
      expect(localiseDelayReason(english, "en-GB")).toBe(english);
      const welsh = localiseDelayReason(english, "cy-GB");
      expect(welsh).not.toBe(english);
      expect(localiseDelayReason(`${english}.`, "cy-GB")).toBe(welsh);
    }
    const unknown = "A bespoke live feed disruption message";
    expect(localiseDelayReason(unknown, "cy-GB")).toBe(unknown);
  });
});
