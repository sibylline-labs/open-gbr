/**
 * Read-only Aftercare facts resolved by `open-gbr-gateway` for `open-gbr-chat`.
 *
 * Invariants:
 *  - `open-gbr-chat` holds zero `open-gbr-tis` bindings. Every read here stays inside `open-gbr-gateway`.
 *  - Passenger Assist lookups strip `needs` and `notes` before leaving the gateway (`H5`).
 *  - Slide 11 order status lookups count against `ORDER_LIMIT` via `orderStatus` and never return a UTN, barcode or secret (`G8`).
 *  - Refund and change quotes reuse `quoteTicketRefund` and `quoteTicketChange`, so every cap matches `open-gbr-tis` in whole pence (`G7`, `H3`).
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { CrsCode, type TicketOption } from "@open-gbr/rail-core";
import { normalizeTocCode, type PricedTrain } from "@open-gbr/rail-tools";
import { Schema } from "effect";
import type { SavedTicket } from "../../accounts/src/contract.ts";
import type {
  AftercareSnapshot,
  ChatAssistItem,
  ChatAssistLookup,
  ChatChangeLeg,
  ChatChangeQuoteLookup,
  ChatOrderLookup,
  ChatRefundQuoteLookup,
  ChatRequest,
} from "../../chat/src/contract.ts";
import { changeThreadOf, orderKeysInText, tripIn, utnIn } from "../../chat/src/intent.ts";
import { type AssistRequest, OPEN_GBR_DEFAULT_ORG_ID, type TicketRecord } from "../../tis/src/contract.ts";
import { quoteTicketChange, quoteTicketRefund } from "./aftercare.ts";
import { TURN_UP_AND_GO } from "./assist.ts";
import { londonAt } from "./booking.ts";
import type { KnownPassenger } from "./chat-turn.ts";
import type { GatewayClients } from "./clients.ts";
import { OrderKey, type OrderLimitEnv, orderStatus } from "./orders.ts";

export interface ChatAftercareClients {
  readonly darwin?: GatewayClients["darwin"] | undefined;
  readonly journey?: GatewayClients["journey"] | undefined;
  readonly tis?: GatewayClients["tis"] | undefined;
}

export interface ChatAftercareDoor {
  readonly env: OrderLimitEnv;
  readonly clients: ChatAftercareClients;
}

const MAX_KEYS = 3;
const MAX_CHANGE_QUOTES = 3;
const DISRUPTED_MINUTES = 15;

const BARCODE_RE = /\b[A-Z0-9]{233}\b/u;
const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/u;
const CLOCK_RE = /\b([01]?\d|2[0-3]):([0-5]\d)\b/u;
const RESTRICTION_CODE_RE = /^[A-Z0-9]{2}$/u;
const CRS_RE = /^[A-Z]{3}$/u;
const CLOCK_EXACT_RE = /^([01]\d|2[0-3]):[0-5]\d$/u;

const WANTS_ASSIST_RE = /\b(assist\w*|wheelchair|ramp|accessib\w*|visual|hearing|cymorth|cadair olwyn)\b/iu;
const WANTS_TICKET_STATUS_RE = /\b(status|confirmed|request|statws|cadarnh\w*)\b/iu;
const WANTS_ORDER_RE =
  /\b(where(?:'s|\u2019s| is) my ticket|i paid|order|pending|reconcil\w*|recovery|missing ticket|archeb|talu|ble mae fy nhocyn)\b/iu;
const WANTS_REFUND_RE = /\b(refund|cancel|hand back|money back|return my ticket|ad-?daliad|canslo)\b/iu;
const WANTS_CHANGE_RE =
  /\b(change|swap|move|rebook|exchange|later train|earlier train|another train|different train|newid|symud)\b/iu;
const OUTWARD_USED_RE = /\b(outward used|used (?:the )?outward|return half|way back|hanner yn [oô]l)\b/iu;
const TRAIN_DISRUPTED_RE =
  /\b(?:train|service|it)\b[^.?!]{0,40}\b(?:cancell?ed|delay\w*|late|disrupt\w*)\b|\b(?:cancell?ed|delay\w*|late|disrupt\w*)\b[^.?!]{0,40}\b(?:train|service)\b|\bdisruption\b/iu;
const TOMORROW_RE = /\b(tomorrow|yfory)\b/iu;
const TODAY_RE = /\b(today|heddiw)\b/iu;
const FIRST_CLASS_RE = /\b(first class|dosbarth cyntaf)\b/iu;
const STANDARD_CLASS_RE = /\b(standard class|dosbarth safonol)\b/iu;

const isGatewayOrderKey = (candidate: string): boolean => Option.isSome(Schema.decodeUnknownOption(OrderKey)(candidate));

function dateMentionIn(msg: string, today: string): string | undefined {
  const iso = ISO_DATE_RE.exec(msg)?.[1];
  if (iso !== undefined) return iso;
  if (TOMORROW_RE.test(msg)) return addIsoDays(today, 1);
  if (TODAY_RE.test(msg)) return today;
  return undefined;
}

const refusalOf = (error: unknown): { readonly code: string; readonly message: string } => {
  if (HeraError.is(error) || HeraError.isDefinedError(error)) {
    return { code: error.code, message: error.publicMessage.slice(0, 240) };
  }
  return { code: "internal_unavailable", message: "That could not be looked up" };
};

const addIsoDays = (iso: string, days: number): string => {
  const at = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return iso;
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};

const bumpClock = (clock: string): string => {
  const [h = "0", m = "0"] = clock.split(":");
  const next = Math.min(23 * 60 + 59, Number(h) * 60 + Number(m) + 1);
  return `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`;
};

const sanitizeAssist = (item: AssistRequest): ChatAssistItem => ({
  requestId: item.requestId,
  utn: item.utn,
  leg: item.leg,
  date: item.date,
  status: item.status,
  trains: item.trains.map(({ from, to, operator, departs, acknowledged }) => ({
    from,
    to,
    operator,
    departs,
    acknowledged,
  })),
  answerBy: item.answerBy,
  ...(item.status === "pending_timeout" ? { turnUpAndGo: TURN_UP_AND_GO } : {}),
});

/** Matches a live ticket named in one message (`null` = explicit UTN or corridor did not match any live ticket; `undefined` = no selector). */
function pickTicketFromMessage(live: readonly SavedTicket[], msg: string): SavedTicket | null | undefined {
  const explicitUtn = utnIn(msg);
  if (explicitUtn !== undefined) {
    return live.find(({ utn }) => utn === explicitUtn) ?? null;
  }
  const askedTrip = tripIn(msg, undefined);
  if (askedTrip.from !== null && askedTrip.to !== null && askedTrip.from !== askedTrip.to) {
    return live.find(({ originCrs, destCrs }) => originCrs === askedTrip.from && destCrs === askedTrip.to) ?? null;
  }
  if (askedTrip.from !== null || askedTrip.to !== null) {
    const single = askedTrip.from ?? askedTrip.to;
    const matches = live.filter(({ originCrs, destCrs }) => originCrs === single || destCrs === single);
    if (matches.length === 1) return matches[0];
  }
  return undefined;
}

