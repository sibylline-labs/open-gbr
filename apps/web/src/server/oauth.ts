/**
 * The addresses on this site that another app or its library calls to sign a passenger in.
 *
 * Invariants:
 *  - `/oauth/authorize` checks nothing and shows nothing. It hands the query to the consent page as one opaque value, so
 *    that the clients Worker reads what the app sent and not what a router made of it.
 *  - It only ever redirects to this site's own consent page.
 */
import { base64UrlEncode } from "@sibylline-labs/mandate";
import { gatewayUnbound, problemJson, proxyToGateway, type WebEnv } from "./proxy.ts";

const AUTHORIZE = "/oauth/authorize";
/** The issuer is this site, so these are looked for here as well as at the API. An agent that is sent to `/developers` looks here too. */
const DISCOVERY: ReadonlySet<string> = new Set([
  "/openapi.json",
  "/llms.txt",
  "/developers/setup.md",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
  "/.well-known/jwks.json",
]);
/** As much as the gateway takes. A longer one goes as an empty request, which the page says it cannot read. */
const REQUEST_MAX = 8192;

export const isOAuthPath = (pathname: string): boolean => pathname === AUTHORIZE || DISCOVERY.has(pathname);

export function handleOAuth(request: Request, env: WebEnv, url: URL): Response | Promise<Response> {
  if (request.method !== "GET") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `GET is required for ${url.pathname}`, { allow: "GET" });
  }
  if (url.pathname === AUTHORIZE) {
    const packed = base64UrlEncode(new TextEncoder().encode(url.search.slice(1)));
    const location = `/oauth/consent?request=${packed.length > REQUEST_MAX ? "" : packed}`;
    return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
  }
  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for sign-in", `${url.pathname} requires the open-gbr-gateway service binding`);
  }
  return proxyToGateway(env.GATEWAY, { method: "GET", pathAndQuery: url.pathname });
}
