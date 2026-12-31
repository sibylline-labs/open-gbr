import { beforeEach, describe, expect, test } from "bun:test";
import type { DayTrip } from "@open-gbr/rail-core";
import { buildReference, createLiveRail, indexTimetable, type LiveRail } from "../src/index.ts";

const T0 = Date.UTC(2027, 0, 12, 9, 0, 0);
const MIN = 60_000;
const DATE = "2027-01-12";

const reference = buildReference({
  corpus: { TIPLOCDATA: [
    { STANOX: "73000", TIPLOC: "PADTON", "3ALPHA": "PAD", NLCDESC: "PADDINGTON" },
    { STANOX: "74000", TIPLOC: "SLOUGH", "3ALPHA": "SLO", NLCDESC: "SLOUGH" },
    { STANOX: "74237", TIPLOC: "RDNGSTN", "3ALPHA": "RDG", NLCDESC: "READING" },
    // A yard with the same code, which TRUST never reports at.
    { TIPLOC: "PADYARD", "3ALPHA": "PAD", NLCDESC: "PADDINGTON YARD" },
  ] },
  smart: { BERTHDATA: [{ TD: "D3", FROMBERTH: "0001", TOBERTH: "0003", STANOX: "73000", EVENT: "D" }] },
});

const call = (crs: string, minute: number, wait = 0) => ({ crs, arrives: minute, departs: minute + wait, canBoard: true, canAlight: true });
const trip = (uid: string, ...calls: DayTrip["calls"][number][]): DayTrip => ({ uid, toc: "GW", calls });
/** Paddington 09:00, Slough 09:14, Reading 09:30. */
const up = trip("C11111", call("PAD", 540), call("SLO", 554, 1), call("RDG", 570));
const day = (...trips: DayTrip[]) => indexTimetable(DATE, new Map(trips.map((each) => [each.uid, each])));

let rail: LiveRail;
beforeEach(() => {
  rail = createLiveRail({ mode: "live", reference });
});

const trust = (msg_type: string, trainId: string, body: object, sentAt = T0) =>
  rail.ingest({ feed: "trust", receivedAt: sentAt, payload: [{ header: { msg_type, msg_queue_timestamp: String(sentAt) }, body: { train_id: trainId, ...body } }] });
const departs = (trainId: string, stanox: string, planned: number, late: number) =>
  trust("0003", trainId, {
    event_type: "DEPARTURE", loc_stanox: stanox, actual_timestamp: String(planned + late * MIN), planned_timestamp: String(planned),
    timetable_variation: String(late), variation_status: late > 0 ? "LATE" : "ON TIME", train_terminated: "false",
  });
const shown = (headcode: string) => rail.train(rail.trainsByHeadcode(headcode)[0] ?? "");

describe("a train the published timetable knows", () => {
  // admits: integration: with no Darwin and no VSTP the list read "Route not reported" and the dot jumped from station to station.
  test("takes its operator, ends and calls from its uid and run date", () => {
    rail.setTimetable([day(up)]);
    trust("0001", "731A23M512", { train_uid: "C11111", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" }, T0 - 60 * MIN);
    departs("731A23M512", "73000", T0, 0);
    const train = shown("1A23");
    expect(train).toMatchObject({ operator: "GW", origin: "London Paddington", destination: "Reading" });
    expect(train?.calls.map(({ crs }) => crs)).toEqual(["PAD", "SLO", "RDG"]);
    // Between two stations of its route, so the dot glides instead of jumping from one to the next.
    expect(train?.segment?.to).not.toBeNull();
  });

  // admits: integration: a timetable loaded after the first activation must still plan the trains already known.
  test("plans a train that was activated before the timetable loaded", () => {
    trust("0001", "731A23M512", { train_uid: "C11111", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" }, T0 - 60 * MIN);
    rail.setTimetable([day(up)]);
    departs("731A23M512", "73000", T0, 0);
    expect(shown("1A23")).toMatchObject({ operator: "GW", destination: "Reading" });
  });

  // admits: integration: Darwin knows formations and forecasts; a stale published route must never replace it.
  test("is not used once Darwin has the train", () => {
    rail.ingest({
      feed: "darwin", receivedAt: T0,
      payload: { properties: { PushPortSequence: { string: "1" } }, bytes: JSON.stringify({ ts: new Date(T0).toISOString(), uR: { schedule: {
        rid: "202701127654321", uid: "C11111", trainId: "1A23", ssd: DATE, toc: "XX",
        OR: { tpl: "PADTON", wtd: "09:00", ptd: "09:00" }, DT: { tpl: "RDNGSTN", wta: "09:40", pta: "09:40" },
      } } }) },
    });
    rail.setTimetable([day(up)]);
    trust("0001", "731A23M512", { train_uid: "C11111", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" });
    expect(shown("1A23")).toMatchObject({ operator: "XX" });
    expect(shown("1A23")?.calls.map(({ crs }) => crs)).toEqual(["PAD", "RDG"]);
  });
});

describe("a train that was running before the engine started", () => {
  // admits: integration: activation comes an hour or two before departure, so every deploy left running trains with no delay until they finished.
  test("shows its delay after its next report and finds its route by where it was booked to be", () => {
    rail.setTimetable([day(up)]);
    departs("731A23M512", "73000", T0, 4);
    const train = shown("1A23");
    expect(train?.minutesLate).toBe(4);
    expect(train).toMatchObject({ operator: "GW", origin: "London Paddington", destination: "Reading" });
  });

  // admits: algorithmic: several trains share a station and minute, so one report cannot choose and a second must.
  test("applies no route while two trips fit, and the one that fits both reports once a second narrows it", () => {
    const rival = trip("C22222", call("PAD", 540), call("SLO", 560, 1), call("RDG", 580));
    rail.setTimetable([day(up, rival)]);
    departs("731A23M512", "73000", T0, 0);
    expect(shown("1A23")?.operator).toBeNull();
    trust("0003", "731A23M512", {
      event_type: "ARRIVAL", loc_stanox: "74000", actual_timestamp: String(T0 + 14 * MIN), planned_timestamp: String(T0 + 14 * MIN),
      timetable_variation: "0", variation_status: "ON TIME", train_terminated: "false",
    });
    expect(shown("1A23")).toMatchObject({ operator: "GW", destination: "Reading" });
    expect(shown("1A23")?.calls.at(-1)?.crs).toBe("RDG");
  });

  // admits: boundary-io: the station code the timetable gives has to reach a place TRUST reports at, not its yard.
  test("reads a station code as the place TRUST reports at", () => {
    expect(reference.tiplocOfCrs("PAD")).toBe("PADTON");
  });
});