/** Picks the live vault ticket the passenger is asking about: explicit UTN/corridor, prior change turn, page UTN/corridor, or sole live ticket. */
function pickTicket(
  body: ChatRequest,
  passenger: KnownPassenger | null,
  question: string,
  priorTurns: readonly string[],
) {
  const live = passenger?.savedTickets ?? [];
  if (live.length === 0) return undefined;
  const fromQuestion = pickTicketFromMessage(live, question);
  if (fromQuestion !== undefined) return fromQuestion ?? undefined;
  for (const earlier of priorTurns) {
    const fromEarlier = pickTicketFromMessage(live, earlier);
    if (fromEarlier !== undefined) return fromEarlier ?? undefined;
  }
  return (
    (body.route?.utn === undefined ? undefined : live.find(({ utn }) => utn === body.route?.utn)) ??
    (body.route?.from !== undefined && body.route?.to !== undefined
      ? live.find(({ originCrs, destCrs }) => originCrs === body.route?.from && destCrs === body.route?.to)
      : undefined) ??
    (live.length === 1 ? live[0] : undefined)
  );
}

/** Collects OrderKey-valid reconcileKeys in the latest message and (when relevant) the device's pending orderKey. */
function orderKeysIn(body: ChatRequest, question: string): readonly string[] {
  const found: string[] = [];
  for (const candidate of orderKeysInText(question)) {
    if (isGatewayOrderKey(candidate) && !found.includes(candidate)) found.push(candidate);
    if (found.length >= MAX_KEYS) return found;
  }
  const routeKey = body.route?.orderKey;
  if (routeKey !== undefined && isGatewayOrderKey(routeKey) && !found.includes(routeKey) && WANTS_ORDER_RE.test(question)) {
    found.push(routeKey);
  }
  return found.slice(0, MAX_KEYS);
}

