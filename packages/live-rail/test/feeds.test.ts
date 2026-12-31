import { describe, expect, test } from "bun:test";
import { decodeDarwin } from "../src/feeds/darwin.ts";
import { decodeTd, describeBerthText } from "../src/feeds/td.ts";
import { decodeTrust } from "../src/feeds/trust.ts";
import { callsOn, decodeVstp, runsOn } from "../src/feeds/vstp.ts";
import { buildReference } from "../src/reference.ts";
import { clockNear, clockOn, ukDate, ukWallToEpoch } from "../src/time.ts";

const utc = (iso: string): number => Date.parse(iso);

const header = (type: string) => ({ msg_type: type, msg_queue_timestamp: "1814000000000", source_system_id: "TRUST" });

const wrap = (uR: unknown, sequence = "0000042") => ({
  messageID: "ID:x", timestamp: 1, properties: { PushPortSequence: { string: sequence } },
  bytes: JSON.stringify({ ts: "2027-01-12T23:45:00.1234567+00:00", version: "18.0", uR }),
});

describe("UK clocks", () => {
  // admits: algorithmic: an hour's error at a clock change misplaces every train on the network.
  test("wall-clock times follow British Summer Time on both sides of each change", () => {
    expect(ukWallToEpoch(utc("2027-03-28T00:59:00Z"))).toBe(utc("2027-03-28T00:59:00Z"));
    expect(ukWallToEpoch(utc("2027-03-28T02:00:00Z"))).toBe(utc("2027-03-28T01:00:00Z"));
    expect(ukWallToEpoch(utc("2027-10-31T00:59:00Z"))).toBe(utc("2027-10-30T23:59:00Z"));
    expect(ukWallToEpoch(utc("2027-10-31T02:00:00Z"))).toBe(utc("2027-10-31T02:00:00Z"));
    expect(ukDate(utc("2027-07-01T23:30:00Z"))).toBe("2027-07-02");
  });

  // admits: algorithmic: trains that run past midnight carry clock times with no date.
  test("a clock time lands on the day nearest the journey it belongs to", () => {
    const departs = clockOn("2027-01-12", "23:50");
    expect(clockNear(departs, "00:10:30")).toBe(utc("2027-01-13T00:10:30Z"));
    expect(clockNear(departs, "23:40")).toBe(utc("2027-01-12T23:40:00Z"));
    expect(clockNear(utc("2027-01-13T00:05:00Z"), "23:55")).toBe(utc("2027-01-12T23:55:00Z"));
  });
});

describe("train describer codec", () => {
  // admits: boundary-io: frames are lists, and one bad message must not cost the rest of the list.
  test("the published message forms decode, and a bad neighbour is reported without its contents", () => {
    const frame = JSON.stringify([
      { CA_MSG: { time: "1349696911000", area_id: "SK", msg_type: "CA", from: "3647", to: "3649", descr: "1F42" } },
      { CB_MSG: { time: "1349696911000", area_id: "G1", msg_type: "CB", from: "G669", descr: "2J01" } },
      { CC_MSG: { time: "", area_id: "G1", msg_type: "CC", descr: "2J01", to: "G669" } },
      { CT_MSG: { time: "1349696911000", area_id: "SA", msg_type: "CT", report_time: "1249" } },
      { SG_MSG: { time: "1422404915000", area_id: "RW", address: "0a", msg_type: "SG", data: "06880306" } },
      { XX_MSG: {} },
    ]);
    const { messages, rejected } = decodeTd(frame);
    expect(messages).toEqual([
      { type: "step", at: 1349696911000, area: "SK", from: "3647", to: "3649", description: "1F42" },
      { type: "cancel", at: 1349696911000, area: "G1", from: "G669", description: "2J01" },
      { type: "heartbeat", at: 1349696911000, area: "SA" },
      { type: "signalling", at: 1422404915000, area: "RW", address: 10, bytes: [6, 0x88, 3, 6] },
    ]);
    expect(rejected).toEqual([
      { feed: "td", message: "CC_MSG", reason: "invalid-field" },
      { feed: "td", message: "unknown", reason: "unknown-message" },
    ]);
    expect(decodeTd("{").rejected).toEqual([{ feed: "td", message: "frame", reason: "not-json" }]);
  });

  // admits: algorithmic: a marker or a clock shown as a train would invent a service.
  test("berth text is a train only when it is a headcode", () => {
    expect(["1F42", "SHUT", "-T3-", "****", "1342", "LINE", ""].map(describeBerthText)).toEqual([
      "train", "possession", "possession", "possession", "other", "other", "other",
    ]);
  });
});

