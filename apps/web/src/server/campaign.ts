/**
 * BFF proxy for the Open GBR open letter & UK MP lookup (`/api/open-letter*` -> `/v1/open-letter*`).
 *
 * Invariants:
 *  - Every POST must carry a same-origin `Origin` header (prevents cross-site CSRF).
 *  - Zero direct external HTTP calls from `open-gbr-web`; all Parliament lookups, email verification,
 *    and signatory writes flow through `open-gbr-gateway` -> `open-gbr-campaign`.
 */
import { gatewayUnbound, problemJson, proxyToGateway, readCappedBody, type WebEnv } from "./proxy.ts";

const GET_ROUTES = new Set(["/api/open-letter", "/api/open-letter/mp"]);
const POST_ROUTES = new Set([
  "/api/open-letter/verify/start",
  "/api/open-letter/verify/confirm",
  "/api/open-letter/sign",
  "/api/open-letter/mp-email",
  "/api/open-letter/mailto",
  "/api/open-letter/withdraw",
]);

export function isCampaignRoute(pathname: string): boolean {
  return GET_ROUTES.has(pathname) || POST_ROUTES.has(pathname);
}

function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin === url.origin;
}

export async function handleCampaign(request: Request, env: WebEnv, url: URL): Promise<Response> {
  const isGet = GET_ROUTES.has(url.pathname);
  const isPost = POST_ROUTES.has(url.pathname);

  if (isGet && request.method !== "GET") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `GET is required for ${url.pathname}`, {
      allow: "GET",
    });
  }
  if (isPost && request.method !== "POST") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `POST is required for ${url.pathname}`, {
      allow: "POST",
    });
  }
  if (isPost && !sameOrigin(request, url)) {
    return problemJson(403, "cross_origin_refused", "Forbidden", "Requests must originate from this site");
  }

  if (!env.GATEWAY) {
    if (url.pathname === "/api/open-letter") {
      return Response.json(
        {
          signatoriesCount: 0,
          constituenciesCount: 0,
          totalConstituencies: 650,
          mpLettersSent: 0,
          mpLettersOpened: 0,
          directSendEnabled: false,
          totalMatching: 0,
          signatories: [],
        },
        { headers: { "cache-control": "no-store", "x-open-gbr-source": "local-fallback" } },
      );
    }
    return gatewayUnbound(
      "Gateway binding required for open letter",
      `${request.method} ${url.pathname} requires the open-gbr-gateway service binding`,
    );
  }

  const headers = new Headers();
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  const accept = request.headers.get("accept");
  if (accept) headers.set("accept", accept);
  const requestId = request.headers.get("x-request-id");
  if (requestId) headers.set("x-request-id", requestId);

  let body: ArrayBuffer | null = null;
  if (isPost) {
    const read = await readCappedBody(request);
    if (read instanceof Response) return read;
    body = read;
    headers.set("content-type", request.headers.get("content-type") ?? "application/json");
  }

  const upstream = await proxyToGateway(env.GATEWAY, {
    method: isPost ? "POST" : "GET",
    pathAndQuery: `${url.pathname.replace(/^\/api\//, "/v1/")}${url.search}`,
    headers,
    body,
  });

  const outHeaders = new Headers(upstream.headers);
  outHeaders.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
}
