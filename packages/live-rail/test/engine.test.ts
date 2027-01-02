import { beforeEach, describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import {
  applyDelta,
  buildReference,
  createLiveRail,
  createWireDecoder,
  createWireEncoder,
  LiveEnvelope,
  positionAt,
  scopeDelta,
  type LiveDelta,
  type LiveRail,
  type LiveScope,
  type SignalBit,
} from "../src/index.ts";

const T0 = Date.UTC(2027, 0, 12, 9, 0, 0);
const MIN = 60_000;
const RID = "202701127654321";

const signals: SignalBit[] = [
  { kind: "aspect", area: "D3", address: 0, bit: 2, signal: "SN5", berth: "0005" },
  { kind: "route", area: "D3", address: 1, bit: 0, from: "0005", to: "0007" },
];
const reference = buildReference({
  corpus: { TIPLOCDATA: [
    { STANOX: "73000", TIPLOC: "PADTON", "3ALPHA": "PAD", NLCDESC: "PADDINGTON" },
    { STANOX: "74000", TIPLOC: "SLOUGH", "3ALPHA": "SLO", NLCDESC: "SLOUGH" },
    { STANOX: "74237", TIPLOC: "RDNGSTN", "3ALPHA": "RDG", NLCDESC: "READING" },
    { STANOX: "54311", TIPLOC: "KNGX", "3ALPHA": "KGX", NLCDESC: "KINGS CROSS" },
  ] },
  smart: { BERTHDATA: [
    { TD: "D3", FROMBERTH: "0001", TOBERTH: "0003", STANOX: "73000", EVENT: "D" },
    { TD: "D6", FROMBERTH: "0201", TOBERTH: "0203", STANOX: "74000", EVENT: "C" },
    { TD: "Y9", FROMBERTH: "0001", TOBERTH: "0003", STANOX: "54311", EVENT: "D" },
  ] },
  signals,
  lateReasons: { "501": "a speed restriction" },
});

let rail: LiveRail;
beforeEach(() => {
  rail = createLiveRail({ mode: "live", reference });
});

const step = (area: string, from: string, to: string, descr: string, at: number): void => {
  rail.ingest({ feed: "td", receivedAt: at, payload: [{ CA_MSG: { time: String(at), area_id: area, from, to, descr } }] });
};
const put = (area: string, to: string, descr: string, at: number): void => {
  rail.ingest({ feed: "td", receivedAt: at, payload: [{ CC_MSG: { time: String(at), area_id: area, to, descr } }] });
};
const cancel = (area: string, from: string, descr: string, at: number): void => {
  rail.ingest({ feed: "td", receivedAt: at, payload: [{ CB_MSG: { time: String(at), area_id: area, from, descr } }] });
};
const bits = (address: string, data: string, at: number): void => {
  rail.ingest({ feed: "td", receivedAt: at, payload: [{ SF_MSG: { time: String(at), area_id: "D3", address, data } }] });
};
let sequence = 0;
const darwin = (uR: unknown, at: number): void => {
  const ts = new Date(at).toISOString();
  expect(rail.ingest({
    feed: "darwin",
    receivedAt: at,
    payload: { properties: { PushPortSequence: { string: String(sequence++) } }, bytes: JSON.stringify({ ts, uR }) },
  })).toEqual([]);
};
const schedule = (rid: string, trainId: string, from: string, to: string, extra: object = {}) => ({
  rid, uid: `C${rid.slice(-5)}`, trainId, ssd: "2027-01-12", toc: "GW",
  OR: { tpl: from, wtd: "09:00", ptd: "09:00", fid: "F1" },
  IP: { tpl: "SLOUGH", wta: "09:14", wtd: "09:15", pta: "09:14", ptd: "09:15", fid: "F1" },
  DT: { tpl: to, wta: "09:30", pta: "09:30", fid: "F1" },
  ...extra,
});

describe("headcode to train", () => {
  // admits: integration: losing a train at a boundary would break the follow view and its Delay Repay.
  test("a headcode crossing between describer areas stays one train with its Darwin id", () => {
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 - MIN);
    put("D3", "0001", "1A23", T0);
    step("D3", "0001", "0003", "1A23", T0 + MIN);
    put("D6", "Q003", "1A23", T0 + MIN + 1000);
    expect(rail.train(RID)?.berths).toEqual([{ area: "D6", berth: "Q003" }, { area: "D3", berth: "0003" }]);
    cancel("D3", "0003", "1A23", T0 + 2 * MIN);
    step("D6", "Q003", "0201", "1A23", T0 + 2 * MIN);
    expect(rail.train(RID)?.berths).toEqual([{ area: "D6", berth: "0201" }]);
    expect(rail.trainsByHeadcode("1A23")).toEqual([RID]);
    expect(rail.schematic("D3").links).toEqual([{ berth: "0003", area: "D6", toBerth: "Q003", direction: "out", x: 2, y: 0 }]);
  });

  // admits: integration: with no schedule yet, describers are the only evidence of the train.
  test("an unscheduled headcode is followed across a boundary, then takes the schedule when it arrives", () => {
    put("D3", "0001", "1A23", T0);
    cancel("D3", "0001", "1A23", T0 + MIN);
    put("D6", "0201", "1A23", T0 + MIN + 2000);
    const [unscheduled] = rail.trainsByHeadcode("1A23");
    expect(rail.trainsByHeadcode("1A23")).toHaveLength(1);
    expect(rail.train(unscheduled!)).toMatchObject({ rid: null, berths: [{ area: "D6", berth: "0201" }] });
    rail.drain(T0 + MIN + 3000);
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 + 2 * MIN);
    step("D6", "0201", "0203", "1A23", T0 + 3 * MIN);
    expect(rail.trainsByHeadcode("1A23")).toEqual([RID]);
    const delta = rail.drain(T0 + 3 * MIN);
    expect(delta.gone).toEqual([unscheduled!]);
    expect(delta.berths.find(({ berth }) => berth === "0203")?.trainId).toBe(RID);
  });

  // admits: integration: headcodes repeat nationally, and a wrong match shows a passenger someone else's train.
  test("a shared headcode is matched by where the train calls, and left unmatched when that cannot decide", () => {
    const other = "202701127000001";
    darwin({ schedule: [schedule(RID, "1A23", "PADTON", "RDNGSTN"), schedule(other, "1A23", "KNGX", "KNGX")] }, T0 - MIN);
    put("D3", "0001", "1A23", T0);
    put("Y9", "0001", "1A23", T0);
    expect(rail.train(RID)?.berths).toEqual([{ area: "D3", berth: "0001" }]);
    expect(rail.train(other)?.berths).toEqual([{ area: "Y9", berth: "0001" }]);
    put("D6", "0201", "1A23", T0 + 30 * MIN);
    const strangers = rail.trainsByHeadcode("1A23").filter((id) => id !== RID && id !== other);
    expect(strangers).toHaveLength(1);
    expect(rail.train(strangers[0]!)?.rid).toBeNull();
  });

  // admits: integration: two trains with one headcode in neighbouring areas were mixed up at the hand-over, or split into a third.
  test("two trains sharing a headcode stay apart where one area hands over to the next", () => {
    const other = "202701127000001";
    // The first passes Slough on its way up, so its route goes on into D6. The second has been through already.
    darwin({ schedule: [schedule(RID, "1A23", "PADTON", "RDNGSTN"), schedule(other, "1A23", "SLOUGH", "KNGX", { IP: undefined })] }, T0 - MIN);
    put("D3", "0001", "1A23", T0);
    put("Y9", "0001", "1A23", T0);
    put("D6", "0201", "1A23", T0 + MIN);
    expect(rail.train(RID)?.berths).toEqual([{ area: "D6", berth: "0201" }, { area: "D3", berth: "0001" }]);
    expect(rail.train(other)?.berths).toEqual([{ area: "Y9", berth: "0001" }]);
    expect(rail.trainsByHeadcode("1A23").toSorted()).toEqual([other, RID].toSorted());
  });

  // admits: integration: TRUST and Darwin name one run differently and arrive in either order.
  test("TRUST and Darwin records of one run join, whichever comes first", () => {
    const trust = (msg_type: string, body: object, at: number) =>
      rail.ingest({ feed: "trust", receivedAt: at, payload: [{ header: { msg_type, msg_queue_timestamp: String(at) }, body }] });
    trust("0001", { train_id: "731A23M512", train_uid: "C54321", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" }, T0 - 60 * MIN);
    expect(rail.trainsByHeadcode("1A23")).toEqual(["trust:731A23M512"]);
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 - 50 * MIN);
    expect(rail.trainsByHeadcode("1A23")).toEqual([RID]);
    trust("0003", {
      train_id: "731A23M512", event_type: "DEPARTURE", loc_stanox: "73000", actual_timestamp: String(T0 + 6 * MIN),
      planned_timestamp: String(T0), timetable_variation: "6", variation_status: "LATE", train_terminated: "false",
    }, T0 + 6 * MIN);
    expect(rail.train(RID)?.minutesLate).toBe(6);
    trust("0002", { train_id: "731A23M512", canx_type: "EN ROUTE" }, T0 + 7 * MIN);
    expect(rail.train(RID)?.status).toBe("cancelled");
    trust("0005", { train_id: "731A23M512" }, T0 + 8 * MIN);
    expect(rail.train(RID)?.status).toBe("running");
  });

  // admits: algorithmic: late or misdated messages must not leave ghost trains or freeze a berth.
  test("late steps leave no ghost, and a stamp a day ahead does not lock its berth", () => {
    put("D3", "0001", "1A23", T0);
    step("D3", "0003", "0005", "1A23", T0 + 2 * MIN);
    step("D3", "0001", "0003", "1A23", T0 + MIN);
    expect([...rail.state.berths.keys()]).toEqual(["D3:0005"]);
    const day = 24 * 60 * MIN;
    rail.ingest({ feed: "td", receivedAt: T0 + 3 * MIN, payload: [{ CC_MSG: { time: String(T0 + 3 * MIN + day), area_id: "D3", to: "0009", descr: "SHUT" } }] });
    cancel("D3", "0009", "SHUT", T0 + 4 * MIN);
    expect(rail.state.berths.has("D3:0009")).toBe(false);
  });
});

