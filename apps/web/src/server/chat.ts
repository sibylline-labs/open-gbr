/**
 * The concierge's stream (`POST /api/chat/stream` -> `/v1/chat/stream`).
 *
 * Invariants:
 *  - It must come from this site's own pages, since it speaks for whoever is signed in.
 *  - What goes on is rebuilt from the fields the contract has. Anything else a page sent, such as who the passenger is,
 *    stops here.
 *  - The body is passed on as it arrives, and never kept, read or logged.
 */
import { Option, Schema } from "effect";
import { ChatRequest, MAX_MESSAGE_CHARS, MAX_MESSAGES } from "../../../chat/src/contract.ts";
import { onward, readBearer } from "./account.ts";
import { gatewayUnbound, problemJson, proxyToGateway, readCappedBody, type WebEnv } from "./proxy.ts";

const CHAT_ROUTE = "/api/chat/stream";
export const isChatRoute = (pathname: string): boolean => pathname === CHAT_ROUTE;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ChatRequest));

export async function handleChat(request: Request, env: WebEnv, url: URL): Promise<Response> {
  if (request.method !== "POST") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `POST is required for ${CHAT_ROUTE}`, { allow: "POST" });
  }
  if (request.headers.get("origin") !== url.origin) {
    return problemJson(403, "cross_site_request", "Forbidden", "Send this from the site itself");
  }
  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for the concierge", `${CHAT_ROUTE} requires the open-gbr-gateway service binding`);
  }
  const raw = await readCappedBody(request);
  if (raw instanceof Response) return raw;
  const body = decode(new TextDecoder().decode(raw));
  if (Option.isNone(body)) {
    return problemJson(
      400,
      "invalid_request",
      "Invalid conversation",
      `Send 1 to ${MAX_MESSAGES} messages of up to ${MAX_MESSAGE_CHARS} characters, the last from the passenger`,
    );
  }
  const headers = onward(request, readBearer(request));
  headers.set("accept", "text/event-stream");
  const upstream = await proxyToGateway(env.GATEWAY, {
    method: "POST",
    pathAndQuery: "/v1/chat/stream",
    headers,
    body: new TextEncoder().encode(JSON.stringify(body.value)).buffer,
  });
  const outward = new Headers(upstream.headers);
  outward.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, headers: outward });
}
