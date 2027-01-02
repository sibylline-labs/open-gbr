/**
 * The concierge's stream, over `open-gbr-chat`.
 *
 * Invariants:
 *  - Who the passenger is, and what is sent on about them, is decided in `chat-turn.ts`.
 *  - Every turn is counted against its caller's network first. With no limiter, it is refused.
 */
import * as Effect from "effect/Effect";
import { Hera, HeraError, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import { CHAT_PATH, ChatRequest } from "../../chat/src/contract.ts";
import { count } from "./accounts.ts";
import { passengerOf, turnFor } from "./chat-turn.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const MAX_BODY_BYTES = 65_536;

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
