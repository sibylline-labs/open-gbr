import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  HumanEscalationPacketSchema,
  evaluatePolicy,
  localiseStationText,
  parseRestrictions,
  stationDisplayName,
  type PolicyContext,
  type PolicyResult,
  type RestrictionTable,
} from "../src/index.ts";

function row(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [column, text] of Object.entries(cells)) line = line.padEnd(Number(column) - 1) + text;
  return line.padEnd(width);
}

const table: RestrictionTable = await Effect.runPromise(
  parseRestrictions(
    [
      "RRDC0101202531122999",
      row(139, { 1: "RRHC9I", 7: "OFF-PEAK", 37: "NO DEP EUS PRE 0930", 137: "NNY" }),
      "RTRC9I0001O00000929DEUST N",
      "RTDC9I0001O01011231YYYYYNN",
      row(139, { 1: "RRHCZ9", 7: "NO TIMES", 37: "NO MACHINE-READABLE TIMES", 137: "NNY" }),
    ]
      .map((line) => `${line}\r\n`)
      .join(""),
  ),
);

const live: PolicyContext = { feedSources: ["rdm-live-snapshot"], restrictionTable: table };
const ask = (query: unknown, context: PolicyContext = live) => Effect.runPromise(evaluatePolicy(query, context));

const at = (restrictionCode: string | null, date: string, departure: number) => ({
  topic: "restriction",
  restrictionCode,
  date,
  calls: [
    { crs: "EUS", arrival: null, departure },
    { crs: "MAN", arrival: departure + 130, departure: null },
  ],
});
const split = (call: object, extra: object = {}) => ({
  topic: "split_ticket",
  splitStations: ["CRE"],
  callingPoints: [{ crs: "CRE", stops: true, ...call }],
  ...extra,
});
const delay = (delayMinutes: number | null, scheme?: "dr15" | "dr30") => ({
  topic: "delay_compensation",
  delayMinutes,
  ...(scheme ? { scheme } : {}),
  singleLegPence: 4201,
  isReturnTicket: false,
});
const disrupted = (disruption: string, ticketType = "advance", expectedDelayMinutes?: number) => ({
  topic: "disruption",
  disruption,
  ticketType,
  ...(expectedDelayMinutes === undefined ? {} : { expectedDelayMinutes }),
});
const railcard = (card: string, departureMinutes: number, date = "2027-01-12", extra: object = {}) => ({
  topic: "railcard_fare",
  railcard: card,
  farePence: 1500,
  date,
  departureMinutes,
  ...extra,
});

/** `clauses` of the answer, or the abstention reason. */
const shape = (r: PolicyResult) => ({
  verdict: r.abstained ? r.reason : r.outcome,
  clauses: r.citations.map((c) => c.clause),
  ...(!r.abstained && r.amountPence !== undefined ? { pence: r.amountPence as number } : {}),
});