const findDisruptedService = Hera.fn("Gateway.chatDisruptedService")(function* (
  darwin: GatewayClients["darwin"],
  originCrs: string,
  destCrs: string,
  bookedDeparture: string | null,
  isAdvance: boolean,
) {
  if (darwin === undefined) return undefined;
  const from = Schema.decodeUnknownOption(CrsCode)(originCrs);
  const to = Schema.decodeUnknownOption(CrsCode)(destCrs);
  if (Option.isNone(from) || Option.isNone(to)) return undefined;
  return yield* darwin.board({ crs: from.value, to: to.value, rows: 20 }).pipe(
    Effect.map(({ services }) => {
      const disrupted = services.filter((svc) => svc.cancelled || (svc.delay !== null && svc.delay.minutes >= DISRUPTED_MINUTES));
      if (isAdvance && bookedDeparture !== null) {
        return disrupted.find((svc) => svc.scheduledDeparture === bookedDeparture)?.serviceId;
      }
      return (bookedDeparture === null ? undefined : disrupted.find((svc) => svc.scheduledDeparture === bookedDeparture))?.serviceId ?? disrupted[0]?.serviceId;
    }),
    Effect.catch(() => Effect.succeed(undefined)),
  );
});

const resolveAssist = Hera.fn("Gateway.chatAssistLookup")(function* (
  tis: NonNullable<GatewayClients["tis"]>,
  ticket: { readonly utn: string; readonly barcode233: string } | undefined,
  pastedBarcode: string | undefined,
) {
  const barcode = pastedBarcode ?? ticket?.barcode233;
  if (barcode === undefined) return [] as readonly ChatAssistLookup[];
  const knownUtn = pastedBarcode === undefined ? ticket?.utn : undefined;
  const result = yield* tis.readAssist(OPEN_GBR_DEFAULT_ORG_ID, barcode).pipe(
    Effect.flatMap((rows) => {
      const utn = knownUtn ?? rows[0]?.utn;
      if (utn !== undefined) {
        return Effect.succeed({ ok: true as const, utn, requests: rows.map(sanitizeAssist) } satisfies ChatAssistLookup);
      }
      return tis.verifyEticket(barcode).pipe(
        Effect.map((decoded): ChatAssistLookup => ({ ok: true, utn: decoded.utn, requests: [] })),
      );
    }),
    Effect.catch((error): Effect.Effect<ChatAssistLookup> =>
      Effect.succeed({
        ok: false,
        ...(knownUtn === undefined ? {} : { utn: knownUtn }),
        ...refusalOf(error),
      }),
    ),
  );
  return [result] as readonly ChatAssistLookup[];
});

