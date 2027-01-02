import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { Effect, Layer } from "effect";
import { createRailTwinSuite, UNKNOWN_OPERATOR } from "../../../packages/rail-twins/src/index.ts";
import type { AssistAsk, QuotedTicketInput } from "../src/contract.ts";
import { makeTestSignerTisPortsLayer } from "../src/eticket.ts";
import { PassengerAssistPort, type TisPorts } from "../src/ports.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { OPEN_GBR_DEFAULT_ORG_ID, TisLedger } = await import("../src/index.ts");

const ENV = { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv;
const START = new Date("2027-01-12T09:00:00Z");
const DAY = "2027-01-20";
const WORDS = "Meet me by the lift, I have a folding chair";

beforeEach(() => void setSystemTime(START));
afterAll(() => void setSystemTime());
const passes = (ms: number) => void setSystemTime(new Date(Date.now() + ms));

const quote = (id: string, over: Partial<QuotedTicketInput> = {}): QuotedTicketInput => ({
  reconcileKey: `sale-${id}`,
  sequence9: id,
  couponType: "single",
  validDate: DAY,
  fulfilmentMethod: "eticket",
  retailerId: "open-gbr-ref",
  isReturnTicket: false,
  delayRepayScheme: "dr15",
  ticketBand: "anytime",
  legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence: 6020, ticketType: "SDS", tocShares: [{ tocCode: "GW", weight: 1 }] }],
  ...over,
});
const route = { allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" };

async function sold(id: string, over?: Partial<QuotedTicketInput>, sqliteDb?: never) {
  const twins = createRailTwinSuite();
  const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
    orgId: OPEN_GBR_DEFAULT_ORG_ID,
    env: ENV,
    ...(sqliteDb === undefined ? {} : { sqliteDb }),
  });
  const ports = makeTestSignerTisPortsLayer(twins);
  await harness.instance.issueTicket({ quote: quote(id, over), mandate: { mandateId: "m-sale", maxPence: 20_000, ...route } }, ports);
  return { twins, harness, ledger: harness.instance, ports, utn: `ZZ${id}`, desk: twins.passengerAssist };
}

const RAMP = { wheelchair: true, rampNeeded: true, visualAid: false, hearingAid: false };
const ask = (over: Partial<AssistAsk> = {}): AssistAsk => ({
  leg: "outward",
  date: DAY,
  trains: [
    { from: "PAD", to: "BRI", operator: "GW", departs: "09:30" },
    { from: "BRI", to: "CDF", operator: "XC", departs: "11:20" },
  ],
  needs: RAMP,
  notes: WORDS,
  ...over,
});
/** One train to Cardiff from `station`. */
const startingAt = (station: string) => ask({ trains: [{ from: station, to: "CDF", operator: "GW", departs: "09:30" }] });
const returnAsk = (date: string) => ({
  leg: "return" as const,
  date,
  trains: [{ from: "CDF", to: "PAD", operator: "GW", departs: "17:00" }],
  needs: RAMP,
  notes: "Return help",
});
const amendOf = (over: Partial<AssistAsk> = {}) => {
  const { leg: _leg, ...rest } = ask(over);
  return rest;
};
const code = (reply: { readonly ok: boolean; readonly code?: string }) => (reply.ok ? "ok" : reply.code);
const value = <T>(reply: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string }): T => {
  if (!reply.ok) throw new Error(reply.code);
  return reply.value;
};
type Ledger = Awaited<ReturnType<typeof sold>>["ledger"];
const latest = async (ledger: Ledger, utn: string, ports?: Layer.Layer<TisPorts>) => value(await ledger.readAssistRpc(utn, ports))[0]!;

/** The same ports, with something else happening once the desk has given its answer. */
const whileAnswering = (ports: Layer.Layer<TisPorts>, meanwhile: () => Promise<unknown>): Layer.Layer<TisPorts> =>
  Layer.merge(
    ports,
    Layer.effect(
      PassengerAssistPort,
      Effect.map(PassengerAssistPort, (desk) =>
        PassengerAssistPort.of({ ...desk, lookup: (id) => Effect.tap(desk.lookup(id), () => Effect.promise(meanwhile)) }),
      ),
    ).pipe(Layer.provide(ports)),
  );