describe("what a passenger is told", () => {
  // admits: integration: delay, reason, coaches and position all come from different messages.
  test("lateness, reason, coaches and position follow the forecasts", () => {
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 - MIN);
    darwin({
      scheduleFormations: { rid: RID, formation: { fid: "F1", coaches: { coach: [{ coachNumber: "A", coachClass: "First" }, { coachNumber: "B" }] } } },
      formationLoading: { fid: "F1", rid: RID, tpl: "SLOUGH", wta: "09:14", wtd: "09:15", loading: { coachNumber: "A", "": "80" } },
      TS: {
        rid: RID, LateReason: "501",
        Location: [
          { tpl: "PADTON", wtd: "09:00", dep: { at: "09:04" }, plat: "4" },
          { tpl: "SLOUGH", wta: "09:14", wtd: "09:15", arr: { et: "09:34" }, dep: { et: "09:35" } },
          { tpl: "RDNGSTN", wta: "09:30", arr: { et: "09:50" } },
        ],
      },
    }, T0 + 4 * MIN);
    const train = rail.train(RID)!;
    expect(train).toMatchObject({
      minutesLate: 20, reason: "a speed restriction", origin: "London Paddington", destination: "Reading",
      formation: [{ coach: "A", travelClass: "First", toilet: null }, { coach: "B", travelClass: null, toilet: null }],
    });
    expect(train.calls[1]).toMatchObject({ crs: "SLO", loading: [{ coach: "A", percent: 80 }] });
    expect(train.calls[2]?.arrival).toEqual({ scheduled: T0 + 30 * MIN, expected: T0 + 50 * MIN, isActual: false, minutesLate: 20 });
    expect(train.segment).toMatchObject({ from: { crs: "PAD", at: T0 + 4 * MIN }, to: { crs: "SLO", at: T0 + 34 * MIN } });
    const halfway = positionAt(train.segment!, T0 + 19 * MIN);
    expect(halfway.lon).toBeCloseTo((-0.1762 + -0.5915) / 2, 6);

    // A new schedule keeps the forecasts, and figures measured on another formation are not shown.
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN", { IP: { tpl: "SLOUGH", wta: "09:14", wtd: "09:15", pta: "09:14", ptd: "09:15", fid: "F2" } }) }, T0 + 5 * MIN);
    expect(rail.train(RID)).toMatchObject({ minutesLate: 20 });
    expect(rail.train(RID)?.calls[1]?.loading).toBeNull();
  });

  // admits: integration: a message is withdrawn by leaving a station off the next copy of its list.
  test("a station message is replaced whole and disappears with its last station", () => {
    const OW = { id: "7", cat: "Train", sev: "1", Station: [{ crs: "PAD" }, { crs: "SLO" }], Msg: "Delays" };
    darwin({ OW }, T0);
    darwin({ OW: { ...OW, Station: { crs: "PAD" } } }, T0 + 1000);
    expect([rail.stationMessages("PAD").length, rail.stationMessages("SLO").length]).toEqual([1, 0]);
    darwin({ OW: { id: "7", cat: "Train", sev: "1", Msg: "Delays" } }, T0 + 2000);
    expect(rail.stationMessages("PAD")).toEqual([]);
  });

  // admits: algorithmic: "what is it stuck behind" must look the right way and own up at junctions.
  test("the train or possession in front is found along the learned line", () => {
    for (const [a, b] of [["0001", "0003"], ["0003", "0005"], ["0005", "0007"], ["0007", "0009"], ["0007", "0011"]]) {
      step("D3", a!, b!, "9Z99", T0 - 60 * MIN);
    }
    cancel("D3", "0009", "9Z99", T0 - 59 * MIN);
    cancel("D3", "0011", "9Z99", T0 - 59 * MIN);
    put("D3", "0001", "1A23", T0);
    step("D3", "0001", "0003", "1A23", T0 + MIN);
    step("D3", "0003", "0005", "1A23", T0 + 2 * MIN);
    bits("00", "00", T0 + 2 * MIN);
    const [id] = rail.trainsByHeadcode("1A23");
    expect(rail.train(id!)).toMatchObject({ ahead: null, signal: { signal: "SN5", state: "danger" } });
    put("D3", "0011", "-T3-", T0 + 2 * MIN);
    expect(rail.train(id!)?.ahead).toEqual({
      area: "D3", berth: "0011", description: "-T3-", kind: "possession", trainId: null, berthsAway: 2, isOnlyRoute: false,
    });
    put("D3", "0007", "2B11", T0 + 2 * MIN);
    expect(rail.train(id!)?.ahead).toMatchObject({ berth: "0007", description: "2B11", berthsAway: 1, isOnlyRoute: true });
    bits("00", "04", T0 + 3 * MIN);
    expect(rail.train(id!)?.signal?.state).toBe("clear");
  });
});