describe("TRUST codec", () => {
  const movement = {
    event_type: "DEPARTURE", planned_timestamp: String(utc("2027-07-01T10:00:00Z")), timetable_variation: "4",
    actual_timestamp: String(utc("2027-07-01T10:04:00Z")), train_terminated: "false", train_id: "515G531I24",
    variation_status: "EARLY", loc_stanox: "52701", platform: " 3",
  };

  // admits: boundary-io: summer timestamps are published an hour ahead, and early is sent unsigned.
  test("a summer movement is put back an hour and an early train is negative", () => {
    const { messages, rejected, ignored } = decodeTrust([
      { header: header("0003"), body: movement },
      { header: header("0007"), body: {} },
      { header: header("0003"), body: { ...movement, timetable_variation: "4.5" } },
    ]);
    expect(messages).toEqual([
      {
        type: "movement", sentAt: 1814000000000, trainId: "515G531I24", at: utc("2027-07-01T09:04:00Z"),
        event: "departure", stanox: "52701", plannedAt: utc("2027-07-01T09:00:00Z"), variationMinutes: -4,
        terminated: false, platform: "3",
      },
    ]);
    expect(ignored).toBe(1);
    expect(rejected).toEqual([{ feed: "trust", message: "0003", reason: "invalid-field" }]);
  });

  // admits: boundary-io: the run date joins TRUST to Darwin, and the date field beside it is unreliable.
  test("an activation takes its run date from the departure instant, in UK time", () => {
    const { messages } = decodeTrust({
      header: header("0001"),
      body: {
        train_id: "775F25MP24", train_uid: " 21373", origin_dep_timestamp: String(utc("2027-07-01T23:30:00Z")),
        tp_origin_timestamp: "2027-07-01", tp_origin_stanox: "", sched_origin_stanox: "77301",
      },
    });
    expect(messages[0]).toMatchObject({ headcode: "5F25", uid: "21373", runDate: "2027-07-02", originStanox: "77301" });
  });
});

