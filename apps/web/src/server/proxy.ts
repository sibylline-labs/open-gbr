/** Calls to `open-gbr-gateway` over its service binding, and the refusals the web Worker writes itself. */
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";

export interface WebEnv {
  /** The gateway's `InternalGatewayEntrypoint`. Its public door serves other sites, and refuses this one. */
  readonly GATEWAY?: Fetcher;
}

/** @pragma:obj srn:obj:journey/query#raw (entry) */
export interface RawGatewayProxyCall {
  readonly pathAndQuery: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly headers?: HeadersInit;
  readonly body?: ArrayBuffer | null;
}

/** @pragma:obj srn:obj:journey/query#raw */
export interface GatewayProxyReply {
  readonly response: Response;
}

const GATEWAY_ORIGIN = "https://open-gbr-gateway";
const MAX_BODY_BYTES = 65_536;

function createBoundGatewayClient(gateway: Fetcher) {
  return defineClient({
    to: "srn:door:open-gbr-gateway/internal",
    in: [
      "srn:obj:journey/query#raw",
      "srn:obj:accounts/session#presented",
      "srn:obj:campaign/mp-query#raw",
      "srn:obj:campaign/signature#presented",
      "srn:obj:chat/turn#raw",
    ],
    calls: {
      async forward(call: RawGatewayProxyCall): Promise<GatewayProxyReply> {
        const headers = new Headers(call.headers);
        if (!headers.has("accept")) {
          headers.set("accept", "application/json");
        }
        const init: RequestInit = {
          method: call.method,
          headers,
          ...(call.method !== "GET" && call.method !== "DELETE" && call.body ? { body: call.body } : {}),
        };
        const response = await gateway.fetch(new Request(`${GATEWAY_ORIGIN}${call.pathAndQuery}`, init));
        return { response };
      },
    },
  });
}

export function problemJson(
  status: number,
  code: string,
  title: string,
  detail: string,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      type: `urn:hera:error:${code}`,
      title,
      status,
      code,
      detail,
    }),
    {
      status,
      headers: {
        "content-type": "application/problem+json; charset=utf-8",
        ...extraHeaders,
      },
    },
  );
}

export const gatewayUnbound = (title: string, detail: string): Response =>
  problemJson(503, "gateway_unbound", title, detail);

const tooLarge = (): Response =>
  problemJson(413, "payload_too_large", "Request body too large", `Request body exceeds ${MAX_BODY_BYTES} bytes`);

/** The request's body, or the 413 to answer when it is too large. */
export async function readCappedBody(request: Request): Promise<ArrayBuffer | Response> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return tooLarge();
  const body = await request.arrayBuffer();
  return body.byteLength > MAX_BODY_BYTES ? tooLarge() : body;
}

function tagGatewayResponse(upstream: Response): Response {
  if (upstream.webSocket) return upstream;
  const headers = new Headers(upstream.headers);
  headers.set("x-open-gbr-source", "gateway-live");
  const body =
    upstream.status === 204 || upstream.status === 205 || upstream.status === 304
      ? null
      : upstream.body;
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export async function proxyToGateway(
  gateway: Fetcher,
  call: RawGatewayProxyCall,
): Promise<Response> {
  try {
    const bound = createBoundGatewayClient(gateway);
    const { response: upstream } = await bound.calls.forward(call);
    return tagGatewayResponse(upstream);
  } catch {
    return problemJson(
      502,
      "upstream_error",
      "Gateway unavailable",
      "open-gbr-gateway service binding failed to respond",
    );
  }
}
