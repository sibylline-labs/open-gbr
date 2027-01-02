/**
 * Passenger Assist: help at the station for one leg of a ticket.
 *
 * Invariants:
 *  - The ledger commits first and owes the desk a message, which the alarm retries. The message holds the request's id
 *    alone, because a stored message outlives a cancel and must not keep what the passenger needed.
 *  - An answer counts for the revision it was given to. A request the passenger has changed since waits for a new one.
 *  - A leg has one live request, and a dead ticket has none.
 *  - Silence is never taken for a yes: past its deadline a request says that nobody answered, until somebody does.
 *  - What a passenger needed is cleared on the alarm 28 days after the journey's day ends, whatever the status.
 */
import { Effect, Schema } from "effect";
import { Hera, type HeraSqlClient, type HeraSyncTx } from "@sibylline-labs/hera";
import { type HeraJobScheduler, SyncTx } from "@sibylline-labs/hera/durable-object";
import { LONDON_TERMINALS } from "../../../packages/rail-core/src/index.ts";
import type { AssistAnswer } from "../../../packages/rail-twins/src/index.ts";
import { type AssistAmend, type AssistAsk, AssistCodes, type AssistRequest, type AssistStatus } from "./contract.ts";
import type { TicketRow } from "./ledger-writes.ts";
import { ASSISTS } from "./lifecycle.ts";
import { PassengerAssistPort } from "./ports.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The longest a passenger is left waiting to hear. */
const ANSWER_WITHIN_MS = 24 * HOUR_MS;
/** Station staff need this long before the first train. */
const NOTICE_MS = 2 * HOUR_MS;
/** How long after the journey's day ends what a passenger needed is kept, so a complaint can be looked into. */
export const ASSIST_RETENTION_DAYS = 28;
const MAX_REQUESTS_PER_TICKET = 20;
const MAX_REVISIONS = 50;

/** What Passenger Assist needs of the ledger's alarm scheduler. */
export type AssistJobs = Pick<HeraJobScheduler<"clearAssist">, "schedule" | "nextAt">;

/** Which request the desk is owed word of. What to say is read from its row when the message goes. */
export const AssistMessage = Schema.Struct({ requestId: Schema.String });

const BLANK_NEEDS = { wheelchair: 0, ramp_needed: 0, visual_aid: 0, hearing_aid: 0, notes: "" } as const;

interface AssistRow {
  readonly request_id: string;
  readonly utn: string;
  readonly leg: AssistAsk["leg"];
  readonly status: AssistStatus;
  readonly revision: number;
  readonly travel_date: string;
  readonly wheelchair: number;
  readonly ramp_needed: number;
  readonly visual_aid: number;
  readonly hearing_aid: number;
  readonly notes: string;
  readonly legs_json: string;
  readonly sla_deadline_ms: number;
}

const trainsOf = (row: Pick<AssistRow, "legs_json">) => JSON.parse(row.legs_json) as AssistRequest["trains"];

const view = (row: AssistRow): AssistRequest => ({
  requestId: row.request_id,
  utn: row.utn,
  leg: row.leg,
  status: row.status,
  date: row.travel_date,
  trains: trainsOf(row),
  needs: {
    wheelchair: row.wheelchair === 1,
    rampNeeded: row.ramp_needed === 1,
    visualAid: row.visual_aid === 1,
    hearingAid: row.hearing_aid === 1,
  },
  notes: row.notes,
  answerBy: new Date(row.sla_deadline_ms).toISOString(),
});

/** The columns an ask fills, with nobody having answered yet. */
const columnsOf = (ask: AssistAmend, deadlineMs: number, nowMs: number) => ({
  travel_date: ask.date,
  wheelchair: ask.needs.wheelchair ? 1 : 0,
  ramp_needed: ask.needs.rampNeeded ? 1 : 0,
  visual_aid: ask.needs.visualAid ? 1 : 0,
  hearing_aid: ask.needs.hearingAid ? 1 : 0,
  notes: ask.notes.trim(),
  legs_json: JSON.stringify(
    ask.trains.map(({ from, to, operator, departs }) => ({ from, to, operator, departs, acknowledged: false })),
  ),
  sla_deadline_ms: deadlineMs,
  updated_at: nowMs,
});

/** Whether a row already asks for exactly this, whoever has answered it. */
const asksFor = (row: AssistRow, ask: AssistAmend): boolean => {
  const { sla_deadline_ms: _deadline, updated_at: _now, legs_json, ...wanted } = columnsOf(ask, 0, 0);
  const trains = trainsOf(row).map((train) => ({ ...train, acknowledged: false }));
  return (
    JSON.stringify(trains) === legs_json &&
    Object.entries(wanted).every(([column, value]) => row[column as keyof typeof wanted] === value)
  );
};

const LONDON_CLOCK = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "medium" });