describe("Darwin Push Port codec", () => {
  const schedule = {
    rid: "202701128012345", uid: "P12345", trainId: "1A99", ssd: "2027-01-12", toc: "GW",
    PP: [{ tpl: "SLOUGH", wtp: "00:04:30" }, { tpl: "ROYAOJN", wtp: "23:51" }],
    OR: { tpl: "PADTON", act: "TB", ptd: "23:50", wtd: "23:50" },
    DT: { tpl: "SDON", act: "TF", pta: "00:50", wta: "00:49:30", can: "true" },
    IP: { tpl: "RDNGSTN", act: "T ", pta: "00:15", ptd: "00:17", wta: "00:14:30", wtd: "00:16:30" },
  };

  // admits: boundary-io: the JSON form collapses lists of one and groups calls by kind, losing journey order.
  test("a schedule comes back in journey order across midnight", () => {
    const { update, rejected } = decodeDarwin(wrap({ schedule }));
    expect(rejected).toEqual([]);
    expect(update?.sequence).toBe(42);
    expect(update?.sentAt).toBe(utc("2027-01-12T23:45:00.123Z"));
    const calls = update!.schedules[0]!.calls;
    expect(calls.map((call) => call.tiploc)).toEqual(["PADTON", "ROYAOJN", "SLOUGH", "RDNGSTN", "SDON"]);
    expect(calls[3]).toMatchObject({
      isPublic: true,
      arrives: utc("2027-01-13T00:14:30Z"),
      publicDeparts: utc("2027-01-13T00:17:00Z"),
    });
    expect(calls[4]!.cancelled).toBe(true);
  });

  // admits: boundary-io: text sits under an empty key, and a withheld platform must not reach the public.
  test("forecasts, formations, loading and station messages survive the XML-to-JSON conversion", () => {
    const { update, rejected } = decodeDarwin(wrap({
      TS: {
        rid: schedule.rid, uid: "P12345", ssd: schedule.ssd, LateReason: { "": "501" },
        Location: [
          { tpl: "PADTON", wtd: "23:50", ptd: "23:50", dep: { at: "23:53", src: "TD" }, plat: { "": "4", conf: "true" } },
          { tpl: "RDNGSTN", wta: "00:14:30", wtd: "00:16:30", arr: { et: "00:18" }, dep: { delayed: "true" }, plat: { "": "9", platsup: "true" } },
        ],
      },
      scheduleFormations: { rid: schedule.rid, formation: { fid: "F1", coaches: { coach: { coachNumber: "A", coachClass: "Standard", toilet: { status: "InService", "": "Accessible" } } } } },
      formationLoading: { fid: "F1", rid: schedule.rid, tpl: "RDNGSTN", wta: "00:14:30", wtd: "00:16:30", loading: { coachNumber: "A", "": "56" } },
      OW: { id: "77", cat: "Train", sev: "2", Station: [{ crs: "RDG" }, { crs: "PAD" }], Msg: { p: ["Delays at ", { a: { href: "https://example.org", "": "Slough" } }] } },
      deactivated: { rid: "nonsense" },
    }));
    expect(update?.forecasts[0]).toEqual({
      rid: schedule.rid,
      lateReason: "501",
      calls: [
        { key: "PADTON||23:50|", arrival: null, departure: { clock: "23:53", isActual: true, isDelayUnknown: false }, pass: null, platform: "4" },
        { key: "RDNGSTN|00:14:30|00:16:30|", arrival: { clock: "00:18", isActual: false, isDelayUnknown: false }, departure: { clock: null, isActual: false, isDelayUnknown: true }, pass: null, platform: null },
      ],
    });
    expect(update?.formations[0]?.formations[0]?.coaches).toEqual([{ coach: "A", travelClass: "Standard", toilet: "Accessible" }]);
    expect(update?.loadings[0]?.percentByCoach.get("A")).toBe(56);
    expect(update?.stationMessages[0]).toMatchObject({ id: "77", severity: 2, stations: ["PAD", "RDG"], text: "Delays at Slough" });
    expect(rejected).toEqual([{ feed: "darwin", message: "deactivated", reason: "invalid-field" }]);
  });
});

const vstpStop = (tiploc_id: string, times: Record<string, string>) => ({
  scheduled_arrival_time: " ", scheduled_departure_time: "      ", scheduled_pass_time: "", public_arrival_time: " ", public_departure_time: " ",
  CIF_platform: "1", CIF_activity: "", ...times, location: { tiploc: { tiploc_id } },
});
const vstpFrame = (over: object = {}) => JSON.stringify({ VSTPCIFMsgV1: {
  classification: "industry", timestamp: "1356697917000", originMsgId: "2012-12-28T12:31:57-00:00vstp.networkrail.co.uk",
  schedule: {
    schedule_id: "", transaction_type: "Create", schedule_start_date: "2027-01-12", schedule_end_date: "2027-01-12", schedule_days_runs: "0100000",
    applicable_timetable: "Y", CIF_bank_holiday_running: " ", CIF_train_uid: " 43876", train_status: "1", CIF_stp_indicator: "N",
    schedule_segment: [{ signalling_id: "2C90", atoc_code: "SW", CIF_train_category: "OO", schedule_location: [
      vstpStop("WOKNGHM", { scheduled_departure_time: "235100", public_departure_time: "235100" }),
      vstpStop("BRACKNL", { scheduled_arrival_time: "235630", scheduled_departure_time: "235730" }),
      vstpStop("WATRLOO", { scheduled_arrival_time: "005800", public_arrival_time: "005800" }),
    ] }],
    ...over,
  },
} });

