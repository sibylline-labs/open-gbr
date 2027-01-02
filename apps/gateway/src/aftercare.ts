/**
 * Refunds and changes of tickets already issued. `open-gbr-tis` holds the rules and the money. This module settles what
 * the ledger has to take on trust.
 *
 * Invariants:
 *  - A passenger says which ticket, which train and which fare. Whose fault it is, whether the train has gone, who the
 *    ticket is for, what a used half cost and what a new ticket costs are worked out here. A request that sends any of them
 *    is refused.
 *  - The signed barcode proves the ticket, and the ledger says what it was sold for. Nothing about it is read from the request.
 *  - No money door is called before `verifyMandate` has passed for that ticket and amount. The request is signed last.
 *  - One Mandate moves money once. The same one again gets the first receipt, so a lost reply is safe to ask for again.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import {
  type AftercareCircumstance,
  CrsCode,
  formatGbp,
  linkedOriginLeadMinutes,
  mintPence,
  orderPickupHash,
  orderPickupSecret,
  type TicketOption,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  usedOutwardPence,
  ZERO_PENCE,
} from "@open-gbr/rail-core";
import { attestTicketRequest } from "../../tis/src/attestation.ts";
import { OPEN_GBR_DEFAULT_ORG_ID, type QuotedTicketInput, type TicketParty, type TicketRecord } from "../../tis/src/contract.ts";
import {
  AFTERCARE_PATHS,
  boardRouteOf,
  type BookTicketOptions,
  type BookingDoor,
  ClaimCodes,
  ClockTime,
  DelayRepayClaim,
  deriveSequence9,
  FareCodes,
  londonAt,
  readJsonBody,
  tisUnavailable,
  trainOnBoard,
  TravelDate,
} from "./booking.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import { journeyUnavailable, lookUpCorridor, normalizeTocCode } from "@open-gbr/rail-tools";
import { formatCrsRoute, gatewaySigningKey, presentedSignatures, verifyMandate } from "./mandate.ts";

const SERVICE = "open-gbr-gateway";
/** A train this late counts as disrupted: the lowest Delay Repay band. A minute's delay must not open every Advance fare. */
const DISRUPTED_MINUTES = 15;
const BY_CHOICE: AftercareCircumstance = "passenger_choice";
const DISRUPTION: AftercareCircumstance = "disruption";

const AFTERCARE_PATH_SET: ReadonlySet<string> = new Set(AFTERCARE_PATHS);
export const isAftercarePath = (pathname: string): boolean => AFTERCARE_PATH_SET.has(pathname);

export interface AftercareEnv {
  /**
   * The same value `open-gbr-tis` holds. Without it nothing is refunded or changed.
   * @pragma:key srn:secret:open-gbr-gateway/TIS_ATTESTATION_KEY
   */
  readonly TIS_ATTESTATION_KEY?: string;
}

export interface AftercareDoor {
  readonly env: BookingDoor["env"] & AftercareEnv;
  readonly clients: Pick<GatewayClients, "darwin" | "journey" | "ticketChange" | "ticketRefund" | "tis">;
}

export const AftercareCodes = HeraError.codes("open_gbr", {
  ticket_void: { status: 409, publicMessage: "This ticket was already refunded or changed" },
  advance_not_refundable: { status: 409, publicMessage: "An Advance ticket is refunded only when its train is cancelled or late" },
  ticket_already_valid: { status: 409, publicMessage: "A refund has to be asked for before the first day the ticket is valid" },
  nothing_to_refund: { status: 409, publicMessage: "Nothing is left to refund on this ticket after what was used, paid back and the fee" },
  already_departed: { status: 409, publicMessage: "The train this ticket was for has left, so it cannot be changed" },
  ticket_has_payouts: { status: 409, publicMessage: "This ticket has had money paid back on it, so it cannot be changed" },
  train_not_disrupted: { status: 409, publicMessage: "That train is not cancelled or 15 minutes late" },
  sale_record_incomplete: { status: 409, publicMessage: "The sale did not record the train or the passengers, so this cannot be done here" },
  other_train: { status: 409, publicMessage: "This ticket was not for that train" },
  not_a_return: { status: 409, publicMessage: "This ticket has no return half" },
  used_fare_unknown: { status: 409, publicMessage: "The half that was used cannot be priced, so the rest cannot be refunded here" },
  new_train_departed: { status: 409, publicMessage: "The new train has already left" },
});