describe("snapshots and deltas", () => {
  const scopes: LiveScope[] = [
    { kind: "gb" },
    { kind: "area", area: "D3" },
    { kind: "area", area: "D6" },
    { kind: "bbox", west: -0.3, south: 51.4, east: 0, north: 51.6 },
    { kind: "train", id: RID },
  ];

  // admits: integration: a client that drifts from the server shows trains that are not there.
  test("a snapshot plus every delta equals a fresh snapshot, in every scope", () => {
    const decode = Schema.decodeUnknownSync(LiveEnvelope);
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 - MIN);
    put("D3", "0001", "1A23", T0);
    rail.drain(T0);
    const held = scopes.map((scope) => rail.snapshot(T0, scope));
    const beats = [
      () => step("D3", "0001", "0003", "1A23", T0 + MIN),
      () => { put("D6", "0201", "1A23", T0 + 2 * MIN); bits("00", "0401", T0 + 2 * MIN); },
      () => { cancel("D3", "0003", "1A23", T0 + 3 * MIN); put("D3", "0007", "SHUT", T0 + 3 * MIN); },
      () => darwin({ TS: { rid: RID, Location: [{ tpl: "SLOUGH", wta: "09:14", wtd: "09:15", arr: { at: "09:16" }, dep: { at: "09:17" } }] } }, T0 + 17 * MIN),
      () => cancel("D6", "0201", "1A23", T0 + 18 * MIN),
      () => darwin({ TS: { rid: RID, Location: [{ tpl: "RDNGSTN", wta: "09:30", arr: { at: "09:32" } }] } }, T0 + 32 * MIN),
    ];
    beats.forEach((happen, i) => {
      happen();
      const now = T0 + (i + 1) * MIN + 32 * MIN;
      const delta = rail.drain(now);
      scopes.forEach((scope, k) => {
        const sent = decode(JSON.parse(JSON.stringify(scopeDelta(delta, scope))));
        if (sent.kind !== "delta") throw new Error("not a delta");
        held[k] = applyDelta(held[k]!, sent)!;
        expect(held[k]).toEqual(rail.snapshot(now, scope));
      });
    });
    expect(held[0]!.trains).toEqual([]);
    expect(held[1]!.berths.map(({ description }) => description)).toEqual(["SHUT"]);
    expect(held[1]!.signals).toEqual([{ area: "D3", signal: "SN5", berth: "0005", state: "clear" }]);
    expect(held[1]!.routes).toEqual([{ area: "D3", from: "0005", to: "0007", isSet: true }]);
  });

  // admits: algorithmic: what a view is sent has to follow what it shows, or a quiet corner costs as much as the whole country.
  test("a view is told only about trains it had or gets, and a map only when a train would be drawn differently", () => {
    const west: LiveScope = { kind: "bbox", west: -3, south: 51, east: -0.4, north: 52 };
    const east: LiveScope = { kind: "bbox", west: 0, south: 52, east: 1, north: 53 };
    const cut = (scope: LiveScope, delta = rail.drain(T0)) => {
      const { trains, gone } = scopeDelta(delta, scope);
      return { trains: trains.map(({ headcode }) => headcode), gone: gone.length };
    };
    put("D3", "0001", "1A23", T0);
    const entered = rail.drain(T0);
    expect([cut({ kind: "gb" }, entered), cut(west, entered), cut(east, entered)]).toEqual([
      { trains: ["1A23"], gone: 0 }, { trains: [], gone: 0 }, { trains: [], gone: 0 },
    ]);
    // The next berth is not at a station, so the train stays where it is drawn.
    step("D3", "0001", "0005", "1A23", T0 + MIN);
    const stepped = rail.drain(T0 + MIN);
    expect([cut({ kind: "gb" }, stepped), cut({ kind: "area", area: "D3" }, stepped)]).toEqual([
      { trains: [], gone: 0 }, { trains: ["1A23"], gone: 0 },
    ]);
    cancel("D3", "0005", "1A23", T0 + 2 * MIN);
    put("D6", "0203", "1A23", T0 + 2 * MIN);
    const moved = rail.drain(T0 + 2 * MIN);
    expect([cut(west, moved), cut({ kind: "area", area: "D3" }, moved), cut(east, moved)]).toEqual([
      { trains: ["1A23"], gone: 0 }, { trains: [], gone: 1 }, { trains: [], gone: 0 },
    ]);
  });

  // admits: algorithmic: a gap in deltas must force a resync, and a repeat must not.
  test("a missed delta is refused and a repeated one changes nothing", () => {
    const start = rail.snapshot(T0);
    const [first, second] = [T0 + 1000, T0 + 2000].map((now) => scopeDelta(rail.drain(now), { kind: "gb" })) as [LiveDelta, LiveDelta];
    expect(applyDelta(start, second)).toBeNull();
    const moved = applyDelta(start, first)!;
    expect(applyDelta(moved, first)).toBe(moved);
  });

  // admits: algorithmic: duplicate, gapped, or corrupted compact indices must never mutate decoder tables or emit partial coordinates.
  test("compact wire decoder fails closed on bad indices and leaves tables untouched on repeats or gaps", () => {
    darwin({ schedule: schedule(RID, "1A23", "PADTON", "RDNGSTN") }, T0 - MIN);
    put("D3", "0001", "1A23", T0);
    rail.drain(T0);
    const encoder = createWireEncoder();
    const decoder = createWireDecoder();
    const start = decoder.apply(null, encoder.snapshot(rail.snapshot(T0)));
    expect(start?.trains).toHaveLength(1);

    step("D3", "0001", "0003", "1A23", T0 + MIN);
    const first = encoder.delta(scopeDelta(rail.drain(T0 + MIN), { kind: "gb" }));
    const moved = decoder.apply(start, first)!;
    // Repeat delta must not double-append its places/names.
    expect(decoder.apply(moved, first)).toBe(moved);

    // Gap delta with a new place must be rejected before mutating tables.
    const gapped = {
      ...first,
      base: moved.seq + 5,
      seq: moved.seq + 6,
      places: [["BADTPL", "BAD", "Bad", 51, -1] as const],
    };
    expect(decoder.apply(moved, gapped)).toBeNull();

    // Out-of-range place and name indices must fail closed without mutating tables.
    const badPlace = {
      ...first,
      base: moved.seq,
      seq: moved.seq + 1,
      places: [["NEWPLC", "NEW", "New Place", 51.5, -0.5] as const],
      trains: [{ id: "bad", headcode: "1Z99", berths: [], segment: { from: [999, T0] as const } }],
    };
    expect(decoder.apply(moved, badPlace)).toBeNull();
    const badName = {
      ...first,
      base: moved.seq,
      seq: moved.seq + 1,
      names: ["Ghost Station"],
      trains: [{ id: "bad", headcode: "1Z99", berths: [], origin: 999 }],
    };
    expect(decoder.apply(moved, badName)).toBeNull();

    // A place whose coordinates or name change for the same tiploc gets a new dictionary index.
    const nextDelta = {
      ...scopeDelta(rail.drain(T0 + 2 * MIN), { kind: "gb" }),
      trains: moved.trains.map((train) => ({
        ...train,
        segment: {
          from: { ...train.segment!.from, name: "London Paddington Updated", lat: 51.5155 },
          to: train.segment!.to,
        },
      })),
    };
    const refreshed = encoder.delta(nextDelta);
    expect(refreshed.places).toEqual([["PADTON", "PAD", "London Paddington Updated", 51.5155, -0.1762]]);
    const afterRefresh = decoder.apply(moved, refreshed);
    expect(afterRefresh?.trains[0]?.segment?.from).toMatchObject({ name: "London Paddington Updated", lat: 51.5155 });
  });
});

