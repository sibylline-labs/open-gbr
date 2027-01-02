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
import { CrsCode } from "@open-gbr/rail-core";
import { AccountsCodes, type Presented, type SavedTicket } from "../../accounts/src/contract.ts";
import { isValidDivertedRoute, type AftercareSnapshot, type ChatRequest, type ChatTurnInput, type PassengerContext } from "../../chat/src/contract.ts";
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

/** What the gateway reads from the notes a browser keeps with a ticket. */
const TicketNotes = Schema.fromJsonString(
  Schema.Struct({
    trip: Schema.Struct({
      couponType: Schema.String,
      legs: Schema.optionalKey(Schema.Unknown),
    }),
  }),
);
const TicketLegs = Schema.Array(
  Schema.Struct({
    fromCrs: Schema.optionalKey(Schema.Unknown),
    toCrs: Schema.optionalKey(Schema.Unknown),
  }),
);

export interface DivertedRoute {
  readonly boardAt?: CrsCode;
  readonly alightAt?: CrsCode;
}

/**
 * Extracts validated diverted outward boarding/alighting stations from `trip.legs`.
 * Malformed, identical-to-sold, self-loop, or unlinked stations fail closed to `{}`.
 */
function readDivertedRoute(
  rawLegs: unknown,
  originCrs: string,
  destCrs: string,
): DivertedRoute {
  const parsed = Schema.decodeUnknownOption(TicketLegs)(rawLegs);
  if (Option.isNone(parsed) || parsed.value.length === 0) return {};
  const firstRaw = parsed.value[0]?.fromCrs;
  const lastRaw = parsed.value.at(-1)?.toCrs;
  const first = firstRaw === undefined ? undefined : Option.getOrNull(Schema.decodeUnknownOption(CrsCode)(firstRaw));
  const last = lastRaw === undefined ? undefined : Option.getOrNull(Schema.decodeUnknownOption(CrsCode)(lastRaw));
  if (first === null || last === null) return {};
  const boardAt = first !== undefined && first !== originCrs ? first : undefined;
  const alightAt = last !== undefined && last !== destCrs ? last : undefined;
  if (boardAt === undefined && alightAt === undefined) return {};
  const candidate = {
    from: originCrs,
    to: destCrs,
    ...(boardAt === undefined ? {} : { boardAt }),
    ...(alightAt === undefined ? {} : { alightAt }),
  };
  if (!isValidDivertedRoute(candidate)) return {};
  return {
    ...(boardAt === undefined ? {} : { boardAt }),
    ...(alightAt === undefined ? {} : { alightAt }),
  };
}

/** Validated outward diverted boarding/alighting stations from saved ticket notes, or `{}`. */
export function divertedRouteOf(meta: string, originCrs: string, destCrs: string): DivertedRoute {
  return Option.match(Schema.decodeUnknownOption(TicketNotes)(meta), {
    onNone: () => ({}),
    onSome: ({ trip }) => readDivertedRoute(trip.legs, originCrs, destCrs),
  });
}

/** Notes that cannot be read count as a return, since half a fare never promises too much. */
function ticketMeta(meta: string, originCrs: string, destCrs: string) {
  return Option.match(Schema.decodeUnknownOption(TicketNotes)(meta), {
    onNone: () => ({ isReturn: true }),
    onSome: ({ trip }) => ({
      isReturn: trip.couponType === "return",
      ...readDivertedRoute(trip.legs, originCrs, destCrs),
    }),
  });
}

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
  const live = tickets
    .filter(({ ended }) => ended === undefined)
    .toSorted((a, b) => b.travelDate.localeCompare(a.travelDate))
    .slice(0, MOST_TICKETS);
  const context: PassengerContext = {
    railcards: railcards
      .filter(({ expiresOn }) => expiresOn === null || expiresOn >= today)
      .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map(({ code }) => code),
    tickets: live.map(({ utn, originCrs, destCrs, travelDate, farePence, meta }) => ({
      utn,
      from: originCrs,
      to: destCrs,
      travelDate,
      farePence,
      ...ticketMeta(meta, originCrs, destCrs),
    })),
    delayRepayScheme: delayRepay?.scheme ?? "dr15",
    assist:
      assist === null
        ? null
        : { wheelchair: assist.wheelchair, rampNeeded: assist.rampNeeded, visualAid: assist.visualAid, hearingAid: assist.hearingAid },
  };
  return { userId, context, savedTickets: live } satisfies KnownPassenger;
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