// ── what a passenger may say ──────────────────────────────────────────────────────────────────────────────────────────

const onTicket = {
  barcode233: DelayRepayClaim.fields.barcode233,
  /** The passenger's train on today's board, when it is cancelled or late. The board decides whether it is. */
  serviceId: Schema.optionalKey(DelayRepayClaim.fields.serviceId),
  /** Where the train actually departed, when diverted to a terminal linked to the ticket's origin. */
  boardAt: DelayRepayClaim.fields.boardAt,
  /** Where the train actually arrived, when diverted to a terminal linked to the ticket's destination. */
  alightAt: DelayRepayClaim.fields.alightAt,
};
const refund = {
  ...onTicket,
  /** True when the outward half of a return was travelled. Then only the return half is refunded. */
  outwardUsed: Schema.optionalKey(Schema.Boolean),
};
const change = {
  ...onTicket,
  date: TravelDate,
  /** When the new train leaves. */
  departs: ClockTime,
  ticketCode: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{3}$/u)),
  travelClass: Schema.optionalKey(Schema.Literals(["standard", "first"])),
};
const signed = { mandate: Schema.optionalKey(Schema.Unknown) };

/** Closed, so that a `circumstance`, a price or anything else a caller adds is refused and not dropped. */
export const RefundQuoteRequest = HeraSchema.closedStruct(refund);
export const RefundTicketRequest = HeraSchema.closedStruct({ ...refund, ...signed });
export const ChangeQuoteRequest = HeraSchema.closedStruct(change);
export const ChangeTicketRequest = HeraSchema.closedStruct({ ...change, ...signed });
type RefundAsk = typeof RefundQuoteRequest.Type;
type ChangeAsk = typeof ChangeQuoteRequest.Type;

// ── what the gateway finds out ────────────────────────────────────────────────────────────────────────────────────────

const londonNow = Effect.map(Clock.currentTimeMillis, londonAt);

const routeOf = Hera.fn("Gateway.routeOf")(function* ({ originCrs, destinationCrs }: TicketRecord) {
  return {
    from: yield* HeraSchema.decode(CrsCode, originCrs),
    to: yield* HeraSchema.decode(CrsCode, destinationCrs),
  };
});

const CLOCK_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/u;

interface ResolvedBoardRoute {
  readonly sold: { readonly from: CrsCode; readonly to: CrsCode };
  readonly board: { readonly from: CrsCode; readonly to: CrsCode };
  readonly boardAt?: CrsCode;
  readonly alightAt?: CrsCode;
}

const rejectSelfCollapsed = (ask: Pick<RefundAsk, "boardAt" | "alightAt">) =>
  ask.boardAt !== undefined && ask.boardAt === ask.alightAt ? ClaimCodes.make("station_not_linked") : Effect.void;

const resolveAftercareBoard = Hera.fn("Gateway.resolveAftercareBoard")(function* (
  record: TicketRecord,
  leg: "outward" | "return",
  ask: Pick<RefundAsk, "boardAt" | "alightAt">,
) {
  const { from, to } = yield* routeOf(record);
  const sold = leg === "outward" ? { from, to } : { from: to, to: from };
  const diverted = {
    ...(ask.boardAt === undefined ? {} : { boardAt: ask.boardAt }),
    ...(ask.alightAt === undefined ? {} : { alightAt: ask.alightAt }),
  };
  const board = yield* boardRouteOf({ ...sold, ...diverted });
  return { sold, board, ...diverted } satisfies ResolvedBoardRoute;
});