const resolveOrders = Hera.fn("Gateway.chatOrdersLookup")(function* (
  door: ChatAftercareDoor,
  request: Request,
  keys: readonly string[],
) {
  const results: ChatOrderLookup[] = [];
  for (const reconcileKey of keys) {
    const entry = yield* orderStatus({ env: door.env, clients: { tis: door.clients.tis } }, request, reconcileKey).pipe(
      Effect.map(
        (found): ChatOrderLookup => ({
          ok: true,
          reconcileKey: found.reconcileKey,
          status: found.status,
          updatedAt: found.updatedAt,
        }),
      ),
      Effect.catch((error): Effect.Effect<ChatOrderLookup> => {
        const info = refusalOf(error);
        if (info.code === "order_not_found") return Effect.succeed({ ok: true, reconcileKey, status: "unknown" });
        return Effect.succeed({ ok: false, reconcileKey, ...info });
      }),
    );
    results.push(entry);
  }
  return results as readonly ChatOrderLookup[];
});

const resolveRefund = Hera.fn("Gateway.chatRefundLookup")(function* (
  door: ChatAftercareDoor,
  ticket: NonNullable<ReturnType<typeof pickTicket>>,
  question: string,
) {
  const { tis, journey, darwin } = door.clients;
  if (tis === undefined) return [] as readonly ChatRefundQuoteLookup[];
  const outwardUsed = OUTWARD_USED_RE.test(question);
  const wantsDisruption = TRAIN_DISRUPTED_RE.test(question);
  let serviceId: string | undefined;
  if (wantsDisruption && darwin !== undefined) {
    const record = yield* tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, ticket.barcode233).pipe(Effect.catch(() => Effect.succeed(null)));
    if (record !== null) {
      const [from, to] = outwardUsed ? [record.destinationCrs, record.originCrs] : [record.originCrs, record.destinationCrs];
      serviceId = yield* findDisruptedService(
        darwin,
        from,
        to,
        outwardUsed ? null : record.departureTime,
        record.band === null || record.band === "advance",
      );
    }
  }
  const quote = yield* quoteTicketRefund(
    { clients: { darwin, journey, tis, ticketChange: undefined, ticketRefund: undefined } },
    {
      barcode233: ticket.barcode233,
      ...(outwardUsed ? { outwardUsed: true } : {}),
      ...(serviceId === undefined ? {} : { serviceId }),
    },
  ).pipe(
    Effect.map(
      (priced): ChatRefundQuoteLookup => ({
        ok: true,
        utn: priced.utn,
        from: ticket.originCrs,
        to: ticket.destCrs,
        circumstance: priced.circumstance,
        outwardUsed,
        serviceId: serviceId ?? null,
        farePence: priced.farePence,
        alreadyPaidPence: priced.alreadyPaidPence,
        usedOutwardPence: priced.usedOutwardPence,
        grossPence: priced.grossPence,
        adminFeePence: priced.adminFeePence,
        netPence: priced.netPence,
        maxPence: priced.maxPence,
      }),
    ),
    Effect.catch((error): Effect.Effect<ChatRefundQuoteLookup> =>
      Effect.succeed({ ok: false, utn: ticket.utn, ...refusalOf(error) }),
    ),
  );
  return [quote] as readonly ChatRefundQuoteLookup[];
});

interface JourneyWireLeg {
  readonly toc: string | null;
  readonly mode?: string;
  readonly from: { readonly crs: string };
  readonly to: { readonly crs: string };
  readonly departure?: { readonly time: string; readonly dayOffset: number };
  readonly arrival?: { readonly time: string; readonly dayOffset: number };
}

type ChangeCandidateTrain = Omit<PricedTrain, "legs"> & {
  readonly legs: ReadonlyArray<JourneyWireLeg>;
};

interface JourneyWire {
  readonly journeys?: ReadonlyArray<ChangeCandidateTrain>;
}