describe("Passenger Assist", () => {
  // admits: integration: the request, the alarm, each company's answer and the passenger's status have to agree across a desk that fails.
  test.each(["transient_unavailable", "timeout_after_mutation"] as const)(
    "books once through %s, and is confirmed only when every company on the leg has answered",
    async (fault) => {
      const { harness, ledger, utn, desk } = await sold("ASK000001");
      const made = value(await ledger.requestAssistRpc(utn, ask()));
      expect(made).toMatchObject({ status: "submitted", leg: "outward", needs: RAMP, notes: WORDS, answerBy: "2027-01-13T09:00:00.000Z" });
      expect(value(await ledger.requestAssistRpc(utn, ask()))).toEqual(made);
      expect(code(await ledger.requestAssistRpc(utn, ask({ notes: "Something else" })))).toBe("assist_exists");

      desk.failNextCall(fault);
      await harness.triggerAlarm();
      await harness.triggerAlarm("10 seconds");
      expect(desk.bookings().map(({ requestId, revision }) => [requestId, revision])).toEqual([[made.requestId, 1]]);

      passes(2_500);
      const handedOver = await latest(ledger, utn);
      expect([handedOver.status, handedOver.trains.map(({ acknowledged }) => acknowledged)]).toEqual(["submitted", [true, false]]);
      passes(2_500);
      expect((await latest(ledger, utn)).status).toBe("confirmed");
    },
  );

  // admits: integration: silence and a desk that is down both have to reach the passenger as no answer, and a late yes has to undo it.
  test("says nobody answered once the deadline passes, and still takes a late answer", async () => {
    const { harness, ledger, utn, desk } = await sold("LATE00001");
    desk.silence("XC");
    setSystemTime(new Date("2027-01-20T07:00:00Z"));
    const made = value(await ledger.requestAssistRpc(utn, ask()));
    expect(made.answerBy).toBe("2027-01-20T07:30:00.000Z");
    await harness.triggerAlarm();
    passes(29 * 60_000);
    expect((await latest(ledger, utn)).status).toBe("submitted");
    desk.setFault({ transientUnavailable: true });
    passes(60_000);
    expect((await latest(ledger, utn)).status).toBe("pending_timeout");
    expect(code(await ledger.amendAssistRpc(utn, made.requestId, amendOf({ notes: "Later" })))).toBe("assist_closed");
    desk.resetFaults();
    expect((await latest(ledger, utn)).status).toBe("confirmed");
  });

  // admits: integration: wall-clock skew after readAssist persisted pending_timeout must still refuse amendments with assist_closed, keep revision 1, and enqueue no phantom desk operation.
  test("refuses a change once pending_timeout even if the clock steps back before the deadline", async () => {
    const { harness, ledger, utn, desk } = await sold("SKEW00001");
    desk.silence("XC");
    setSystemTime(new Date("2027-01-20T07:00:00Z"));
    const made = value(await ledger.requestAssistRpc(utn, ask()));
    await harness.triggerAlarm();
    setSystemTime(new Date("2027-01-20T07:30:00Z"));
    expect((await latest(ledger, utn)).status).toBe("pending_timeout");

    // Simulate a small backward wall-clock step so nowMs < sla_deadline_ms.
    setSystemTime(new Date("2027-01-20T07:29:59Z"));
    expect(code(await ledger.amendAssistRpc(utn, made.requestId, amendOf({ notes: "Skewed amend" })))).toBe("assist_closed");
    expect(code(await ledger.amendAssistRpc(utn, made.requestId, amendOf()))).toBe("assist_closed");

    const row = harness.sqliteDb
      .prepare("SELECT status, revision, notes FROM tis_assist_requests WHERE request_id = ?")
      .get(made.requestId);
    expect(row).toEqual({ status: "pending_timeout", revision: 1, notes: WORDS });
    const ops = harness.sqliteDb.prepare("SELECT id FROM _hera_operations").all() as { id: string }[];
    expect(ops.map(({ id }) => id)).toEqual([`${made.requestId}:1`]);
  });

  // admits: integration: a change made while the desk is answering must not be confirmed by the answer to what it replaced.
  test("drops an answer to a request that was changed or cancelled in the meantime", async () => {
    const { harness, ledger, ports, utn, desk } = await sold("RACE00001");
    const { requestId } = value(await ledger.requestAssistRpc(utn, ask()));
    await harness.triggerAlarm();
    passes(10_000);
    const changed = whileAnswering(ports, () => ledger.amendAssistRpc(utn, requestId, amendOf({ notes: "Two bags" })));
    const amended = await latest(ledger, utn, changed);
    expect([amended.status, amended.notes, amended.trains.some(({ acknowledged }) => acknowledged)]).toEqual(["amended", "Two bags", false]);

    await ledger.readAssistRpc(utn, ports);
    await harness.triggerAlarm();
    expect(desk.bookings().map(({ revision, notes }) => [revision, notes])).toEqual([[2, "Two bags"]]);
    passes(10_000);
    expect((await latest(ledger, utn, whileAnswering(ports, () => ledger.cancelAssistRpc(utn, requestId)))).status).toBe("cancelled");

    // The desk hears of the cancel first, and then of the booking a slower read was about to make.
    const again = value(await ledger.requestAssistRpc(utn, ask()));
    const overtaken = whileAnswering(ports, async () => {
      await ledger.cancelAssistRpc(utn, again.requestId);
      await harness.triggerAlarm();
    });
    expect((await latest(ledger, utn, overtaken)).status).toBe("cancelled");
    expect(desk.bookings()).toEqual([]);
  });

  // admits: integration: what a passenger needed may sit in the row, in a stored message or at the desk, and a cancel has to clear them all.
  test("keeps nothing of what was needed after a cancel, and takes a new request", async () => {
    const { harness, ledger, utn, desk } = await sold("GONE00001");
    const { requestId } = value(await ledger.requestAssistRpc(utn, ask()));
    const none = { wheelchair: false, rampNeeded: false, visualAid: false, hearingAid: false };
    const gone = value(await ledger.cancelAssistRpc(utn, requestId));
    expect(gone).toMatchObject({ status: "cancelled", notes: "", needs: none });
    expect(value(await ledger.cancelAssistRpc(utn, requestId))).toEqual(gone);

    const tables = harness.sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const stored = JSON.stringify(tables.map(({ name }) => harness.sqliteDb.prepare(`SELECT * FROM "${name}"`).all()));
    expect(stored).toContain(requestId);
    expect(stored).not.toContain(WORDS);

    // The first message was never sent, and must not book what is already cancelled.
    await harness.triggerAlarm();
    expect(desk.bookings()).toEqual([]);
    expect(value(await ledger.requestAssistRpc(utn, ask())).requestId).not.toBe(requestId);
  });

  // admits: integration: a refund or a change ends a ticket in one module while its request lives in another.
  test.each(["refund", "change"] as const)("ends the request with the ticket on a %s", async (end) => {
    const { harness, ledger, ports, utn, desk } = await sold("DEAD00001");
    await ledger.requestAssistRpc(utn, ask());
    await harness.triggerAlarm();
    expect(desk.bookings()).toHaveLength(1);
    const mandate = { mandateId: "m-end", maxPence: 20_000, ticketUtn: utn };
    if (end === "refund") {
      await ledger.refundTicket({ refundReconcileKey: "r-1", utn, circumstance: "passenger_choice", mandate });
    } else {
      const next = quote("DEAD00002", { reconcileKey: "c-1" });
      await ledger.changeTicket({ utn, quote: next, circumstance: "passenger_choice", departed: false, mandate: { ...mandate, ...route } }, ports);
    }
    expect(await latest(ledger, utn)).toMatchObject({ status: "cancelled", notes: "" });
    await harness.triggerAlarm();
    expect(desk.bookings()).toEqual([]);
    expect(code(await ledger.requestAssistRpc(utn, ask()))).toBe("assist_ticket_unknown");
  });

  // admits: integration: the desk's memory goes when the object is evicted, and the ledger's does not.
  test("asks again when the desk has lost the booking", async () => {
    const { harness, ledger, utn } = await sold("LOST00001");
    await ledger.requestAssistRpc(utn, ask());
    await harness.triggerAlarm();
    const woken = await sold("LOST00002", undefined, harness.sqliteDb as never);
    expect((await latest(woken.ledger, utn)).status).toBe("submitted");
    expect(woken.desk.bookings()).toHaveLength(1);
    passes(10_000);
    expect((await latest(woken.ledger, utn)).status).toBe("confirmed");
  });

  // admits: integration: what the desk is owed only leaves if the commit that owes it also wakes the object.
  test("wakes itself to tell the desk of an ask, a change and a cancel", async () => {
    const { harness, ledger, utn, desk } = await sold("WAKE00001");
    const woken = async (act: () => Promise<unknown>) => {
      await harness.state.storage.deleteAlarm();
      await act();
      expect(await harness.state.storage.getAlarm()).not.toBeNull();
      await harness.triggerAlarm();
    };
    let requestId = "";
    await woken(async () => void (requestId = value(await ledger.requestAssistRpc(utn, ask())).requestId));
    await woken(() => ledger.amendAssistRpc(utn, requestId, amendOf({ notes: "Two bags" })));
    expect(desk.bookings().map(({ notes }) => notes)).toEqual(["Two bags"]);
    await woken(() => ledger.cancelAssistRpc(utn, requestId));
    expect(desk.bookings()).toEqual([]);
  });

  // admits: integration: the deadline passes whether or not anybody has looked, and a change must not move it out of sight.
  test("refuses a change past the deadline before anybody has read the request", async () => {
    const { ledger, utn } = await sold("PAST00001");
    const { requestId } = value(await ledger.requestAssistRpc(utn, ask()));
    setSystemTime(new Date("2027-01-13T09:00:00Z"));
    expect(code(await ledger.amendAssistRpc(utn, requestId, amendOf({ notes: "Later" })))).toBe("assist_closed");
  });

  // admits: integration: a shut terminal sends a ticket's train from another one, and the ticket still names the first.
  test("takes a train from or to another London terminal, and from nowhere else", async () => {
    const { ledger, utn } = await sold("DIVT00001");
    expect(code(await ledger.requestAssistRpc(utn, startingAt("BRI")))).toBe("assist_wrong_journey");
    expect(code(await ledger.requestAssistRpc(utn, startingAt("EUS")))).toBe("ok");
  });

  // admits: boundary-io: each refusal is a rule about the ticket's own row, or London's clock, that no schema can state.
  test("refuses a journey the ticket is not for", async () => {
    const { ledger, utn } = await sold("FITS00001");
    const open = await sold("FITS00002", { isReturnTicket: true, couponType: "return" });
    const back = { leg: "return" as const, date: "2027-01-22", trains: [{ from: "CDF", to: "PAD", operator: "GW", departs: "17:00" }] };
    const needless = { needs: { ...RAMP, wheelchair: false, rampNeeded: false }, notes: "  " };
    const refused: readonly (readonly [Partial<AssistAsk>, string])[] = [
      [needless, "assist_nothing_needed"],
      [{ date: "2027-01-21" }, "assist_wrong_journey"],
      [{ trains: [{ from: "PAD", to: "BRI", operator: "GW", departs: "09:30" }] }, "assist_wrong_journey"],
      [back, "assist_wrong_journey"],
    ];
    for (const [over, why] of refused) expect(code(await ledger.requestAssistRpc(utn, ask(over)))).toBe(why);
    expect(code(await open.ledger.requestAssistRpc(open.utn, ask({ ...back, date: "2027-01-19" })))).toBe("assist_wrong_journey");
    expect(code(await open.ledger.requestAssistRpc(open.utn, ask(back)))).toBe("ok");
    expect(code(await open.ledger.requestAssistRpc(open.utn, ask()))).toBe("ok");
    expect(code(await ledger.cancelAssistRpc(utn, crypto.randomUUID()))).toBe("assist_not_found");
    setSystemTime(new Date("2027-01-20T09:30:00Z"));
    expect(code(await ledger.requestAssistRpc(utn, ask()))).toBe("assist_departed");
  });

  // admits: algorithmic: a London clock runs an hour ahead of UTC in summer.
  test("counts the deadline by London's clock, and an unnamed company never answers", async () => {
    const { ledger, utn } = await sold("SUMR00001", { validDate: "2027-07-01" });
    setSystemTime(new Date("2027-07-01T06:45:00Z"));
    const made = value(
      await ledger.requestAssistRpc(utn, ask({ date: "2027-07-01", trains: [{ from: "PAD", to: "CDF", operator: UNKNOWN_OPERATOR, departs: "09:30" }] })),
    );
    expect(made.answerBy).toBe("2027-07-01T06:30:00.000Z");
    await ledger.readAssistRpc(utn);
    passes(3_600_000);
    expect((await latest(ledger, utn)).status).toBe("pending_timeout");
  });

  // admits: integration: the ledger alarm must clear all four health flags and notes on every status after 28 days while keeping status, revision and trains.
  test("clears flags and notes after 28 days regardless of status while keeping status and trains", async () => {
    const twins = createRailTwinSuite();
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, { orgId: OPEN_GBR_DEFAULT_ORG_ID, env: ENV });
    const ports = makeTestSignerTisPortsLayer(twins);
    const ledger = harness.instance;
    const desk = twins.passengerAssist;
    const none = { wheelchair: false, rampNeeded: false, visualAid: false, hearingAid: false };
    const allNeeds = { wheelchair: true, rampNeeded: true, visualAid: true, hearingAid: true };
    const alarmAt = async (ms: number) => {
      setSystemTime(new Date(ms));
      harness.setClock(ms);
      await harness.triggerAlarm();
    };
    const statuses: readonly ["submitted", "confirmed", "amended", "pending_timeout"] = [
      "submitted",
      "confirmed",
      "amended",
      "pending_timeout",
    ];

    const created: { utn: string; requestId: string; status: string; revision: number }[] = [];
    for (const [i, want] of statuses.entries()) {
      const id = `CLR00000${i}`;
      const utn = `ZZ${id}`;
      await ledger.issueTicket({ quote: quote(id), mandate: { mandateId: `m-${id}`, maxPence: 20_000, ...route } }, ports);
      if (want === "submitted" || want === "pending_timeout") desk.silence("XC");
      else desk.resetFaults();
      const made = value(await ledger.requestAssistRpc(utn, ask({ needs: allNeeds, notes: `${WORDS} ${want}` })));
      await harness.triggerAlarm();
      if (want === "confirmed") {
        passes(10_000);
        expect((await latest(ledger, utn)).status).toBe("confirmed");
      } else if (want === "amended") {
        passes(10_000);
        expect((await latest(ledger, utn)).status).toBe("confirmed");
        value(await ledger.amendAssistRpc(utn, made.requestId, amendOf({ needs: allNeeds, notes: `${WORDS} changed` })));
        await harness.triggerAlarm();
      } else if (want === "pending_timeout") {
        setSystemTime(new Date(made.answerBy));
        expect((await latest(ledger, utn)).status).toBe("pending_timeout");
        setSystemTime(START);
      }
      const before = harness.sqliteDb
        .prepare("SELECT status, revision FROM tis_assist_requests WHERE request_id = ?")
        .get(made.requestId) as { status: string; revision: number };
      expect(before.status).toBe(want);
      created.push({ utn, requestId: made.requestId, status: before.status, revision: before.revision });
      desk.resetFaults();
    }

    // One second before midnight 28 full days after 2027-01-20 ends: untouched.
    const clearAt = Date.parse("2027-02-18T00:00:00.000Z");
    await alarmAt(clearAt - 1_000);
    for (const { requestId } of created) {
      const row = harness.sqliteDb
        .prepare("SELECT wheelchair, ramp_needed, visual_aid, hearing_aid, notes FROM tis_assist_requests WHERE request_id = ?")
        .get(requestId) as { wheelchair: number; ramp_needed: number; visual_aid: number; hearing_aid: number; notes: string };
      expect(row.wheelchair).toBe(1);
      expect(row.notes).toContain(WORDS);
    }

    // At the retention deadline: flags and notes are cleared, status, revision and trains stay.
    await alarmAt(clearAt);
    for (const { utn, requestId, status, revision } of created) {
      const row = harness.sqliteDb
        .prepare("SELECT status, revision, wheelchair, ramp_needed, visual_aid, hearing_aid, notes, legs_json FROM tis_assist_requests WHERE request_id = ?")
        .get(requestId) as {
          status: string;
          revision: number;
          wheelchair: number;
          ramp_needed: number;
          visual_aid: number;
          hearing_aid: number;
          notes: string;
          legs_json: string;
        };
      expect([row.status, row.revision]).toEqual([status, revision]);
      expect([row.wheelchair, row.ramp_needed, row.visual_aid, row.hearing_aid, row.notes]).toEqual([0, 0, 0, 0, ""]);
      expect(JSON.parse(row.legs_json)).toHaveLength(2);
      expect(await latest(ledger, utn)).toMatchObject({ status, needs: none, notes: "" });
    }
    expect(ledger.jobs.nextAt("clearAssist")).toBeNull();
  });

  // admits: algorithmic: DST boundary in London summer time, overnight connection wrap, and alarm re-arming for a future request must compute exact due times without touching future journeys.
  test("keeps future requests untouched, handles BST and overnight wraps, and re-arms the alarm", async () => {
    const twins = createRailTwinSuite();
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, { orgId: OPEN_GBR_DEFAULT_ORG_ID, env: ENV });
    const ports = makeTestSignerTisPortsLayer(twins);
    const ledger = harness.instance;
    const alarmAt = async (ms: number) => {
      setSystemTime(new Date(ms));
      harness.setClock(ms);
      await harness.triggerAlarm();
    };

    // Overnight request on 2027-01-20 (crosses midnight into 2027-01-21 -> clears 2027-02-19T00:00Z).
    await ledger.issueTicket({ quote: quote("OVRN00001"), mandate: { mandateId: "m-o", maxPence: 20_000, ...route } }, ports);
    const overnight = value(
      await ledger.requestAssistRpc(
        "ZZOVRN00001",
        ask({
          date: "2027-01-20",
          trains: [
            { from: "PAD", to: "BRI", operator: "GW", departs: "23:30" },
            { from: "BRI", to: "CDF", operator: "XC", departs: "00:40" },
          ],
          notes: "Overnight note",
        }),
      ),
    );
    // Future BST request on 2027-07-01 (clears 2027-07-30 00:00 BST = 2027-07-29T23:00:00.000Z).
    await ledger.issueTicket(
      { quote: quote("FUTR00001", { validDate: "2027-07-01" }), mandate: { mandateId: "m-f", maxPence: 20_000, ...route } },
      ports,
    );
    const future = value(
      await ledger.requestAssistRpc(
        "ZZFUTR00001",
        ask({ date: "2027-07-01", trains: [{ from: "PAD", to: "CDF", operator: "GW", departs: "09:30" }], notes: "Summer note" }),
      ),
    );

    const overnightClear = Date.parse("2027-02-19T00:00:00.000Z");
    const summerClear = Date.parse("2027-07-29T23:00:00.000Z");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(overnightClear);

    // At 2027-02-18T00:00Z (non-overnight deadline), overnight is still untouched.
    await alarmAt(Date.parse("2027-02-18T00:00:00.000Z"));
    expect((await latest(ledger, "ZZOVRN00001")).notes).toBe("Overnight note");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(overnightClear);

    // At 2027-02-19T00:00Z, overnight clears, future is untouched, alarm re-arms for summerClear.
    await alarmAt(overnightClear);
    expect((await latest(ledger, "ZZOVRN00001")).notes).toBe("");
    expect((await latest(ledger, "ZZFUTR00001")).notes).toBe("Summer note");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(summerClear);

    // One second before BST midnight: untouched; at BST midnight: cleared.
    await alarmAt(summerClear - 1_000);
    expect((await latest(ledger, "ZZFUTR00001")).notes).toBe("Summer note");
    await alarmAt(summerClear);
    expect((await latest(ledger, "ZZFUTR00001")).notes).toBe("");
    expect(overnight.requestId).not.toBe(future.requestId);
    expect(ledger.jobs.nextAt("clearAssist")).toBeNull();
  });

  // admits: integration: a cleared or past-retention request must never be re-booked to the desk, and legacy unscheduled rows must self-heal when read.
  test("never re-books cleared or expired rows, and schedules missing alarms for legacy rows", async () => {
    const { harness, ledger, utn, desk } = await sold("LEGC00001");
    const made = value(await ledger.requestAssistRpc(utn, ask()));
    await harness.triggerAlarm();
    expect(desk.bookings()).toHaveLength(1);

    // Drop the scheduled job to simulate a row stored before clearAssist existed, and clear the desk memory.
    await harness.state.storage.sql.exec("DELETE FROM _hera_jobs WHERE name = 'clearAssist'");
    desk.cancel(made.requestId);
    expect(ledger.jobs.nextAt("clearAssist")).toBeNull();

    // Reading before retention expiry self-heals the missing alarm.
    await ledger.readAssistRpc(utn);
    const clearAt = Date.parse("2027-02-18T00:00:00.000Z");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(clearAt);

    // Past retention expiry, even if the alarm has not run yet, reading must not re-book to the desk.
    desk.cancel(made.requestId);
    setSystemTime(new Date(clearAt));
    await ledger.readAssistRpc(utn);
    expect(desk.bookings()).toEqual([]);

    // After the alarm clears the row, a stale tellAssistDesk message must not re-book blank needs.
    harness.setClock(clearAt);
    await harness.triggerAlarm();
    await ledger.readAssistRpc(utn);
    expect(desk.bookings()).toEqual([]);
    const woken = await sold("LEGC00002", undefined, harness.sqliteDb as never);
    await woken.ledger.readAssistRpc(utn);
    expect(woken.desk.bookings()).toEqual([]);
    // Re-queue a direct tellAssistDesk call to verify tellAssistDesk skips cleared rows too.
    const { tellAssistDesk } = await import("../src/assist.ts");
    await Effect.runPromise(
      tellAssistDesk(woken.ledger.db, { requestId: made.requestId }).pipe(Effect.provide(woken.ports)),
    );
    expect(woken.desk.bookings()).toEqual([]);
  });

  // admits: algorithmic: amending an earlier request to a later travel date leaves it intact when the old alarm fires and re-arms for the new date.
  test("does not clear a request amended to a later date when the earlier alarm fires", async () => {
    const { harness, ledger, utn } = await sold("MOVD00001", { isReturnTicket: true, couponType: "return" });
    const made = value(await ledger.requestAssistRpc(utn, returnAsk("2027-01-22")));
    const earlyDue = Date.parse("2027-02-20T00:00:00.000Z");
    const lateDue = Date.parse("2027-03-01T00:00:00.000Z");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(earlyDue);

    const { leg: _leg, ...later } = returnAsk("2027-01-31");
    value(await ledger.amendAssistRpc(utn, made.requestId, later));
    setSystemTime(new Date(earlyDue));
    harness.setClock(earlyDue);
    await harness.triggerAlarm();
    expect((await latest(ledger, utn)).notes).toBe("Return help");
    expect(ledger.jobs.nextAt("clearAssist")).toBe(lateDue);

    setSystemTime(new Date(lateDue));
    harness.setClock(lateDue);
    await harness.triggerAlarm();
    expect((await latest(ledger, utn)).notes).toBe("");
    expect(ledger.jobs.nextAt("clearAssist")).toBeNull();
  });
});