/** The instant a London clock shows `date` and `time`. */
const londonInstant = (date: string, time: string): number => {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  const shown = Date.parse(`${LONDON_CLOCK.format(asUtc).replace(" ", "T")}Z`);
  return asUtc - (shown - asUtc);
};

const addIsoDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Number of midnights crossed by consecutive trains on a leg. */
const overnightDays = (trains: readonly { readonly departs: string }[]): number =>
  trains.reduce((days, train, i) => (i > 0 && train.departs < trains[i - 1]!.departs ? days + 1 : days), 0);

/** When what a passenger needed is cleared: midnight London time, `ASSIST_RETENTION_DAYS` full days after the journey's day ends. */
export const assistClearAtMs = (travelDate: string, trains: readonly { readonly departs: string }[] = []): number =>
  londonInstant(addIsoDays(travelDate, overnightDays(trains) + ASSIST_RETENTION_DAYS + 1), "00:00");

/** Whether a row already holds no flags and no note (cancelled or cleared after the journey). */
const isCleared = (row: Pick<AssistRow, "wheelchair" | "ramp_needed" | "visual_aid" | "hearing_aid" | "notes">): boolean =>
  row.wheelchair === 0 && row.ramp_needed === 0 && row.visual_aid === 0 && row.hearing_aid === 0 && row.notes === "";

const newestFirst = (sql: Pick<HeraSyncTx, "query">, utn: string) =>
  sql.query<AssistRow>("SELECT * FROM tis_assist_requests WHERE utn = ? ORDER BY created_at DESC, rowid DESC", [utn]);

const oweMessage = (tx: HeraSyncTx, requestId: string, revision: number) =>
  tx.enqueueOperation<typeof AssistMessage.Type>({
    channel: "assist",
    id: `${requestId}:${revision}`,
    op: "tellAssistDesk",
    payload: { requestId },
  });

/** Whether a train can stand in for the ticket's station: trains move between London terminals when one is shut. */
const meets = (station: string | undefined, ticketed: string): boolean =>
  station === ticketed || (station !== undefined && LONDON_TERMINALS.has(station) && LONDON_TERMINALS.has(ticketed));

/** Checks an ask against the ticket it is for, inside the transaction that keeps it, and answers its deadline. */
const requireFits = (tx: HeraSyncTx, utn: string, ask: AssistAsk, nowMs: number) =>
  SyncTx.gen(function* () {
    const { wheelchair, rampNeeded, visualAid, hearingAid } = ask.needs;
    if (!(wheelchair || rampNeeded || visualAid || hearingAid) && ask.notes.trim() === "") {
      return yield* AssistCodes.make("assist_nothing_needed");
    }
    const [ticket] = yield* tx.query<Pick<TicketRow, "status" | "origin_crs" | "destination_crs" | "is_return" | "travel_date">>(
      "SELECT status, origin_crs, destination_crs, is_return, travel_date FROM tis_tickets WHERE utn = ?",
      [utn],
    );
    if (ticket === undefined || ticket.status !== "issued") return yield* AssistCodes.make("assist_ticket_unknown");

    const outward = ask.leg === "outward";
    const [from, to] = outward ? [ticket.origin_crs, ticket.destination_crs] : [ticket.destination_crs, ticket.origin_crs];
    const rightDay =
      ticket.travel_date === null || (outward ? ask.date === ticket.travel_date : ask.date >= ticket.travel_date);
    if (!(outward || ticket.is_return === 1) || !rightDay || !meets(ask.trains[0]?.from, from) || !meets(ask.trains.at(-1)?.to, to)) {
      return yield* AssistCodes.make("assist_wrong_journey");
    }
    const departsMs = londonInstant(ask.date, ask.trains[0]!.departs);
    if (departsMs <= nowMs) return yield* AssistCodes.make("assist_departed");
    return Math.min(nowMs + ANSWER_WITHIN_MS, departsMs - NOTICE_MS);
  });

/** Asks for help on a leg. The same ask again answers with the request it already made. */
export const requestAssist = Hera.fn("Tis.requestAssist")(function* (
  db: HeraSqlClient,
  utn: string,
  ask: AssistAsk,
  jobs: AssistJobs,
) {
  if (!db.isInitialized()) return yield* AssistCodes.make("assist_ticket_unknown");
  const [nowMs, requestId] = yield* Effect.sync(() => [Date.now(), crypto.randomUUID()] as const);
  return yield* db.transactWithOutbox(function* (tx) {
    const held = yield* newestFirst(tx, utn);
    const live = held.find((row) => row.leg === ask.leg && row.status !== "cancelled");
    if (live !== undefined) return asksFor(live, ask) ? view(live) : yield* AssistCodes.make("assist_exists");
    const deadlineMs = yield* requireFits(tx, utn, ask, nowMs);
    if (held.length >= MAX_REQUESTS_PER_TICKET) return yield* AssistCodes.make("assist_limit");
    const row = {
      request_id: requestId,
      utn,
      leg: ask.leg,
      status: "submitted",
      revision: 1,
      ...columnsOf(ask, deadlineMs, nowMs),
    } as const;
    yield* ASSISTS.insert(tx, { ...row, created_at: nowMs });
    yield* oweMessage(tx, requestId, 1);
    yield* jobs.schedule("clearAssist", assistClearAtMs(ask.date, ask.trains));
    return view(row);
  });
});