function addClockMinutes(clock: string, deltaMinutes: number): string | null {
  const match = CLOCK_HHMM_RE.exec(clock);
  if (match === null) return null;
  const total = (((Number(match[1]) * 60 + Number(match[2]) + deltaMinutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * True when a Darwin train's `scheduledDeparture` matches the ticket's booked departure time.
 * Ordinary tickets (`boardFrom === soldFrom`) require an exact match. On a diverted origin linked
 * to `soldFrom`, a planned `startWithLink` ticket records the link-start time (`train - lead`)
 * while an unplanned diversion records the train's own departure time.
 */
export function matchesBookedDeparture(
  soldFrom: CrsCode,
  boardFrom: CrsCode,
  booked: string,
  scheduledDeparture: string,
): boolean {
  if (scheduledDeparture === booked) return true;
  if (boardFrom === soldFrom) return false;
  const lead = linkedOriginLeadMinutes(soldFrom, boardFrom);
  return lead !== null && addClockMinutes(booked, lead) === scheduledDeparture;
}

/** Advance rules hold a ticket to one train. A sale with no band on record follows them. */
const isAdvance = ({ band }: TicketRecord): boolean => band === null || band === "advance";

/** Whether the railway let this passenger down, by Darwin's word. Never by the passenger's. */
const circumstanceOf = Hera.fn("Gateway.circumstanceOf")(function* (
  { darwin }: AftercareDoor["clients"],
  record: TicketRecord,
  leg: "outward" | "return",
  route: ResolvedBoardRoute,
  serviceId: string | undefined,
) {
  if (serviceId === undefined) return BY_CHOICE;
  if (darwin === undefined) return yield* HeraError.serviceUnavailable("Live train times are not configured");
  const { service } = yield* trainOnBoard(
    darwin,
    {
      from: route.sold.from,
      to: route.sold.to,
      ...(route.boardAt === undefined ? {} : { boardAt: route.boardAt }),
      ...(route.alightAt === undefined ? {} : { alightAt: route.alightAt }),
      leg,
      serviceId,
    },
    { startDateIso: record.travelDate },
  );
  const booked = leg === "outward" ? record.departureTime : null;
  if (isAdvance(record) && booked === null) return yield* AftercareCodes.make("sale_record_incomplete");
  if (isAdvance(record) && booked !== null && !matchesBookedDeparture(route.sold.from, route.board.from, booked, service.scheduledDeparture)) {
    return yield* AftercareCodes.make("other_train");
  }
  const late = service.delay !== null && service.delay.minutes >= DISRUPTED_MINUTES;
  if (!service.cancelled && !late) return yield* AftercareCodes.make("train_not_disrupted");
  return DISRUPTION;
});

/** Whether the booked train has gone. A late one has not, while the live board still lists it. */
const hasDeparted = Hera.fn("Gateway.hasDeparted")(function* (
  { darwin }: AftercareDoor["clients"],
  record: TicketRecord,
  route: ResolvedBoardRoute,
) {
  const { travelDate, departureTime } = record;
  const now = yield* londonNow;
  if (travelDate !== now.date) return travelDate < now.date;
  if (departureTime === null) return true;
  if (departureTime > now.time) return false;
  if (darwin === undefined) return true;
  return yield* darwin.board({ crs: route.board.from, to: route.board.to, rows: 20 }).pipe(
    Effect.map(
      ({ source, services }) =>
        source !== "live" ||
        !services.some(
          (train) =>
            matchesBookedDeparture(route.sold.from, route.board.from, departureTime, train.scheduledDeparture) &&
            !train.cancelled,
        ),
    ),
    Effect.catch(() => Effect.succeed(true)),
  );
});

/** What the outward half of a part-used return is worth, from today's fares for the train it was sold for. */
const priceUsedOutward = Hera.fn("Gateway.priceUsedOutward")(function* (
  clients: AftercareDoor["clients"],
  record: TicketRecord,
) {
  if (clients.journey === undefined) return yield* journeyUnavailable();
  const { from, to } = yield* routeOf(record);
  const { train } = yield* lookUpCorridor(clients, {
    from,
    to,
    date: record.travelDate,
    departAfter: record.departureTime ?? "00:00",
    limit: 1,
  }).pipe(Effect.catch((error) => (error.httpStatus >= 500 ? Effect.fail(error) : AftercareCodes.make("used_fare_unknown"))));
  const fares = (train.ticketOptions ?? []).filter(({ travelClass }) => travelClass === record.travelClass);
  const bought = fares.find(({ kind, ticketCode }) => kind === "return" && ticketCode === record.ticketCode);
  // Cheapest first. A train may sell two singles in one band, and the lower of them would refund too much.
  const singles = fares.filter(({ kind, band, validForDeparture }) => kind === "single" && band !== "advance" && validForDeparture);
  const single = singles.findLast(({ band }) => band === record.band) ?? singles.at(-1);
  if (bought === undefined || single === undefined) return yield* AftercareCodes.make("used_fare_unknown");
  return usedOutwardPence({
    paidPence: record.totalPence,
    singlePence: yield* mintPence(single.amountPence),
    returnPence: yield* mintPence(bought.amountPence),
  });
});

/** The new train and fare, at this gateway's own price, for the people the old ticket was sold to. */
const priceReplacement = Hera.fn("Gateway.priceReplacement")(function* (
  clients: AftercareDoor["clients"],
  record: TicketRecord,
  { adults, children, railcard }: TicketParty,
  { date, departs, ticketCode, travelClass = "standard" }: ChangeAsk,
) {
  const now = yield* londonNow;
  if (date < now.date || (date === now.date && departs <= now.time)) return yield* AftercareCodes.make("new_train_departed");
  const { from, to } = yield* routeOf(record);
  const childOnly = adults === 0 && children > 0;
  const { split, train } = yield* lookUpCorridor(clients, {
    from,
    to,
    date,
    departAfter: departs,
    limit: 1,
    adults: Math.max(1, adults),
    children,
    ...(railcard === null ? {} : { railcard }),
  });
  const kind: TicketOption["kind"] = record.isReturn ? "return" : "single";
  // Cheapest first, as the journey service lists them.
  const fare =
    split.departureTime === departs
      ? train.ticketOptions?.find(
          (option) =>
            option.ticketCode === ticketCode &&
            option.travelClass === travelClass &&
            option.kind === kind &&
            option.validForDeparture,
        )
      : undefined;
  if (fare === undefined) return yield* FareCodes.make("no_such_fare");
  return {
    fare,
    farePence: yield* mintPence(childOnly ? fare.childUnitPence * children : fare.partyTotalPence),
    tocCode: split.operatorCode,
  };
});

const readRecord = Hera.fn("Gateway.readRecord")(function* ({ tis }: AftercareDoor["clients"], barcode233: string) {
  if (tis === undefined) return yield* tisUnavailable();
  return { tis, record: yield* tis.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, barcode233) };
});

/** A dead ticket has nothing to price. It can still be asked about with the Mandate that ended it. */
const isVoid = ({ status }: TicketRecord): boolean => status !== "issued";

const attestationKey = ({ TIS_ATTESTATION_KEY }: AftercareEnv) => gatewaySigningKey(TIS_ATTESTATION_KEY);

/**
 * The ledger knows this Mandate's receipt, or the ticket was ended by another. Only those two refusals say so: a 403 means
 * the two Workers hold different keys, and calling the ticket void would hide a receipt that is still there.
 */
const orVoid = (record: TicketRecord) => (error: HeraError) =>
  isVoid(record) && (error.httpStatus === 400 || error.httpStatus === 409) ? AftercareCodes.make("ticket_void") : Effect.fail(error);

// ── refunds ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const priceRefund = Hera.fn("Gateway.priceRefund")(function* (
  clients: AftercareDoor["clients"],
  tis: NonNullable<GatewayClients["tis"]>,
  record: TicketRecord,
  { outwardUsed = false, serviceId }: RefundAsk,
  route: ResolvedBoardRoute,
) {
  if (outwardUsed && !record.isReturn) return yield* AftercareCodes.make("not_a_return");
  const circumstance = yield* circumstanceOf(clients, record, outwardUsed ? "return" : "outward", route, serviceId);
  const usedPence = outwardUsed ? yield* priceUsedOutward(clients, record) : undefined;
  const request = {
    utn: record.utn,
    circumstance,
    ...(usedPence === undefined ? {} : { usedOutwardFarePence: usedPence }),
  };
  const quote = yield* tis.quoteRefund(OPEN_GBR_DEFAULT_ORG_ID, request);
  if (!quote.refundable) return yield* AftercareCodes.make(quote.reason);
  return { request, quote, usedPence: usedPence ?? ZERO_PENCE };
});

/** What a refund would pay. Nothing moves. */
export const quoteTicketRefund = Hera.fn("Gateway.quoteTicketRefund")(function* ({ clients }: Pick<AftercareDoor, "clients">, ask: RefundAsk) {
  yield* rejectSelfCollapsed(ask);
  const { tis, record } = yield* readRecord(clients, ask.barcode233);
  const route = yield* resolveAftercareBoard(record, ask.outwardUsed ? "return" : "outward", ask);
  if (isVoid(record)) return yield* AftercareCodes.make("ticket_void");
  const { request, quote, usedPence } = yield* priceRefund(clients, tis, record, ask, route);
  return {
    utn: record.utn,
    circumstance: request.circumstance,
    farePence: quote.farePence,
    alreadyPaidPence: quote.alreadyPaidPence,
    usedOutwardPence: usedPence,
    grossPence: quote.grossPence,
    adminFeePence: quote.adminFeePence,
    netPence: quote.netPence,
    netDisplay: formatGbp(quote.netPence),
    /** What the Mandate's `max_pence` has to reach. */
    maxPence: quote.netPence,
  };
});

/** Ends a ticket and pays back what the rules allow, against a `rail:ticket_refund` Mandate. */
export const refundTicket = Hera.fn("Gateway.refundTicket")(function* (
  { env, clients }: AftercareDoor,
  { mandate, ...ask }: typeof RefundTicketRequest.Type,
  options: BookTicketOptions = {},
) {
  yield* rejectSelfCollapsed(ask);
  const { tis, record } = yield* readRecord(clients, ask.barcode233);
  const route = yield* resolveAftercareBoard(record, ask.outwardUsed ? "return" : "outward", ask);
  const { utn } = record;
  const priced = isVoid(record) ? null : yield* priceRefund(clients, tis, record, ask, route);
  const verified = yield* verifyMandate({
    ...options,
    proof: mandate,
    onTicket: { action: "ticket_refund", utn },
    crsRoute: `${record.originCrs}-${record.destinationCrs}`,
    farePence: priced?.quote.netPence ?? ZERO_PENCE,
  });
  const key = yield* attestationKey(env);
  const { ticketRefund } = clients;
  if (ticketRefund === undefined) return yield* tisUnavailable();
  const request = yield* attestTicketRequest(key, "refund", OPEN_GBR_DEFAULT_ORG_ID, {
    ...(priced?.request ?? { utn, circumstance: BY_CHOICE }),
    refundReconcileKey: `refund:${verified.rootDigest}`,
    mandate: { mandateId: verified.mandateId, maxPence: verified.maxPence, ticketUtn: utn },
  });
  const receipt = yield* ticketRefund.refund(OPEN_GBR_DEFAULT_ORG_ID, request).pipe(Effect.catch(orVoid(record)));
  return { ok: true as const, mode: "test-unaccredited" as const, ...receipt, netRefundDisplay: formatGbp(receipt.netRefundPence) };
});

// ── changes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const priceChange = Hera.fn("Gateway.priceChange")(function* (
  clients: AftercareDoor["clients"],
  tis: NonNullable<GatewayClients["tis"]>,
  record: TicketRecord,
  ask: ChangeAsk,
  route: ResolvedBoardRoute,
) {
  if (record.paidBackPence > ZERO_PENCE) return yield* AftercareCodes.make("ticket_has_payouts");
  if (record.party === null) return yield* AftercareCodes.make("sale_record_incomplete");
  const circumstance = yield* circumstanceOf(clients, record, "outward", route, ask.serviceId);
  // A train on the board as cancelled or late is one the passenger has not been carried on.
  const departed = circumstance === BY_CHOICE && (yield* hasDeparted(clients, record, route));
  if (departed) return yield* AftercareCodes.make("already_departed");
  const replacement = yield* priceReplacement(clients, record, record.party, ask);
  const quote = yield* tis.quoteChange(OPEN_GBR_DEFAULT_ORG_ID, {
    utn: record.utn,
    newFarePence: replacement.farePence,
    circumstance,
    departed,
  });
  if (!quote.changeable) return yield* AftercareCodes.make(quote.reason);
  return { circumstance, departed, replacement, quote };
});