function changeLegsOf(train: ChangeCandidateTrain): readonly ChatChangeLeg[] {
  const rideLegs: ChatChangeLeg[] = [];
  for (const leg of train.legs) {
    if (leg.toc === null) continue;
    const departs = leg.departure?.time ?? train.departure.time;
    const arrives = leg.arrival?.time ?? train.arrival.time;
    if (!CRS_RE.test(leg.from.crs) || !CRS_RE.test(leg.to.crs) || !CLOCK_EXACT_RE.test(departs) || !CLOCK_EXACT_RE.test(arrives)) {
      continue;
    }
    rideLegs.push({
      from: leg.from.crs,
      to: leg.to.crs,
      operator: normalizeTocCode(leg.toc),
      departs,
      arrives,
      ...(leg.mode === "BUS" ? { replacementBus: true } : {}),
    });
    if (rideLegs.length >= 8) break;
  }
  return rideLegs;
}

function pickChangeOption(
  train: ChangeCandidateTrain,
  record: TicketRecord,
  travelClass: "standard" | "first",
): TicketOption | undefined {
  const kind: TicketOption["kind"] = record.isReturn ? "return" : "single";
  const valid = (train.ticketOptions ?? []).filter(
    (option) => option.kind === kind && option.travelClass === travelClass && option.validForDeparture,
  );
  return (
    valid.find((option) => record.ticketCode !== null && option.ticketCode === record.ticketCode) ??
    valid.find((option) => record.band !== null && option.band === record.band) ??
    valid[0]
  );
}

const searchCandidateTrains = Hera.fn("Gateway.chatChangeTrains")(function* (
  journey: NonNullable<GatewayClients["journey"]>,
  record: TicketRecord,
  date: string,
  departAfter: string,
) {
  const params = new URLSearchParams({
    from: record.originCrs,
    to: record.destinationCrs,
    date,
    departAfter,
    limit: "4",
  });
  if (record.party !== null) {
    params.set("adults", String(record.party.adults));
    params.set("children", String(record.party.children));
    if (record.party.railcard !== null) params.set("railcard", record.party.railcard);
  }
  const wire = yield* journey
    .fetch(new Request(`https://open-gbr-journey.internal/v1/journeys/search?${params.toString()}`, { method: "GET" }))
    .pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.tryPromise({ try: () => response.json() as Promise<JourneyWire>, catch: () => null })
          : Effect.succeed(null),
      ),
      Effect.catch(() => Effect.succeed(null)),
    );
  return (wire?.journeys ?? []).filter((train) => train.departure.dayOffset === 0);
});