const requireRequest = (tx: HeraSyncTx, utn: string, requestId: string) =>
  SyncTx.gen(function* () {
    const [row] = yield* tx.query<AssistRow>("SELECT * FROM tis_assist_requests WHERE request_id = ? AND utn = ?", [requestId, utn]);
    return row ?? (yield* AssistCodes.make("assist_not_found"));
  });

/** Changes what was asked for. Every company has to answer again. */
export const amendAssist = Hera.fn("Tis.amendAssist")(function* (
  db: HeraSqlClient,
  utn: string,
  requestId: string,
  ask: AssistAmend,
  jobs: AssistJobs,
) {
  if (!db.isInitialized()) return yield* AssistCodes.make("assist_not_found");
  const nowMs = yield* Effect.sync(() => Date.now());
  return yield* db.transactWithOutbox(function* (tx) {
    const row = yield* requireRequest(tx, utn, requestId);
    // Nothing writes `pending_timeout` until somebody reads the request, so the deadline is read here too.
    const unanswered = row.status !== "confirmed" && nowMs >= row.sla_deadline_ms;
    if (row.status === "pending_timeout" || row.status === "cancelled" || unanswered) return yield* AssistCodes.make("assist_closed");
    if (asksFor(row, ask)) return view(row);
    const deadlineMs = yield* requireFits(tx, utn, { ...ask, leg: row.leg }, nowMs);
    const revision = row.revision + 1;
    if (revision > MAX_REVISIONS) return yield* AssistCodes.make("assist_limit");
    const changes = { revision, ...columnsOf(ask, deadlineMs, nowMs) };
    const { matched } = yield* ASSISTS.transition(tx, requestId, { from: ["submitted", "confirmed", "amended"], to: "amended", set: changes });
    if (!matched) return yield* AssistCodes.make("assist_closed");
    yield* oweMessage(tx, requestId, revision);
    yield* jobs.schedule("clearAssist", assistClearAtMs(ask.date, ask.trains));
    return view({ ...row, ...changes, status: "amended" });
  });
});

const endRequest = (tx: HeraSyncTx, row: AssistRow, nowMs: number) =>
  SyncTx.gen(function* () {
    const revision = row.revision + 1;
    yield* ASSISTS.transition(tx, row.request_id, {
      from: ["submitted", "confirmed", "amended", "pending_timeout"],
      to: "cancelled",
      set: { revision, ...BLANK_NEEDS, updated_at: nowMs },
    });
    yield* oweMessage(tx, row.request_id, revision);
    return { ...row, ...BLANK_NEEDS, revision, status: "cancelled" } satisfies AssistRow;
  });

/** Cancels a request and forgets what was needed. Cancelling again changes nothing. */
export const cancelAssist = Hera.fn("Tis.cancelAssist")(function* (db: HeraSqlClient, utn: string, requestId: string) {
  if (!db.isInitialized()) return yield* AssistCodes.make("assist_not_found");
  const nowMs = yield* Effect.sync(() => Date.now());
  return yield* db.transactWithOutbox(function* (tx) {
    const row = yield* requireRequest(tx, utn, requestId);
    return view(row.status === "cancelled" ? row : yield* endRequest(tx, row, nowMs));
  });
});

/** Ends the live requests of a ticket that stops being valid, in the transaction that ends it. */
export const endAssistFor = (tx: HeraSyncTx, utn: string, nowMs: number) =>
  SyncTx.gen(function* () {
    for (const row of yield* newestFirst(tx, utn)) {
      if (row.status !== "cancelled") yield* endRequest(tx, row, nowMs);
    }
  });

const book = (row: AssistRow) =>
  Effect.flatMap(PassengerAssistPort, (desk) => {
    const { requestId, date, trains, needs, notes } = view(row);
    return desk.book({
      requestId,
      revision: row.revision,
      date,
      trains: trains.map(({ acknowledged: _acknowledged, ...train }) => train),
      needs,
      notes,
    });
  });

/** Sends the desk a request as it now stands, so a message that was overtaken says what the newer one will. */
export const tellAssistDesk = Hera.fn("Tis.tellAssistDesk")(function* (db: HeraSqlClient, message: typeof AssistMessage.Type) {
  const [row] = yield* db.query<AssistRow>("SELECT * FROM tis_assist_requests WHERE request_id = ?", [message.requestId]);
  if (row === undefined) return null;
  if (row.status === "cancelled") yield* (yield* PassengerAssistPort).cancel(row.request_id);
  else if (!isCleared(row)) yield* book(row);
  return null;
});