describe("VSTP codec", () => {
  // admits: boundary-io: blank clocks are spaces, the uid is padded, and a train past midnight carries no date.
  test("the published layout gives a schedule whose calls run on past midnight", () => {
    const read = decodeVstp(vstpFrame());
    if (!("message" in read) || read.message.type !== "schedule") throw new Error("expected a schedule");
    const { schedule } = read.message;
    expect(schedule).toMatchObject({ uid: "43876", operator: "SW", isPassenger: true });
    expect(["2027-01-12", "2027-01-13"].map((day) => runsOn(schedule, day))).toEqual([true, false]);
    expect(callsOn(schedule, "2027-01-12").map(({ tiploc, isPublic, arrives, departs }) => [tiploc, isPublic, arrives, departs])).toEqual([
      ["WOKNGHM", true, null, utc("2027-01-12T23:51:00Z")],
      ["BRACKNL", false, utc("2027-01-12T23:56:30Z"), utc("2027-01-12T23:57:30Z")],
      ["WATRLOO", true, utc("2027-01-13T00:58:00Z"), null],
    ]);
  });

  // admits: boundary-io: a record created to cancel a train looks like a new train, and a changed layout must not pass for one.
  test("a deletion and a cancellation withdraw the schedule, and anything else is refused", () => {
    const withdrawal = { message: { type: "withdrawal" as const, uid: "43876", firstDay: "2027-01-12" } };
    expect(decodeVstp(vstpFrame({ transaction_type: "Delete", schedule_segment: undefined }))).toEqual(withdrawal);
    expect(decodeVstp(vstpFrame({ CIF_stp_indicator: "C" }))).toEqual(withdrawal);
    expect([decodeVstp("{"), decodeVstp("{}"), decodeVstp(vstpFrame({ schedule_segment: [] }))]).toMatchObject([
      { rejected: { reason: "not-json" } }, { rejected: { reason: "unknown-message" } }, { rejected: { reason: "invalid-field" } },
    ]);
  });
});

describe("reference join", () => {
  // admits: boundary-io: blank cells are a single space, and a STANOX is shared with sidings.
  test("SMART berths resolve through CORPUS to the station, not its sidings", () => {
    const reference = buildReference({
      corpus: { TIPLOCDATA: [
        { STANOX: "73000", TIPLOC: "PADTCSD", "3ALPHA": " ", NLCDESC: "PADDINGTON CSD" },
        { STANOX: "73000", TIPLOC: "PADTON", "3ALPHA": "PAD", NLCDESC: "PADDINGTON" },
        { STANOX: 5 },
      ] },
      smart: JSON.stringify({ BERTHDATA: [
        { TD: "D3", FROMBERTH: "0009", TOBERTH: "R012", STANOX: "73000", EVENT: "C", PLATFORM: "12", STEPTYPE: "B" },
        { TD: "D3", FROMBERTH: "F012", TOBERTH: "0010", STANOX: "73000", EVENT: "B", PLATFORM: " ", STEPTYPE: "B" },
      ] }),
    });
    expect(reference.anchorOf("D3", "R012")).toEqual({ tiploc: "PADTON", platform: "12" });
    expect(reference.anchorOf("D3", "F012")).toEqual({ tiploc: "PADTON", platform: null });
    expect([...reference.tiplocsIn("D3")]).toEqual(["PADTON"]);
    expect(reference.place("PADTON")).toMatchObject({ crs: "PAD", name: "London Paddington", lat: 51.516 });
    expect(reference.rowsRefused).toBe(1);
  });
});