const at = (id: string) => rail.train(id)?.segment?.from;
const trust = (msg_type: string, body: object, sentAt: number) =>
  rail.ingest({ feed: "trust", receivedAt: sentAt, payload: [{ header: { msg_type, msg_queue_timestamp: String(sentAt) }, body: { train_id: "731A23M512", ...body } }] });
const passes = (loc_stanox: string, time: number, sentAt = time) =>
  trust("0003", {
    event_type: "DEPARTURE", loc_stanox, actual_timestamp: String(time), planned_timestamp: String(time),
    timetable_variation: "0", variation_status: "ON TIME", train_terminated: "false",
  }, sentAt);
const stop = (tiploc_id: string, times: object) => ({ ...times, location: { tiploc: { tiploc_id } } });
const junction = { STANOX: "73105", TIPLOC: "LDBRKJ", "3ALPHA": " ", NLCDESC: "LADBROKE GROVE JN" };
const files = {
  corpus: { TIPLOCDATA: [
    { STANOX: "73000", TIPLOC: "PADTON", "3ALPHA": "PAD", NLCDESC: "PADDINGTON" },
    junction,
    { STANOX: "74000", TIPLOC: "SLOUGH", "3ALPHA": "SLO", NLCDESC: "SLOUGH" },
  ] },
  smart: { BERTHDATA: [
    { TD: "D3", FROMBERTH: "0001", TOBERTH: "0003", STANOX: "73000", EVENT: "D" },
    { TD: "D3", FROMBERTH: "0201", TOBERTH: "0203", STANOX: "74000", EVENT: "C" },
  ] },
};