const resolveChange = Hera.fn("Gateway.chatChangeLookup")(function* (
  door: ChatAftercareDoor,
  ticket: NonNullable<ReturnType<typeof pickTicket>>,
  changeContext: readonly string[],
) {
  const { tis, journey, darwin } = door.clients;
  if (tis === undefined || journey === undefined) return [] as readonly ChatChangeQuoteLookup[];
  const recordResult = yield* tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, ticket.barcode233).pipe(
    Effect.map((record) => ({ ok: true as const, record })),
    Effect.catch((error) => Effect.succeed({ ok: false as const, ...refusalOf(error) })),
  );
  if (!recordResult.ok) {
    return [{ ok: false, utn: ticket.utn, code: recordResult.code, message: recordResult.message }] as readonly ChatChangeQuoteLookup[];
  }
  const { record } = recordResult;
  if (record.status !== "issued") {
    return [{ ok: false, utn: ticket.utn, code: "ticket_void", message: "This ticket was already refunded or changed" }] as readonly ChatChangeQuoteLookup[];
  }
  if (record.party === null) {
    return [
      { ok: false, utn: ticket.utn, code: "sale_record_incomplete", message: "The sale did not record the train or the passengers, so this cannot be done here" },
    ] as readonly ChatChangeQuoteLookup[];
  }

  const now = londonAt(yield* Clock.currentTimeMillis);
  const askedDate = changeContext
    .map((msg) => dateMentionIn(msg, now.date))
    .find((val): val is string => val !== undefined);
  const askedTimeMatch = changeContext
    .map((msg) => CLOCK_RE.exec(msg))
    .find((m): m is RegExpExecArray => m !== null);
  const askedTime = askedTimeMatch === undefined ? undefined : `${askedTimeMatch[1]!.padStart(2, "0")}:${askedTimeMatch[2]!}`;

  const defaultDate = record.travelDate >= now.date ? record.travelDate : addIsoDays(now.date, 1);
  let targetDate = askedDate ?? defaultDate;
  if (targetDate < now.date || (targetDate === now.date && askedTime !== undefined && askedTime <= now.time)) {
    return [
      { ok: false, utn: ticket.utn, code: "new_train_departed", message: "The new train has already left" },
    ] as readonly ChatChangeQuoteLookup[];
  }
  const sameDayAsOld = targetDate === record.travelDate;
  const floorDepart = targetDate === now.date ? bumpClock(now.time) : undefined;
  const bookedDepart = sameDayAsOld && record.departureTime !== null ? bumpClock(record.departureTime) : undefined;
  const defaultDepart =
    askedTime ??
    (bookedDepart !== undefined && floorDepart !== undefined
      ? bookedDepart > floorDepart
        ? bookedDepart
        : floorDepart
      : (bookedDepart ?? floorDepart ?? "09:00"));
  const classMention = changeContext
    .map((msg) =>
      FIRST_CLASS_RE.test(msg) ? ("first" as const) : STANDARD_CLASS_RE.test(msg) ? ("standard" as const) : undefined,
    )
    .find((val): val is "first" | "standard" => val !== undefined);
  const travelClass: "standard" | "first" = classMention ?? record.travelClass;

  let trains = yield* searchCandidateTrains(journey, record, targetDate, defaultDepart);
  if (trains.length === 0 && askedDate === undefined && askedTime === undefined) {
    targetDate = addIsoDays(targetDate, 1);
    trains = yield* searchCandidateTrains(journey, record, targetDate, "09:00");
  }

  const wantsDisruption = changeContext.some((msg) => TRAIN_DISRUPTED_RE.test(msg));
  const serviceId = wantsDisruption
    ? yield* findDisruptedService(
        darwin,
        record.originCrs,
        record.destinationCrs,
        record.departureTime,
        record.band === null || record.band === "advance",
      )
    : undefined;

  const quotes: ChatChangeQuoteLookup[] = [];
  let firstError: { readonly code: string; readonly message: string } | undefined;
  for (const train of trains) {
    if (quotes.length >= MAX_CHANGE_QUOTES) break;
    if (targetDate === record.travelDate && train.departure.time === record.departureTime && travelClass === record.travelClass && askedTime === undefined) {
      continue;
    }
    const option = pickChangeOption(train, record, travelClass);
    if (option === undefined) continue;
    const legs = changeLegsOf(train);
    const restrictionCode =
      option.restrictionCode !== null && RESTRICTION_CODE_RE.test(option.restrictionCode)
        ? option.restrictionCode
        : undefined;
    const priced = yield* quoteTicketChange(
      { clients: { darwin, journey, tis, ticketChange: undefined, ticketRefund: undefined } },
      {
        barcode233: ticket.barcode233,
        date: targetDate,
        departs: train.departure.time,
        ticketCode: option.ticketCode,
        travelClass: option.travelClass,
        ...(serviceId === undefined ? {} : { serviceId }),
      },
    ).pipe(
      Effect.map(
        (quote): ChatChangeQuoteLookup => ({
          ok: true,
          utn: quote.utn,
          from: record.originCrs,
          to: record.destinationCrs,
          crsRoute: quote.crsRoute,
          date: targetDate,
          departs: train.departure.time,
          arrives: train.arrival.time,
          ticketCode: option.ticketCode,
          ticketName: quote.ticketName,
          travelClass: option.travelClass,
          ...(restrictionCode === undefined ? {} : { restrictionCode }),
          ...(legs.length === 0 ? {} : { legs }),
          circumstance: quote.circumstance,
          serviceId: serviceId ?? null,
          oldFarePence: quote.oldFarePence,
          newFarePence: quote.newFarePence,
          fareDifferencePence: quote.fareDifferencePence,
          adminFeePence: quote.adminFeePence,
          totalDuePence: quote.totalDuePence,
          maxPence: quote.maxPence,
        }),
      ),
      Effect.catch((error) => {
        firstError ??= refusalOf(error);
        return Effect.succeed(null);
      }),
    );
    if (priced !== null) quotes.push(priced);
  }
  if (quotes.length > 0) return quotes as readonly ChatChangeQuoteLookup[];
  return [
    {
      ok: false,
      utn: ticket.utn,
      ...(firstError ?? { code: "no_such_fare", message: "No train at that time sells that ticket" }),
    },
  ] as readonly ChatChangeQuoteLookup[];
});

