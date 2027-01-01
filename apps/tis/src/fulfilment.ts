/** What a sale and a change both ask of the rail before the ledger commits a ticket. */
import { Effect } from "effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { buildTestRsps3001Header, type Pence } from "../../../packages/rail-core/src/index.ts";
import type { QuotedTicketInput } from "./contract.ts";
import { Rars2Port, RcsPort, RspSigningPort, TisLedgerError, TisValidationError, TodPort } from "./ports.ts";

/** Reads the route and the unaccredited `ZZ` header off a quote, and asks RCS whether it may be fulfilled this way. */
export const checkSellable = heraFn("Tis.checkSellable")(function* (quote: QuotedTicketInput) {
  const firstLeg = quote.legs[0];
  const lastLeg = quote.legs.at(-1);
  if (firstLeg === undefined || lastLeg === undefined) {
    return yield* new TisValidationError({ reason: "at least one journey leg is required" });
  }
  const { originCrs } = firstLeg;
  const { destinationCrs } = lastLeg;
  const header = yield* Effect.try({
    try: () => buildTestRsps3001Header({ sequence9: quote.sequence9, couponType: quote.couponType }),
    catch: () => new TisValidationError({ reason: "RSPS3001 UTN sequence9 must be exactly 9 alphanumeric characters" }),
  });
  const rcs = yield* (yield* RcsPort).checkFulfilmentEligibility({
    originCrs,
    destinationCrs,
    ticketType: firstLeg.ticketType,
    fulfilmentMethod: quote.fulfilmentMethod,
    retailerId: quote.retailerId,
  });
  if (!rcs.permitted) {
    return yield* new TisLedgerError({ reason: rcs.reason ?? `RCS denied fulfilment (${rcs.ruleRef})` });
  }
  return { header, originCrs, destinationCrs };
});

/**
 * Reserves the seat, signs the barcode and issues a collection reference, in that order. A call that timed
 * out after it took effect is looked up, never sent again. A failure gives back what was already taken.
 */
export const reserveAndSign = heraFn("Tis.reserveAndSign")(function* (input: {
  readonly quote: QuotedTicketInput;
  readonly header: ReturnType<typeof buildTestRsps3001Header>;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: Pence;
}) {
  const { quote, header, originCrs, destinationCrs, farePence } = input;
  const rars2 = yield* Rars2Port;
  const tod = yield* TodPort;
  const signer = yield* RspSigningPort;

  const seat = quote.seatReservation;
  if (seat) {
    yield* rars2.reserveSeat(seat).pipe(
      Effect.asVoid,
      Effect.catch((err) =>
        err.reasonCode === "timeout_after_mutation"
          ? Effect.flatMap(rars2.getHold(seat.holdId), (held) => (held?.active ? Effect.void : Effect.fail(err)))
          : Effect.fail(err),
      ),
    );
  }
  const releaseSeat = seat ? rars2.releaseSeat(seat.holdId).pipe(Effect.ignore) : Effect.void;

  const barcode = yield* signer
    .signType06Barcode({
      utn: header.utn,
      issuingSystemId: header.issuingSystemId,
      originCrs,
      destinationCrs,
      farePence,
      validDate: quote.validDate,
      ...(quote.travelClass === undefined ? {} : { travelClass: quote.travelClass }),
      ...(quote.ticketCode === undefined ? {} : { ticketCode: quote.ticketCode }),
    })
    .pipe(Effect.tapError(() => releaseSeat));

  const rars2HoldId = seat?.holdId ?? null;
  if (quote.fulfilmentMethod !== "tod") return { rars2HoldId, barcode, todCtr: null, giveBack: releaseSeat };

  const { reconcileKey } = quote;
  const { ctr } = yield* tod
    .issueCollectionRef({ reconcileKey, utn: header.utn, originCrs, destinationCrs, farePence })
    .pipe(
      Effect.catch((err) =>
        err.reasonCode === "timeout_after_mutation"
          ? Effect.flatMap(tod.lookupCollectionRef(reconcileKey), (found) =>
              found?.status === "issued" ? Effect.succeed(found) : Effect.fail(err),
            )
          : Effect.fail(err),
      ),
      Effect.tapError(() => releaseSeat),
    );
  const giveBack = Effect.andThen(releaseSeat, tod.cancelCollectionRef(reconcileKey).pipe(Effect.ignore));
  return { rars2HoldId, barcode, todCtr: ctr, giveBack };
});
