/**
 * The concierge's stream, over `open-gbr-chat`.
 *
 * Invariants:
 *  - Who the passenger is, and what is sent on about them, is decided in `chat-turn.ts`.
 *  - Every turn is counted against its caller's network first. With no limiter, it is refused.
 */
import * as Effect from "effect/Effect";
import { Hera, HeraError, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import { CHAT_PATH, ChatRequest, type ChatTurnInput } from "../../chat/src/contract.ts";
import { count } from "./accounts.ts";
import { aftercareForChat, type ChatAftercareClients } from "./chat-aftercare.ts";
import { passengerOf, turnFor } from "./chat-turn.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import type { OrderLimitEnv } from "./orders.ts";

const MAX_BODY_BYTES = 65_536;

export interface ChatGatewayEnv extends OrderLimitEnv {
  readonly CHAT_LIMIT?: HeraRateLimitBinding;
}

/** The chat Worker as the gateway's service binding sees it. HTTP, because a stream cannot travel over RPC. */
export interface ChatBinding {
  fetch(request: Request): Promise<Response>;
}

export const isChatPath = (pathname: string): boolean => pathname === CHAT_PATH;

const unavailable = (): HeraError =>
  new HeraError({ code: "chat_unavailable", httpStatus: 503, publicMessage: "The concierge is unavailable. Try again later" });

/** Drops newer optional fields when calling an older `open-gbr-chat` release whose closed struct refuses them. */
function withoutOptionalFields(turn: ChatTurnInput): ChatTurnInput | null {
  const hasOrderKey = turn.route?.orderKey !== undefined;
  const hasDiverted = turn.passenger?.tickets.some(({ boardAt, alightAt }) => boardAt !== undefined || alightAt !== undefined) ?? false;
  if (turn.aftercare === undefined && !hasOrderKey && !hasDiverted) return null;
  const { aftercare: _aftercare, route, passenger, ...rest } = turn;
  const plainPassenger =
    passenger === null || !hasDiverted
      ? passenger
      : {
          ...passenger,
          tickets: passenger.tickets.map(({ boardAt: _boardAt, alightAt: _alightAt, ...ticket }) => ticket),
        };
  if (route === undefined) return { ...rest, passenger: plainPassenger };
  const { orderKey: _orderKey, ...plainRoute } = route;
  return { ...rest, passenger: plainPassenger, route: plainRoute };
}

const sendTurn = (chat: ChatBinding, requestId: string, signal: AbortSignal, turn: ChatTurnInput) =>
  Effect.tryPromise({
    try: () =>
      chat.fetch(
        new Request(`https://open-gbr-chat${CHAT_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-request-id": requestId },
          body: JSON.stringify(turn),
          signal,
        }),
      ),
    catch: unavailable,
  });

export function makeChatRoutes({
  env,
  clients,
}: {
  readonly env: ChatGatewayEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "chat"> & ChatAftercareClients;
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
        const passenger = yield* passengerOf(clients, request);
        const aftercare = yield* aftercareForChat({ env, clients }, request, body, passenger);
        const turn = yield* turnFor(body, passenger, aftercare);
        const reply = yield* sendTurn(chat, requestId, request.signal, turn);
        if (reply.status !== 400) return reply;
        const fallback = withoutOptionalFields(turn);
        if (fallback === null) return reply;
        yield* Effect.tryPromise({ try: () => reply.body?.cancel() ?? Promise.resolve(), catch: () => undefined }).pipe(Effect.ignore);
        return yield* sendTurn(chat, requestId, request.signal, fallback);
      }),
  });
  return serveAtEdge(Hera.router([stream]));
}