/** Resolves any read-only Aftercare facts relevant to this turn, or returns `undefined` when none apply. */
export const aftercareForChat = Hera.fn("Gateway.aftercareForChat")(function* (
  door: ChatAftercareDoor,
  request: Request,
  body: ChatRequest,
  passenger: KnownPassenger | null,
) {
  const userTexts = body.messages
    .filter(({ role }) => role === "user")
    .map(({ content }) => content)
    .toReversed();
  const question = userTexts[0] ?? "";
  const changeContext = changeThreadOf(userTexts, (msg) => WANTS_CHANGE_RE.test(msg));
  const ticket = pickTicket(body, passenger, question, changeContext.slice(1));
  const pastedBarcode = BARCODE_RE.exec(question)?.[0];
  const orderKeys = orderKeysIn(body, question);

  const wantsAssist =
    door.clients.tis !== undefined &&
    (ticket !== undefined || pastedBarcode !== undefined) &&
    (WANTS_ASSIST_RE.test(question) || (body.route?.page === "tickets" && WANTS_TICKET_STATUS_RE.test(question)));
  const wantsOrders = orderKeys.length > 0 && door.clients.tis !== undefined;
  const wantsRefund = door.clients.tis !== undefined && ticket !== undefined && WANTS_REFUND_RE.test(question);
  const wantsChange =
    door.clients.tis !== undefined && door.clients.journey !== undefined && ticket !== undefined && changeContext.length > 0;

  if (!wantsAssist && !wantsOrders && !wantsRefund && !wantsChange) return undefined;

  const [assist, orders, refundQuotes, changeQuotes] = yield* Effect.all(
    [
      wantsAssist ? resolveAssist(door.clients.tis!, ticket, pastedBarcode) : Effect.succeed([] as readonly ChatAssistLookup[]),
      wantsOrders ? resolveOrders(door, request, orderKeys) : Effect.succeed([] as readonly ChatOrderLookup[]),
      wantsRefund ? resolveRefund(door, ticket!, question) : Effect.succeed([] as readonly ChatRefundQuoteLookup[]),
      wantsChange ? resolveChange(door, ticket!, changeContext) : Effect.succeed([] as readonly ChatChangeQuoteLookup[]),
    ],
    { concurrency: "unbounded" },
  );

  const snapshot: AftercareSnapshot = {
    ...(assist.length > 0 ? { assist } : {}),
    ...(orders.length > 0 ? { orders } : {}),
    ...(refundQuotes.length > 0 ? { refundQuotes } : {}),
    ...(changeQuotes.length > 0 ? { changeQuotes } : {}),
  };
  return Object.keys(snapshot).length === 0 ? undefined : snapshot;
});