describe("where a train without a timetable is", () => {
  // admits: algorithmic: junctions have no coordinates and TRUST runs behind the describers, so a train would blink out or jump back.
  test("it stays at the last station reported, past a junction and through late reports", () => {
    rail = createLiveRail({ mode: "live", reference: buildReference(files) });
    trust("0001", { train_uid: "C54321", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" }, T0 - 60 * MIN);
    put("D3", "0001", "1A23", T0);
    const [id] = rail.trainsByHeadcode("1A23");
    step("D3", "0001", "0005", "1A23", T0 + MIN);
    passes("73105", T0 + 3 * MIN);
    expect(at(id!)).toMatchObject({ crs: "PAD", at: T0 });
    step("D3", "0005", "0203", "1A23", T0 + 15 * MIN);
    passes("73000", T0 + 4 * MIN, T0 + 16 * MIN);
    step("D3", "0203", "0301", "1A23", T0 + 17 * MIN);
    expect(at(id!)).toMatchObject({ crs: "SLO", at: T0 + 15 * MIN });
  });

  // admits: integration: the reference files arrive after the trains when their first download fails.
  test("a reference that comes late places the trains already running, and every view hears of it", () => {
    rail = createLiveRail({ mode: "live" });
    put("D3", "0001", "1A23", T0);
    rail.drain(T0);
    const [id] = rail.trainsByHeadcode("1A23");
    expect(at(id!)).toBeUndefined();
    rail.setReference(buildReference(files));
    expect(scopeDelta(rail.drain(T0 + MIN), { kind: "gb" }).trains).toMatchObject([{ id, segment: { from: { crs: "PAD", at: T0 } } }]);
  });

  // admits: integration: the schedule, its activation and its movements come from two feeds in any order, and only together place the train.
  test("a short-notice train takes its route from VSTP, and moves on as TRUST reports it", () => {
    rail = createLiveRail({ mode: "live", reference: buildReference(files) });
    const activate = () => trust("0001", { train_uid: "54321", origin_dep_timestamp: String(T0), sched_origin_stanox: "73000" }, T0 - 60 * MIN);
    const plan = () => rail.ingest({ feed: "vstp", receivedAt: T0 - 90 * MIN, payload: { VSTPCIFMsgV1: { schedule: {
      transaction_type: "Create", CIF_train_uid: " 54321", CIF_stp_indicator: "N",
      schedule_start_date: "2027-01-12", schedule_end_date: "2027-01-12", schedule_days_runs: "0100000",
      schedule_segment: [{ atoc_code: "GW", CIF_train_category: "XX", schedule_location: [
        stop("PADTON", { scheduled_departure_time: "090000", public_departure_time: "090000" }),
        stop("LDBRKJ", { scheduled_pass_time: "090300" }),
        stop("SLOUGH", { scheduled_arrival_time: "091500", public_arrival_time: "091500" }),
      ] }],
    } } } });
    for (const order of [[plan, activate], [activate, plan]]) {
      rail = createLiveRail({ mode: "live", reference: buildReference(files) });
      expect(order.flatMap((happen) => happen())).toEqual([]);
      const id = "trust:731A23M512";
      passes("73000", T0 + 2 * MIN);
      expect(rail.train(id)).toMatchObject({
        operator: "GW", isPassenger: true, destination: "Slough", minutesLate: 2,
        segment: { from: { crs: "PAD", at: T0 + 2 * MIN }, to: { crs: "SLO", at: T0 + 17 * MIN } },
      });
      passes("73105", T0 + 6 * MIN);
      expect(rail.train(id)).toMatchObject({ minutesLate: 3, segment: { from: { crs: "PAD" }, to: { crs: "SLO", at: T0 + 18 * MIN } } });
    }
    expect(rail.health(T0).feedsStale).not.toContain("vstp");
  });
});
