/**
 * What a coding agent reads to connect an app: the OpenAPI document, `/llms.txt` and `/developers/setup.md`. The site and the
 * API's own host both serve them.
 *
 * Invariant: every address, scope, route and number in them comes from what this deployment runs with. They hold nothing about
 * an app or a passenger.
 */
import * as Effect from "effect/Effect";
import { Hera } from "@sibylline-labs/hera";
import { PER_MINUTE } from "../limits.ts";
import { ACCESS_SECONDS, QUOTAS, Scope, SCOPES_OF, SELF_HOST_URL } from "../../clients/src/contract.ts";
import { CHECKOUT_PATH } from "./checkout.ts";
import { serveAtEdge } from "./edge.ts";
import { type OAuthEnv, type OAuthSite, oauthSite, TOKEN_PATH } from "./oauth.ts";
import { openApiDocument, SCOPE_WORDS } from "./openapi.ts";
import { READS } from "./reads.ts";

const count = (number: number): string => number.toLocaleString("en-GB");

const LIMITS = `One app may make ${PER_MINUTE.app} requests a minute, ${count(QUOTAS.read)} reads a day and open ${count(QUOTAS.checkout)} purchases a day. One network may make ${PER_MINUTE.network} requests a minute. A day starts at midnight UTC. Over a limit the answer is 429 with Retry-After. An app that outgrows this can run its own copy: ${SELF_HOST_URL}`;

const ROUTES = [
  ...READS.map(({ path, scope, summary }) => `- \`GET ${path}\` (${scope}): ${summary}`),
  `- \`POST ${CHECKOUT_PATH}\` (checkout:intent): Ask the passenger to buy something, at this site's price`,
].join("\n");

const RULES = `- Send the token as \`Authorization: Bearer <token>\`. It lasts ${ACCESS_SECONDS / 60} minutes.
- Money is in whole pence. Do no floating-point arithmetic on it.
- On a 401, get one new token and try once more. On a 429, wait as long as Retry-After says.
- Never call the API in a render loop.
- Show where data came from: \`dataSource\`, \`source\` and \`feed\` say whether it is live, published or modelled.
- Every ticket is a test ticket, and is not valid for travel. Say so wherever you show one.`;

const llmsText = ({ issuer, api }: OAuthSite): string => `# Open GBR

> UK train times, fares, split tickets, live trains and Delay Repay, for apps that other people build. A person registers the app at ${issuer}/developers first. There are no API keys and no anonymous access.

## Documents

- [Stack overview (fetch first)](${issuer}/llms-overview.txt): single-fetch plain-English reference covering all 4 pillars, 17 MCP tools, OAuth 2.1, RSPS3001/RSPS3030, live rail, and self-hosting (~20 KB)
- [Site documentation](${issuer}/docs): complete 49-page developer, operations, and evaluation guide (append .md to any doc URL for raw Markdown)
- [Set up an app](${issuer}/developers/setup.md): sign-in for a server app and for a browser app, with a prompt to paste for each
- [OpenAPI 3.1](${api}/openapi.json): every route, parameter and reply
- [Discovery](${api}/.well-known/oauth-authorization-server): the OAuth 2.1 endpoints and scopes
- [Complete docs corpus](${issuer}/llms-full.txt): full concatenated Markdown corpus in one file

## Routes

${ROUTES}

## Rules

${RULES}
- ${LIMITS}
`;

const setupGuide = ({ issuer, api }: OAuthSite): string => {
  const discovery = `${api}/.well-known/oauth-authorization-server`;
  const facts = `API: ${api}
OpenAPI: ${api}/openapi.json
Discovery: ${discovery}`;
  const always = `Send the token as \`Authorization: Bearer <token>\`. Money is in whole pence.
On a 401, get one new token and try once more. On a 429, wait as long as Retry-After says. Never call the API in a render loop.`;
  return `# Connect an app to Open GBR

1. Sign in at ${issuer}/developers and register the app. Choose **server app** if you have a server of your own, and **browser app** if visitors sign in on a page with no server behind it.
2. Enter the code that is emailed to the contact address. The app works from then on.
3. Paste one of the prompts below into your coding agent, with your app's \`client_id\`. The page at ${issuer}/developers has the same prompt with your app's own details filled in.

An app that only searches trains and needs nobody to sign in is a server app. Put a small server in front of the page.

## Server app

A server app proves who it is with an ES256 key of its own, or with the OIDC token its platform gives it. It acts for no passenger, and can hold ${SCOPES_OF.bff.map((scope) => `\`${scope}\``).join(" and ")}.

\`\`\`text
Connect this project's server to the Open GBR API, which has UK train times and fares.

client_id: <client_id>
${facts}

Read the discovery and OpenAPI documents, and take every endpoint, scope and shape from them.
POST a form to ${api}${TOKEN_PATH} with grant_type=client_credentials,
client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer and client_assertion.
The assertion is a JWT signed with ES256: iss and sub are the client_id, aud is ${issuer},
exp is at most 5 minutes away, jti is new each time, and kid names my registered key.
Read the private key from a server secret. Never put it in browser code, in the repository or in this chat.
Call the API from the server only, and reuse a token until it runs out.
${always}
\`\`\`

## Browser app

A browser app sends its visitor to this site to agree, with PKCE and no secret. The API answers a page only from an origin the app registered.

\`\`\`text
Connect this page to the Open GBR API, which has UK train times and fares.

client_id: <client_id>
redirect_uri: <one address you registered, exactly>
${facts}

Read the discovery and OpenAPI documents, and take every endpoint, scope and shape from them.
Sign visitors in with the authorization code flow and PKCE (S256), at ${issuer}/oauth/authorize.
The page has no secret, and must not be given one.
Ask ${api}${TOKEN_PATH} for the token with fetch from the page itself, because it checks the page's origin.
Keep tokens in memory. Refresh with the newest refresh token: each works once.
${always}
\`\`\`

## Selling a ticket

An app never sets a price or touches a passkey. With \`checkout:intent\`, POST \`${CHECKOUT_PATH}\` with \`kind\`, \`redirectUri\`, \`from\`, \`to\` and \`date\`, then send the visitor to the \`ceremonyUrl\` in the answer. They see this site's price, approve it with their own passkey, and come back to your address with \`intent\` and \`utn\`.

## Scopes

${Scope.literals.map((scope) => `- \`${scope}\`: ${SCOPE_WORDS[scope]}`).join("\n")}

## Limits

${LIMITS}
`;
};

const DOCUMENTS = [
  { path: "/openapi.json", type: "application/json", write: (site: OAuthSite) => JSON.stringify(openApiDocument(site)) },
  { path: "/llms.txt", type: "text/plain; charset=utf-8", write: llmsText },
  { path: "/developers/setup.md", type: "text/markdown; charset=utf-8", write: setupGuide },
] as const;
const PATHS: ReadonlySet<string> = new Set(DOCUMENTS.map(({ path }) => path));
export const isDocumentPath = (pathname: string): boolean => PATHS.has(pathname);

export const makeDocumentRoutes = (env: OAuthEnv) =>
  serveAtEdge(
    Hera.router(
      DOCUMENTS.map(({ path, type, write }) =>
        Hera.publicRoute({
          name: `Gateway.document:${path}`,
          method: "GET",
          path,
          service: "open-gbr-gateway",
          handler: () =>
            Effect.map(oauthSite(env), (site) => new Response(write(site), { headers: { "content-type": type, "cache-control": "public, max-age=300" } })),
        }),
      ),
    ),
  );
