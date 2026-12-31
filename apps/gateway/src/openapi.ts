/**
 * The public door as an OpenAPI 3.1 document, made from the table it routes by and the schemas it decodes with.
 *
 * `/oauth/token` is in the security schemes, which is where a client looks for it. The operator's routes are not for apps, and
 * are left out.
 */
import * as Schema from "effect/Schema";
import { HeraOpenApi, type HeraOpenApiDocument, type HeraOpenApiOperation } from "@sibylline-labs/hera/openapi";
import { IntentId, type Scope, SCOPES_OF } from "../../clients/src/contract.ts";
import { CHECKOUT_PATH, CheckoutRequest } from "./checkout.ts";
import { type OAuthSite, TOKEN_PATH } from "./oauth.ts";
import { READS } from "./reads.ts";

/** What each scope lets an app do, in the words of the documents. */
export const SCOPE_WORDS: Readonly<Record<Scope, string>> = {
  "rail:read": "Stations, fares, journeys and departures",
  "live:read": "Where trains are now",
  "account:read": "The passenger's account number and email address",
  "tickets:read": "The passenger's saved tickets",
  "checkout:intent": "Ask the passenger to buy a ticket or claim Delay Repay, which they approve on this site",
};

const Problem = Schema.Struct({
  type: Schema.String,
  title: Schema.String,
  status: Schema.Int,
  detail: Schema.String,
  code: Schema.String.annotate({ description: "What went wrong, to branch on" }),
  request_id: Schema.optionalKey(Schema.String),
  retry_after: Schema.optionalKey(Schema.Int.annotate({ description: "Seconds to wait, as in the Retry-After header" })),
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
}).annotate({ identifier: "Problem" });
const problem = (description: string) => ({ description, schema: Problem, contentType: "application/problem+json" });

const REFUSALS = {
  "400": problem("The request does not fit this document"),
  "401": problem("No access token, or one that has run out. Get a new one and try once more"),
  "403": problem("The token's scopes, its app or the page's origin does not allow this"),
  "429": problem("Too many requests in a minute or a day. Wait as long as Retry-After says"),
  "503": problem("A part of the service is down. Try again later"),
};

/** A server app's token, where one can hold the scope, or a passenger's. */
const allowing = (scope: Scope) => [...(SCOPES_OF.bff.includes(scope) ? [{ server: [scope] }] : []), { browser: [scope] }];

const words = (scopes: readonly Scope[]) => Object.fromEntries(scopes.map((scope) => [scope, SCOPE_WORDS[scope]]));

const reads = READS.map(
  ({ id, path, scope, summary, params, query, reply }): HeraOpenApiOperation => ({
    operationId: id,
    method: "GET",
    path: path.replace(/:(\w+)/g, "{$1}"),
    summary,
    security: allowing(scope),
    params,
    query,
    responses: { "200": { description: "OK", schema: reply }, ...REFUSALS, "404": problem("There is no such thing") },
  }),
);

const openCheckout: HeraOpenApiOperation = {
  operationId: "openCheckout",
  method: "POST",
  path: CHECKOUT_PATH,
  summary: "Ask the passenger to buy a ticket or claim Delay Repay. This site sets the price. Send them to ceremonyUrl to approve it",
  security: allowing("checkout:intent"),
  body: CheckoutRequest,
  responses: {
    "201": {
      description: "Opened. It works once, for ten minutes",
      schema: Schema.Struct({
        data: Schema.Struct({
          intentId: IntentId,
          ceremonyUrl: Schema.String,
          expiresAt: Schema.String,
          maxPence: Schema.Int.annotate({ description: "The most it can move, in whole pence. For a ticket, the price" }),
        }),
      }),
    },
    ...REFUSALS,
    "404": problem("No train or fare fits"),
    "409": problem("The app is not active"),
    "422": problem("The app did not register that redirect address"),
  },
};

export const openApiDocument = ({ issuer, api }: OAuthSite): HeraOpenApiDocument =>
  HeraOpenApi.document({
    info: {
      title: "Open GBR",
      version: "1.0.0",
      description: `UK train times, fares, split tickets and live trains. Money is in whole pence. Register an app at ${issuer}/developers, and read ${issuer}/developers/setup.md for how to sign in. Every ticket is a test ticket and is not valid for travel.`,
    },
    servers: [{ url: api }],
    securitySchemes: {
      server: {
        type: "oauth2",
        description: "A server app, with private_key_jwt or its platform's OIDC token. It acts for no passenger",
        flows: { clientCredentials: { tokenUrl: `${api}${TOKEN_PATH}`, scopes: words(SCOPES_OF.bff) } },
      },
      browser: {
        type: "oauth2",
        description: "A browser app, with PKCE (S256) and no secret. It acts for the passenger who agreed",
        flows: {
          authorizationCode: {
            authorizationUrl: `${issuer}/oauth/authorize`,
            tokenUrl: `${api}${TOKEN_PATH}`,
            refreshUrl: `${api}${TOKEN_PATH}`,
            scopes: words(SCOPES_OF.spa),
          },
        },
      },
    },
    operations: [...reads, openCheckout],
  });
