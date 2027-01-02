/**
 * The concierge's stream, over `open-gbr-chat`.
 *
 * Invariants:
 *  - Who the passenger is comes from the session in this request, read again each time. Nothing the body says of it is read.
 *  - A session that is over makes a guest. Any other failure to read the account refuses the turn, so an outage never
 *    drops an account's daily count.
 *  - Every turn is counted against its caller's network first. With no limiter, it is refused.
 *  - The chat Worker is sent no account number, email address, barcode or note.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Hera, HeraError, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import { AccountsCodes, type Presented } from "../../accounts/src/contract.ts";
import { CHAT_PATH, ChatRequest, type ChatTurnInput, type PassengerContext } from "../../chat/src/contract.ts";
import { count, presentedSession } from "./accounts.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const MAX_BODY_BYTES = 65_536;
/** The latest few. More would only fill a model's prompt. */
const MOST_TICKETS = 12;

export interface ChatGatewayEnv {
  readonly CHAT_LIMIT?: HeraRateLimitBinding;
}

/** The chat Worker as the gateway's service binding sees it. HTTP, because a stream cannot travel over RPC. */
export interface ChatBinding {
  fetch(request: Request): Promise<Response>;
}

export const isChatPath = (pathname: string): boolean => pathname === CHAT_PATH;

const unavailable = (): HeraError =>
  new HeraError({ code: "chat_unavailable", httpStatus: 503, publicMessage: "The concierge is unavailable. Try again later" });

interface KnownPassenger {
  readonly userId: string;
  readonly context: PassengerContext;
}

/** The one thing wanted of the notes a browser keeps with a ticket. */
const TicketNotes = Schema.fromJsonString(Schema.Struct({ trip: Schema.Struct({ couponType: Schema.String }) }));
/** Notes that cannot be read count as a return, since half a fare never promises too much. */
const isReturn = (meta: string): boolean =>
  Option.match(Schema.decodeUnknownOption(TicketNotes)(meta), { onNone: () => true, onSome: ({ trip }) => trip.couponType === "return" });

const readPassenger = Hera.fn("Gateway.readPassenger")(function* (
  { accounts }: Pick<GatewayClients, "accounts">,
  claim: Presented,
) {
  const { userId } = yield* accounts.account(claim);
  const [railcards, tickets, assist, delayRepay] = yield* Effect.all(
    [accounts.railcards(claim), accounts.tickets(claim), accounts.assistProfile(claim), accounts.delayRepay(claim)],
    { concurrency: "unbounded" },
  );
  const today = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10);
  const context: PassengerContext = {
    railcards: railcards
      .filter(({ expiresOn }) => expiresOn === null || expiresOn >= today)
      .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map(({ code }) => code),
    tickets: tickets
      .toSorted((a, b) => b.travelDate.localeCompare(a.travelDate))
      .slice(0, MOST_TICKETS)
      .map(({ utn, originCrs, destCrs, travelDate, farePence, meta }) => ({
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
  return { userId, context } satisfies KnownPassenger;
});

/** The passenger whose session this is, or null for a guest. */
const passengerOf = (clients: Pick<GatewayClients, "accounts">, request: Request) =>
  request.headers.has("authorization")
    ? presentedSession(request).pipe(
        Effect.flatMap((claim) => readPassenger(clients, claim)),
        Effect.catch((error) =>
          HeraError.is(error) && error.code === AccountsCodes.codes.unauthenticated ? Effect.succeed(null) : Effect.fail(error),
        ),
      )
    : Effect.succeed(null);

const hashed = (text: string) => Effect.promise(() => sha256Hex(text));

const turnFor = Hera.fn("Gateway.chatTurn")(function* (body: ChatRequest, passenger: KnownPassenger | null) {
  return {
    sessionKey: yield* hashed(`chat-session:${passenger?.userId ?? "guest"}:${body.sessionId}`),
    accountKey: passenger === null ? null : yield* hashed(`chat-account:${passenger.userId}`),
    passenger: passenger?.context ?? null,
    messages: body.messages,
    ...(body.locale === undefined ? {} : { locale: body.locale }),
    ...(body.route === undefined ? {} : { route: body.route }),
  } satisfies ChatTurnInput;
});

export function makeChatRoutes({
  env,
  clients,
}: {
  readonly env: ChatGatewayEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "chat">;
}) {
  const stream = Hera.publicRoute({
    name: "Gateway.chatStream",
    method: "POST",
    path: CHAT_PATH,
    service: "open-gbr-gateway",
    body: ChatRequest,
    maxBodyBytes: MAX_BODY_BYTES,
    handler: ({ request, requestId, body }) =>
      Effect.gen(function* () {
        yield* count(request, env.CHAT_LIMIT);
        const { chat } = clients;
        if (chat === undefined) return yield* unavailable();
        const turn = yield* turnFor(body, yield* passengerOf(clients, request));
        return yield* Effect.tryPromise({
          try: () =>
            chat.fetch(
              new Request(`https://open-gbr-chat${CHAT_PATH}`, {
                method: "POST",
                headers: { "content-type": "application/json", "x-request-id": requestId },
                body: JSON.stringify(turn),
                signal: request.signal,
              }),
            ),
          catch: unavailable,
        });
      }),
  });
  return serveAtEdge(Hera.router([stream]));
}