/** What a change would cost. Nothing moves, and no seat is held. */
export const quoteTicketChange = Hera.fn("Gateway.quoteTicketChange")(function* ({ clients }: Pick<AftercareDoor, "clients">, ask: ChangeAsk) {
  yield* rejectSelfCollapsed(ask);
  const { tis, record } = yield* readRecord(clients, ask.barcode233);
  const route = yield* resolveAftercareBoard(record, "outward", ask);
  if (isVoid(record)) return yield* AftercareCodes.make("ticket_void");
  const { circumstance, replacement, quote } = yield* priceChange(clients, tis, record, ask, route);
  return {
    utn: record.utn,
    crsRoute: formatCrsRoute(route.sold.from, route.sold.to),
    circumstance,
    ticketName: replacement.fare.description,
    band: replacement.fare.band,
    oldFarePence: quote.oldFarePence,
    newFarePence: quote.newFarePence,
    fareDifferencePence: quote.fareDifferencePence,
    adminFeePence: quote.adminFeePence,
    totalDuePence: quote.totalDuePence,
    totalDueDisplay: formatGbp(quote.totalDuePence),
    /** What the Mandate's `max_pence` has to reach. */
    maxPence: quote.totalDuePence,
  };
});

/** Swaps a ticket for one on another train, against a `rail:ticket_change` Mandate. */
export const changeTicket = Hera.fn("Gateway.changeTicket")(function* (
  { env, clients }: AftercareDoor,
  { mandate, ...ask }: typeof ChangeTicketRequest.Type,
  options: BookTicketOptions = {},
) {
  yield* rejectSelfCollapsed(ask);
  const { tis, record } = yield* readRecord(clients, ask.barcode233);
  const route = yield* resolveAftercareBoard(record, "outward", ask);
  const { utn, originCrs, destinationCrs, party } = record;
  const { date, departs, ticketCode, travelClass = "standard" } = ask;
  const crsRoute = `${originCrs}-${destinationCrs}`;
  const priced = isVoid(record) ? null : yield* priceChange(clients, tis, record, ask, route);
  const verified = yield* verifyMandate({
    ...options,
    proof: mandate,
    onTicket: { action: "ticket_change", utn },
    crsRoute,
    farePence: priced?.quote.totalDuePence ?? ZERO_PENCE,
  });
  const key = yield* attestationKey(env);
  const { ticketChange } = clients;
  if (ticketChange === undefined) return yield* tisUnavailable();

  // The price is left out: the same Mandate for the same train is the same change, whatever the fare has done since.
  const sequence9 = yield* deriveSequence9(`${verified.rootDigest}:${utn}:${date}:${departs}:${ticketCode}:${travelClass}`);
  const tocCode = normalizeTocCode(priced?.replacement.tocCode);
  const reconcileKey = `change:${verified.rootDigest}`;
  // The ledger may finish this change after the reply is gone, and the old ticket is then void.
  const signatures = yield* presentedSignatures(mandate, options.httpRequest);
  const pickupSecret = yield* Effect.promise(() => orderPickupSecret(signatures, reconcileKey));
  const pickupHash = yield* Effect.promise(() => orderPickupHash(pickupSecret));
  const quote: QuotedTicketInput = {
    reconcileKey,
    pickupHash,
    sequence9,
    couponType: record.isReturn ? "return" : "single",
    validDate: date,
    fulfilmentMethod: "eticket",
    retailerId: SERVICE,
    isReturnTicket: record.isReturn,
    delayRepayScheme: record.delayRepayScheme,
    travelClass,
    ticketCode,
    departureTime: departs,
    ...(party === null ? {} : { party }),
    ...(priced === null ? {} : { ticketBand: priced.replacement.fare.band }),
    // A dead ticket is only ever answered with the receipt it has, so there is no fare to share out.
    legs:
      priced === null
        ? []
        : [
            {
              originCrs,
              destinationCrs,
              farePence: priced.replacement.farePence,
              ticketType: ticketCode,
              tocShares: [{ tocCode, weight: 1 }],
            },
          ],
    seatReservation: {
      holdId: `rars2:${sequence9}`,
      trainKey: `${tocCode}:${date}:${departs}:${crsRoute}`,
      seats: party === null ? 1 : party.adults + party.children,
    },
  };
  const request = yield* attestTicketRequest(key, "change", OPEN_GBR_DEFAULT_ORG_ID, {
    utn,
    quote,
    circumstance: priced?.circumstance ?? BY_CHOICE,
    departed: priced?.departed ?? false,
    mandate: {
      mandateId: verified.mandateId,
      maxPence: verified.maxPence,
      ticketUtn: utn,
      allowedOriginCrs: originCrs,
      allowedDestinationCrs: destinationCrs,
    },
  });
  options.onOrder?.({ reconcileKey, pickupSecret });
  const { ticket, ...receipt } = yield* ticketChange
    .change(OPEN_GBR_DEFAULT_ORG_ID, request)
    .pipe(Effect.catch(orVoid(record)));
  return {
    ok: true as const,
    mode: "test-unaccredited" as const,
    ...receipt,
    totalDueDisplay: formatGbp(receipt.totalDuePence),
    ticket: {
      utn: ticket.utn,
      barcode233: ticket.barcode.payload,
      ...(ticket.returnBarcode === undefined ? {} : { returnBarcode233: ticket.returnBarcode.payload }),
      watermarkBanner: TEST_UNACCREDITED_WATERMARK_BANNER,
      from: ticket.originCrs,
      to: ticket.destinationCrs,
      date,
      departs,
      ticketCode,
      travelClass,
      farePence: ticket.totalPence,
      fareDisplay: formatGbp(ticket.totalPence),
    },
  };
});