const scenarios: readonly (readonly [string, unknown, ReturnType<typeof shape>])[] = [
  ["Off-Peak before 09:30 on a Tuesday", at("9I", "2027-01-12", 9 * 60), { verdict: "not_permitted", clauses: ["9I", "9.5"] }],
  ["Off-Peak after 09:30 on a Tuesday", at("9I", "2027-01-12", 10 * 60), { verdict: "permitted", clauses: ["9I"] }],
  ["the same early train on a bank holiday", at("9I", "2027-05-03", 9 * 60), { verdict: "permitted", clauses: ["9I"] }],
  ["a fare with no restriction code", at(null, "2027-01-12", 9 * 60), { verdict: "permitted", clauses: ["no restriction code"] }],
  ["a fare whose restriction code is not known", { topic: "restriction", date: "2027-01-12", calls: at(null, "2027-01-12", 9 * 60).calls }, { verdict: "unverified_restriction", clauses: [] }],
  ["a code the feed does not hold", at("ZZ", "2027-01-12", 600), { verdict: "unknown_restriction_code", clauses: [] }],
  ["a malformed code", at("!!!", "2027-01-12", 600), { verdict: "unknown_restriction_code", clauses: [] }],
  ["a code with no machine-readable times", at("Z9", "2027-01-12", 600), { verdict: "unverified_restriction", clauses: [] }],
  ["an impossible travel date", at("9I", "2027-02-30", 600), { verdict: "out_of_corpus", clauses: [] }],
  ["split where the train runs through Crewe", split({ stops: false }), { verdict: "not_permitted", clauses: ["14.2"] }],
  ["split at a pick-up-only call", split({ canAlight: false }), { verdict: "not_permitted", clauses: ["14.4"] }],
  ["split at a set-down-only call", split({ canBoard: false }), { verdict: "not_permitted", clauses: ["14.4"] }],
  ["split where the train calls", split({}), { verdict: "permitted", clauses: ["14.2", "14.4"] }],
  ["Welsh split at a station not on the train", split({}, { splitStations: ["NWP"] }), { verdict: "unknown_calling_point", clauses: ["14.2"] }],
  ["season ticket boundary, train non-stop", split({ stops: false }, { areaTicket: true }), { verdict: "permitted", clauses: ["14.3"] }],
  ["tickets that forbid combination", split({}, { combinationExcluded: true }), { verdict: "not_permitted", clauses: ["14.1"] }],
  ["cancelled train, delay unmeasured, DR15", delay(null, "dr15"), { verdict: "delay_unmeasured", clauses: ["32.1", "30.1"] }],
  ["20 minutes late under DR15", delay(20, "dr15"), { verdict: "information", clauses: ["Passenger's Charter", "33.1"], pence: 1051 }],
  ["20 minutes late under DR30", delay(20, "dr30"), { verdict: "information", clauses: ["Passenger's Charter", "33.1"], pence: 0 }],
  ["20 minutes late, scheme unknown", delay(20), { verdict: "unknown_operator_scheme", clauses: ["32.1"] }],
  ["60 minutes late, scheme unknown", delay(60), { verdict: "information", clauses: ["32.1", "33.3", "33.1"], pence: 2101 }],
  ["Advance ticket on a cancelled train", disrupted("cancelled"), { verdict: "permitted", clauses: ["28.3", "30.1"] }],
  ["train expected 75 minutes late", disrupted("delayed", "off_peak", 75), { verdict: "permitted", clauses: ["28.4", "30.1"] }],
  ["train late by an unknown amount", disrupted("delayed"), { verdict: "information", clauses: ["30.1", "30.2"] }],
  ["missed connection on an Advance", disrupted("missed_connection"), { verdict: "permitted", clauses: ["9.4"] }],
  ["stranded by the last train", disrupted("stranded", "anytime"), { verdict: "information", clauses: ["28.2"] }],
  ["ticket expires during a delay", disrupted("expired_by_delay"), { verdict: "permitted", clauses: ["11.2"] }],
  ["Season Ticket on a cancelled train", disrupted("cancelled", "season"), { verdict: "ticket_terms", clauses: ["30.1"] }],
  ["change of plans, Off-Peak", { topic: "refund", reason: "voluntary", ticketType: "off_peak" }, { verdict: "permitted", clauses: ["29.1", "29.2"] }],
  ["change of plans, Advance", { topic: "refund", reason: "voluntary", ticketType: "advance" }, { verdict: "ticket_terms", clauses: ["29.1"] }],
  ["turned back mid-journey", { topic: "refund", reason: "abandoned", ticketType: "advance" }, { verdict: "permitted", clauses: ["30.1", "30.2"] }],
  ["Advance on the wrong train", { topic: "wrong_time", ticketType: "advance" }, { verdict: "not_permitted", clauses: ["9.5", "9.4"] }],
  ["16-25 under £12 before 10:00", railcard("16-25", 9 * 60), { verdict: "permitted", clauses: ["Minimum fare and time restrictions", "8.2"], pence: 1200 }],
  ["16-25 minimum lifted in July", railcard("16-25", 9 * 60, "2027-07-13"), { verdict: "permitted", clauses: ["Minimum fare and time restrictions", "8.2"], pence: 995 }],
  ["Network Railcard, area not stated", railcard("NETWORK", 660), { verdict: "ticket_terms", clauses: ["Minimum fare and time restrictions"] }],
  ["unknown Railcard", railcard("GOLD", 660), { verdict: "unknown_railcard", clauses: [] }],
  ["left the Railcard at home", { topic: "railcard_not_carried" }, { verdict: "information", clauses: ["8.4", "8.5"] }],
  ["ticket office closed", { topic: "no_ticket" }, { verdict: "information", clauses: ["6.1", "9.2", "10.1"] }],
  ["wheelchair user without a booking", { topic: "passenger_assist" }, { verdict: "information", clauses: ["21.1", "21.2"] }],
  ["an operator's local easement", { topic: "operator_easement" }, { verdict: "ambiguous_toc_easement", clauses: ["13.1"] }],
  ["a question outside the corpus", { topic: "bicycle_on_the_sleeper" }, { verdict: "out_of_corpus", clauses: [] }],
  ["free text instead of a query", "is my ticket ok?", { verdict: "out_of_corpus", clauses: [] }],
];

describe("cite-or-abstain", () => {
  // admits: algorithmic: which clause is cited, or why it abstains, is runtime branching over the facts.
  test.each(scenarios)("%s", async (_name, query, expected) => {
    const result = await ask(query);
    expect(shape(result)).toMatchObject(expected);
    if (result.abstained) {
      expect(Schema.is(HumanEscalationPacketSchema)(result.escalation)).toBe(true);
      expect(result.escalation.abstentionReason).toBe(result.reason);
    } else {
      expect(result.citations.length).toBeGreaterThan(0);
    }
  });
});

