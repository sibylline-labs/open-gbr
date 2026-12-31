/**
 * Cheap Trains: the app somebody else builds in an afternoon, once as a page and once as a server. Neither imports anything of
 * this repo. Each is told the API's address and its own `client_id`, and learns the rest from the discovery document.
 */
import { readFileSync } from "node:fs";

interface App {
  readonly api: string;
  readonly clientId: string;
}
const SEARCH = "/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=09:00&limit=2";

const PAGE = readFileSync(new URL("./cheap-trains-page.js", import.meta.url), "utf8");

const html = (app: App) => `<!doctype html><html lang="en"><title>Cheap Trains</title><link rel="icon" href="data:,">
<button id="sign-in">Sign in</button> <button id="search">Search</button> <button id="buy">Buy</button>
<dl>${["ready", "scope", "status", "trains", "retry", "way-out", "bought"].map((id) => `<dt>${id}<dd id="${id}">`).join("")}</dl>
<script>app = ${JSON.stringify({ ...app, search: SEARCH })}</script><script type="module">${PAGE}</script></html>`;

/** The browser app, on a port and so an origin of its own. */
export const servePage = (port: number, app: () => App) =>
  Bun.serve({ port, hostname: "localhost", fetch: () => new Response(html(app()), { headers: { "content-type": "text/html" } }) });

/** The server app: it signs in for itself with its own key, keeps its token, and passes on what its visitors ask. */
export const serveServer = (
  port: number,
  app: () => App & { readonly sign: (claims: object) => Promise<string> },
) => {
  let token = "";
  const signIn = async () => {
    const { api, clientId, sign } = app();
    const { issuer, token_endpoint } = (await (await fetch(`${api}/.well-known/oauth-authorization-server`)).json()) as Record<string, string>;
    const now = Math.floor(Date.now() / 1000);
    const form = {
      grant_type: "client_credentials",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: await sign({ iss: clientId, sub: clientId, aud: issuer, exp: now + 60, jti: crypto.randomUUID() }),
    };
    const reply = (await (await fetch(token_endpoint!, { method: "POST", body: new URLSearchParams(form) })).json()) as { access_token: string };
    token = reply.access_token;
  };
  return Bun.serve({
    port,
    hostname: "localhost",
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const ask = () => fetch(`${app().api}${pathname}${search}`, { headers: { authorization: `Bearer ${token}` } });
      if (token === "") await signIn();
      const reply = await ask();
      return new Response(reply.body, { status: reply.status, headers: { "content-type": reply.headers.get("content-type") ?? "" } });
    },
  });
};
export { SEARCH };