/** For the web Worker only. The public door refuses these paths, as it does every ticket route. */
export function makeAftercareRoutes(door: AftercareDoor, options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {}) {
  const read = <S extends Schema.Decoder<unknown, never>>(request: Request, schema: S) =>
    Effect.gen(function* () {
      const { rawBody, parsed } = yield* readJsonBody(request);
      return [yield* HeraSchema.decode(schema, parsed), { ...options, httpRequest: request, rawBody }] as const;
    });
  const route = { method: "POST", service: SERVICE } as const;
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        ...route,
        name: "Gateway.quoteTicketRefund",
        path: "/v1/tickets/refund/quote",
        handler: ({ request }) => Effect.flatMap(read(request, RefundQuoteRequest), ([ask]) => quoteTicketRefund(door, ask)),
      }),
      Hera.publicRoute({
        ...route,
        name: "Gateway.refundTicket",
        path: "/v1/tickets/refund",
        handler: ({ request }) => Effect.flatMap(read(request, RefundTicketRequest), (asked) => refundTicket(door, ...asked)),
      }),
      Hera.publicRoute({
        ...route,
        name: "Gateway.quoteTicketChange",
        path: "/v1/tickets/change/quote",
        handler: ({ request }) => Effect.flatMap(read(request, ChangeQuoteRequest), ([ask]) => quoteTicketChange(door, ask)),
      }),
      Hera.publicRoute({
        ...route,
        name: "Gateway.changeTicket",
        path: "/v1/tickets/change",
        handler: ({ request }) => Effect.flatMap(read(request, ChangeTicketRequest), (asked) => changeTicket(door, ...asked)),
      }),
    ]),
  );
}
