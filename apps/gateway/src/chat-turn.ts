/**
 * What the gateway makes of a passenger's session and request for `open-gbr-chat`.
 *
 * Invariants:
 *  - Who the passenger is comes from the session in this request, read again each time. Nothing the body says of it is read.
 *  - A session that is over makes a guest. Any other failure to read the account refuses the turn, so an outage never
 *    drops an account's daily count.
 *  - The chat Worker is sent no account number, email address, barcode or note.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fn as heraFn, sha256Hex } from "@sibylline-labs/hera/core";
import { HeraError } from "@sibylline-labs/hera/errors";
import { AccountsCodes, type Presented, type SavedTicket } from "../../accounts/src/contract.ts";
import type { AftercareSnapshot, ChatRequest, ChatTurnInput, PassengerContext } from "../../chat/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { presentedSession } from "./session.ts";

/** The latest few. More would only fill a model's prompt. */
const MOST_TICKETS = 12;

export interface KnownPassenger {
  readonly userId: string;
  readonly context: PassengerContext;
  /** Live tickets kept inside the gateway alone, so read-only Aftercare calls can verify barcodes without sending them to chat. */
  readonly savedTickets: readonly SavedTicket[];
}

/** The one thing wanted of the notes a browser keeps with a ticket. */
const TicketNotes = Schema.fromJsonString(Schema.Struct({ trip: Schema.Struct({ couponType: Schema.String }) }));
/** Notes that cannot be read count as a return, since half a fare never promises too much. */
const isReturn = (meta: string): boolean =>
  Option.match(Schema.decodeUnknownOption(TicketNotes)(meta), { onNone: () => true, onSome: ({ trip }) => trip.couponType === "return" });

const readPassenger = heraFn("Gateway.readPassenger")(function* (
  { accounts }: Pick<GatewayClients, "accounts">,
  claim: Presented,
) {
  const { userId } = yield* accounts.account(claim);
  const [railcards, tickets, assist, delayRepay] = yield* Effect.all(
    [accounts.railcards(claim), accounts.tickets(claim), accounts.assistProfile(claim), accounts.delayRepay(claim)],
    { concurrency: "unbounded" },
  );
  const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10);
  const sorted = tickets.toSorted((a, b) => b.travelDate.localeCompare(a.travelDate));
  const context: PassengerContext = {
    railcards: railcards
      .filter(({ expiresOn }) => expiresOn === null || expiresOn >= today)
      .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map(({ code }) => code),
    tickets: sorted.slice(0, MOST_TICKETS).map(({ utn, originCrs, destCrs, travelDate, farePence, meta }) => ({
      utn,
      from: originCrs,
      to: destCrs,
      travelDate,
      farePence,
      isReturn: isReturn(meta),
    })),
    delayRepayScheme: delayRepay?.scheme ?? "dr15",
    assist:
      assist === null
        ? null
        : { wheelchair: assist.wheelchair, rampNeeded: assist.rampNeeded, visualAid: assist.visualAid, hearingAid: assist.hearingAid },
  };
  return { userId, context, savedTickets: sorted.filter(({ ended }) => ended === undefined).slice(0, MOST_TICKETS) } satisfies KnownPassenger;
});

/** The passenger whose session this is, or null for a guest. */
export const passengerOf = (clients: Pick<GatewayClients, "accounts">, request: Request) =>
  request.headers.has("authorization")
    ? presentedSession(request).pipe(
        Effect.flatMap((claim) => readPassenger(clients, claim)),
        Effect.catch((error) =>
          HeraError.is(error) && error.code === AccountsCodes.codes.unauthenticated ? Effect.succeed(null) : Effect.fail(error),
        ),
      )
    : Effect.succeed(null);

const hashed = (text: string) => Effect.promise(() => sha256Hex(text));

export const turnFor = heraFn("Gateway.chatTurn")(function* (
  body: ChatRequest,
  passenger: KnownPassenger | null,
  aftercare?: AftercareSnapshot,
) {
  return {
    sessionKey: yield* hashed(`chat-session:${passenger?.userId ?? "guest"}:${body.sessionId}`),
    accountKey: passenger === null ? null : yield* hashed(`chat-account:${passenger.userId}`),
    passenger: passenger?.context ?? null,
    ...(aftercare === undefined ? {} : { aftercare }),
    messages: body.messages,
    ...(body.locale === undefined ? {} : { locale: body.locale }),
    ...(body.route === undefined ? {} : { route: body.route }),
  } satisfies ChatTurnInput;
});