/** What the desk says of a request now. It may have lost the booking, and then it is asked again. */
const askDesk = Hera.fn("Tis.askDesk")(function* (row: AssistRow) {
  const desk = yield* PassengerAssistPort;
  const held = yield* desk.lookup(row.request_id);
  return held !== null && held.revision >= row.revision ? held : yield* book(row);
});

/** Keeps an answer, or the lack of one. The request may have been changed while the desk was being asked. */
const settle = (db: HeraSqlClient, asked: AssistRow, answer: AssistAnswer | null, nowMs: number) =>
  db.transactSync(function* (tx) {
    const row = yield* requireRequest(tx, asked.utn, asked.request_id);
    if (row.status === "confirmed" || row.status === "cancelled") return;
    const heard = answer !== null && answer.revision === row.revision ? answer.acknowledged : [];
    const trains = trainsOf(row).map((train, at) => ({ ...train, acknowledged: train.acknowledged || heard[at] === true }));
    const set = { legs_json: JSON.stringify(trains), updated_at: nowMs };
    if (trains.every(({ acknowledged }) => acknowledged)) {
      yield* ASSISTS.transition(tx, row.request_id, { from: ["submitted", "amended", "pending_timeout"], to: "confirmed", set });
      return;
    }
    if (row.status !== "pending_timeout" && nowMs >= row.sla_deadline_ms) {
      yield* ASSISTS.transition(tx, row.request_id, { from: ["submitted", "amended"], to: "pending_timeout", set });
      return;
    }
    if (set.legs_json !== row.legs_json) {
      yield* tx.exec("UPDATE tis_assist_requests SET legs_json = ?, updated_at = ? WHERE request_id = ?", [
        set.legs_json,
        nowMs,
        row.request_id,
      ]);
    }
  });

/** Every request a ticket has had, newest first, after asking the desk about the ones still waiting. */
export const readAssist = Hera.fn("Tis.readAssist")(function* (db: HeraSqlClient, utn: string, jobs: AssistJobs) {
  if (!db.isInitialized()) return [];
  let earliestDue: number | null = null;
  for (const row of yield* newestFirst(db, utn)) {
    if (isCleared(row)) continue;
    const clearAt = assistClearAtMs(row.travel_date, trainsOf(row));
    earliestDue = earliestDue === null ? clearAt : Math.min(earliestDue, clearAt);
    if (row.status === "confirmed" || row.status === "cancelled") continue;
    const nowBefore = yield* Effect.sync(() => Date.now());
    if (nowBefore >= clearAt) continue;
    // A desk that cannot be reached has not answered. The deadline still counts.
    const answer = yield* askDesk(row).pipe(Effect.catch(() => Effect.succeed(null)));
    const nowMs = yield* Effect.sync(() => Date.now());
    yield* settle(db, row, answer, nowMs);
  }
  if (earliestDue !== null) {
    const scheduled = jobs.nextAt("clearAssist");
    if (scheduled === null || earliestDue < scheduled) {
      const dueAt = earliestDue;
      yield* db.transactSync(() => jobs.schedule("clearAssist", dueAt));
    }
  }
  return (yield* newestFirst(db, utn)).map(view);
});

/** Clears what passengers needed on journeys past the retention window, leaving status and trains intact. */
export const clearExpiredAssist = Hera.fn("Tis.clearExpiredAssist")(function* (db: HeraSqlClient, nowMs: number) {
  if (!db.isInitialized()) return null;
  return yield* db.transactSync(function* (tx) {
    const rows = yield* tx.query<Pick<AssistRow, "request_id" | "travel_date" | "legs_json">>(
      `SELECT request_id, travel_date, legs_json FROM tis_assist_requests
       WHERE wheelchair = 1 OR ramp_needed = 1 OR visual_aid = 1 OR hearing_aid = 1 OR notes <> ''`,
      [],
    );
    let nextDue: number | null = null;
    for (const row of rows) {
      const dueAt = assistClearAtMs(row.travel_date, trainsOf(row));
      if (dueAt <= nowMs) {
        yield* tx.exec(
          `UPDATE tis_assist_requests
           SET wheelchair = 0, ramp_needed = 0, visual_aid = 0, hearing_aid = 0, notes = '', updated_at = ?
           WHERE request_id = ? AND (wheelchair = 1 OR ramp_needed = 1 OR visual_aid = 1 OR hearing_aid = 1 OR notes <> '')`,
          [nowMs, row.request_id],
        );
      } else {
        nextDue = nextDue === null ? dueAt : Math.min(nextDue, dueAt);
      }
    }
    return nextDue;
  });
});