describe("provenance warnings", () => {
  // admits: algorithmic: warning eligibility depends on runtime topic, abstention branch, and feedSources combination.
  test("flags every non-live source, omits unknown-source on pure rules and abstentions, and keeps it on answered journey-data topics", async () => {
    for (const source of ["fixture", "national-network-model", "exact-corridor-timetable"]) {
      const result = await ask({ topic: "passenger_assist" }, { feedSources: ["live", source] });
      expect(result.warnings.join()).toContain(source);
    }
    // Pure rules and abstentions with no journey feed must not print an unknown-source warning.
    expect((await ask({ topic: "passenger_assist" }, { feedSources: [] })).warnings).toEqual([]);
    expect((await ask(disrupted("cancelled"), { feedSources: [] })).warnings).toEqual([]);
    expect(
      (await ask({ topic: "restriction", date: "2027-01-12", calls: at(null, "2027-01-12", 600).calls }, { feedSources: [] })).warnings,
    ).toEqual([]);
    // Concrete journey-data answers with no known feed still warn.
    expect((await ask(split({}), { feedSources: [] })).warnings).toHaveLength(1);
    expect((await ask(at("9I", "2027-01-12", 600), { feedSources: [], restrictionTable: table })).warnings).toHaveLength(1);
    expect((await ask({ topic: "passenger_assist" })).warnings).toHaveLength(0);
  });

  // admits: algorithmic: Welsh policy answers, citations, warnings, and station display helpers must avoid English fallback.
  test("emits Welsh answers, citations, warnings, and station names when locale is cy-GB", async () => {
    const cancelled = await ask(disrupted("cancelled"), { feedSources: [], locale: "cy-GB" });
    if (cancelled.abstained) throw new Error("expected answered disruption");
    expect(cancelled.answer).toContain("gweithredwr");
    expect(cancelled.citations[0].summary).toContain("gweithredwr");
    expect(cancelled.warnings).toEqual([]);

    const splitUnknown = await ask(split({}), { feedSources: [], locale: "cy-GB" });
    if (splitUnknown.abstained) throw new Error("expected answered split");
    expect(splitUnknown.answer).toContain("gorsaf");
    expect(splitUnknown.warnings[0]).toContain("ffynhonnell");

    const delayed = await ask(delay(20, "dr15"), { feedSources: ["fixture"], locale: "cy-GB" });
    if (delayed.abstained) throw new Error("expected answered delay");
    expect(delayed.answer).toContain("Ad-daliad Oedi 15");
    expect(delayed.citations[0].summary).toContain("Siarter Teithwyr");
    expect(delayed.warnings[0]).toContain("ffrwd fyw");

    expect(stationDisplayName("SWA", "cy-GB")).toBe("Abertawe");
    expect(stationDisplayName("CDF", "cy-GB")).toBe("Caerdydd Canolog");
    expect(localiseStationText("Swansea", "cy-GB")).toBe("Abertawe");
    expect(localiseStationText("Newport (South Wales)", "cy-GB")).toBe("Casnewydd");
    expect(localiseStationText("Swansea", "en-GB")).toBe("Swansea");
  });

  // admits: algorithmic: a paid order with no barcode must never yield a validity answer.
  test("abstains on ticket questions while an order is unconfirmed", async () => {
    const context: PolicyContext = { ...live, orderStatus: "indeterminate" };
    const held = await ask(at("9I", "2027-01-12", 600), context);
    expect(shape(held).verdict).toBe("indeterminate_order");
    expect(held.warnings.join()).toContain("no barcode");
    const assist = await ask({ topic: "passenger_assist" }, context);
    expect(assist.abstained).toBe(false);
    expect(assist.warnings.join()).toContain("no barcode");
  });
});

describe("escalation packet", () => {
  // admits: boundary-io: free text and caller references are parsed; no type can hold redaction or consent.
  test("redacts contact details, drops malformed references and gates assist flags on consent", async () => {
    const context: PolicyContext = {
      ...live,
      conversationSummary: "Call +44 7700 900123 or mail a.rider@example.com, SW1A 1AA, card 4111 1111 1111 1111",
      utn: "ZZ123456789",
      reconcileKey: "not a key@example.com",
      darwin: { source: "live", observedAt: "yesterday" },
      assist: { consented: false, flags: ["wheelchair"] },
    };
    const result = await ask({ topic: "operator_easement" }, context);
    if (!result.abstained) throw new Error("expected an abstention");
    const packet = result.escalation;
    expect(packet.conversationSummary).toBe("Call [number] or mail [email], [postcode], card [number]");
    expect(packet.utn).toBe("ZZ123456789");
    expect([packet.reconcileKey, packet.darwin, packet.assistFlags]).toEqual([undefined, undefined, undefined]);

    const consented = await ask(
      { topic: "operator_easement" },
      {
        ...live,
        darwin: { source: "live", observedAt: "2027-01-12T09:15:00Z", serviceId: "1A23" },
        assist: { consented: true, flags: ["wheelchair"] },
      },
    );
    if (!consented.abstained) throw new Error("expected an abstention");
    expect(consented.escalation.assistFlags).toEqual(["wheelchair"]);
    expect(consented.escalation.darwin?.serviceId).toBe("1A23");
  });
});
