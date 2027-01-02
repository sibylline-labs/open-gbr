/** What a sale and a change both ask of the rail before the ledger commits a ticket. */
import { Effect } from "effect";
import type { HeraSqlClient } from "@sibylline-labs/hera";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { buildTestRsps3001Header, TICKET_BANDS, type Pence } from "../../../packages/rail-core/src/index.ts";
import type { QuotedTicketInput } from "./contract.ts";
import { londonPurchaseClock } from "./ledger-writes.ts";
import { Rars2Port, Rars2PortError, RcsPort, RspSigningPort, TisLedgerError, TisValidationError, TodPort } from "./ports.ts";

/** A rail that has said nothing for this long has given no clear answer. Without a limit its order would never be tried again. */
const RAIL_LIMIT = "10 seconds";
const inTime = <A, E, R>(rail: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(rail, {
    duration: RAIL_LIMIT,
    orElse: () => Effect.fail(new Rars2PortError({ reasonCode: "rail_timeout", retryable: true })),
  });

/** Reads the route and the unaccredited `ZZ` header off a quote, and asks RCS whether it may be fulfilled this way. */
export const checkSellable = heraFn("Tis.checkSellable")(function* (quote: QuotedTicketInput) {
  const firstLeg = quote.legs[0];
  const lastLeg = quote.legs.at(-1);
  if (firstLeg === undefined || lastLeg === undefined) {
    return yield* new TisValidationError({ reason: "at least one journey leg is required" });
  }
  // `null` and a missing band both mean the sale did not record one.
  if (quote.ticketBand != null && !TICKET_BANDS.includes(quote.ticketBand)) {
    return yield* new TisValidationError({ reason: `ticketBand must be one of ${TICKET_BANDS.join(", ")}` });
  }
  const { originCrs } = firstLeg;
  const { destinationCrs } = lastLeg;
  const header = yield* Effect.try({
    try: () => buildTestRsps3001Header({ sequence9: quote.sequence9, couponType: quote.couponType }),
    catch: () => new TisValidationError({ reason: "RSPS3001 UTN sequence9 must be exactly 9 alphanumeric characters" }),
  });
  const rcs = yield* inTime(
    (yield* RcsPort).checkFulfilmentEligibility({
      originCrs,
      destinationCrs,
      ticketType: firstLeg.ticketType,
      fulfilmentMethod: quote.fulfilmentMethod,
      retailerId: quote.retailerId,
    }),
  );
  if (!rcs.permitted) {
    return yield* new TisLedgerError({ reason: rcs.reason ?? `RCS denied fulfilment (${rcs.ruleRef})` });
  }
  return { header, originCrs, destinationCrs };
});

/**
 * Reserves the seat, signs the barcode and issues a collection reference, in that order. A call that timed
 * out after it took effect is looked up, never sent again. The caller runs `giveBackRail` if this or its
 * commit fails.
 */
export const reserveAndSign = (input: RailOrder) => inTime(askRail(input));

interface RailOrder {
  readonly quote: QuotedTicketInput;
  readonly header: ReturnType<typeof buildTestRsps3001Header>;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: Pence;
  /** Sale/exchange timestamp in epoch ms; encodes real Europe/London purchase date and time in the barcode. */
  readonly nowMs: number;
  /** An earlier attempt may have taken these already, so the rail is asked what it has first. */
  readonly resume?: boolean;
}

const askRail = heraFn("Tis.reserveAndSign")(function* (input: RailOrder) {
  const { quote, header, originCrs, destinationCrs, farePence, nowMs, resume = false } = input;
  const rars2 = yield* Rars2Port;
  const tod = yield* TodPort;
  const signer = yield* RspSigningPort;

  const seat = quote.seatReservation;
  const taken = seat && resume ? yield* rars2.getHold(seat.holdId) : null;
  if (seat && !taken?.active) {
    yield* rars2.reserveSeat(seat).pipe(
      Effect.asVoid,
      Effect.catch((err) =>
        err.reasonCode === "timeout_after_mutation"
          ? Effect.flatMap(rars2.getHold(seat.holdId), (held) => (held?.active ? Effect.void : Effect.fail(err)))
          : Effect.fail(err),
      ),
    );
  }

  const { purchaseDate, purchaseTimeMinutes } = londonPurchaseClock(nowMs);
  const passengerType = quote.party && quote.party.adults === 0 && quote.party.children > 0 ? "child" : "adult";
  const outwardCouponType = quote.isReturnTicket ? "outward" : quote.couponType;
  const signBase = {
    utn: header.utn,
    issuingSystemId: header.issuingSystemId,
    farePence,
    validDate: quote.validDate,
    passengerType,
    purchaseDate,
    purchaseTimeMinutes,
    ...(quote.travelClass === undefined ? {} : { travelClass: quote.travelClass }),
    ...(quote.ticketCode === undefined ? {} : { ticketCode: quote.ticketCode }),
    ...(quote.party?.railcard == null ? {} : { railcard: quote.party.railcard }),
  } as const;

  const barcode = yield* signer.signType06Barcode({
    ...signBase,
    originCrs,
    destinationCrs,
    couponType: outwardCouponType,
  });
  const returnBarcode = quote.isReturnTicket
    ? yield* signer.signType06Barcode({
        ...signBase,
        originCrs: destinationCrs,
        destinationCrs: originCrs,
        couponType: "return",
      })
    : undefined;
  const signed = {
    barcode,
    ...(returnBarcode === undefined ? {} : { returnBarcode }),
  };

  const rars2HoldId = seat?.holdId ?? null;
  if (quote.fulfilmentMethod !== "tod") return { rars2HoldId, ...signed, todCtr: null };

  const { reconcileKey } = quote;
  const given = resume ? yield* tod.lookupCollectionRef(reconcileKey) : null;
  if (given?.status === "issued") return { rars2HoldId, ...signed, todCtr: given.ctr };
  const collection = yield* tod
    .issueCollectionRef({ reconcileKey, utn: header.utn, originCrs, destinationCrs, farePence })
    .pipe(
      Effect.catch((err) =>
        err.reasonCode === "timeout_after_mutation"
          ? Effect.flatMap(tod.lookupCollectionRef(reconcileKey), (found) =>
              found?.status === "issued" ? Effect.succeed(found) : Effect.fail(err),
            )
          : Effect.fail(err),
      ),
    );
  if (collection.status !== "issued") return yield* new TisLedgerError({ reason: "collection_reference_cancelled" });
  return { rars2HoldId, ...signed, todCtr: collection.ctr };
});

/**
 * Gives back the seat and the collection reference a sale or change took without committing. Whatever a
 * ticket has stays with it. Fails when the rail kept either one, having asked for both.
 */
export const giveBackRail = heraFn("Tis.giveBackRail")(function* (db: HeraSqlClient, quote: QuotedTicketInput) {
  const seat = yield* Effect.exit(inTime(releaseSeat(db, quote.seatReservation?.holdId)));
  yield* inTime(cancelCollection(db, quote.reconcileKey));
  yield* seat;
});

const releaseSeat = heraFn("Tis.releaseSeat")(function* (db: HeraSqlClient, holdId: string | undefined) {
  if (holdId === undefined) return;
  const owners = yield* db.query("SELECT 1 FROM tis_tickets WHERE rars2_hold_id = ?", [holdId]);
  if (owners.length === 0) yield* (yield* Rars2Port).releaseSeat(holdId);
});

const cancelCollection = heraFn("Tis.cancelCollection")(function* (db: HeraSqlClient, reconcileKey: string) {
  const owners = yield* db.query("SELECT 1 FROM tis_tickets WHERE reconcile_key = ?", [reconcileKey]);
  if (owners.length > 0) return;
  const tod = yield* TodPort;
  const collection = yield* tod.lookupCollectionRef(reconcileKey);
  if (collection?.status === "issued") yield* tod.cancelCollectionRef(reconcileKey);
});
