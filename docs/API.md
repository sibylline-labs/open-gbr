# Open GBR API, MCP & Barcode Codec Reference

Technical reference for Open GBR's public HTTP gateway, Streamable HTTP MCP server (`/mcp`), FOIA-public `RSPS3001` / `RSPS3030` barcode codecs, and the 2-minute live National Rail Darwin setup.

For the human-first overview, see [`README.md`](../README.md).

---

## Public Gateway & Worker Routes

`open-gbr-gateway` (`apps/gateway`) routes every call through Hera typed schemas and service bindings (`JOURNEY`, `DARWIN`, `TIS`, `LIVE_INGEST`, `ACCOUNTS`, `CLIENTS`) with zero direct vendor credentials or owned state.

These are the routes the web Worker calls over its service binding. The site serves the same ones under `/api/*`, and `/mcp` as it is. Other people's apps come in by a separate door that [refuses every request without an access token](ARCHITECTURE.md#the-public-door-appsgateway). See [Sign-In for Other Apps](#sign-in-for-other-apps-oauth):

| Method & Path | Upstream Binding | Purpose |
|---|---|---|
| `GET /healthz` | Self (`gateway`, `journey`, `darwin-ingest`, `tis`, `live-ingest`) | Service & binding health status |
| `GET /v1/stations?q=<text>[&limit=1-50]` | `open-gbr-journey` (`JourneyEntrypoint`) | Station search by CRS code, name, or alias. A city with several stations comes before them, with `kind: "group"`, its stations in `memberCrs`, and an id such as `GRP:LONDON` in `crs` |
| `GET /v1/fares?from=<CRS>&to=<CRS>&date=<YYYY-MM-DD>[&railcard=YNG\|TSU\|2TR\|NEW\|SRN\|FAM&departAt=HH:MM]` | `open-gbr-journey` | RSPS5045 fares + Railcard discount & £12.00 morning minimum evaluation. `from` and `to` also take a city id, and each fare then names its own `from` and `to` |
| `GET /v1/journeys/search?from=<CRS>&to=<CRS>&date=<YYYY-MM-DD>[&time=HH:MM&limit=1-20&railcard=...&adults=1-9&children=0-9&ticketType=single\|return\|open_return&returnDate=...&returnTime=HH:MM]` | `open-gbr-journey` | Plans trains between any two GB stations. `from` and `to` also take a city id such as `GRP:LONDON`: the quickest pairs of stations are searched (at most four), and the reply keeps every journey that no other beats on time, changes and price. Each journey's legs name its real stations, which are the ones to buy a ticket between. Each train carries its £0-fee Condition 14 split and `ticketOptions`: every fare, priced for the whole party, with `validForDeparture` saying whether its restriction code allows that train. Each option and `groupPricing` also carry `undiscountedPartyTotalPence` (the same party with no Railcard), `railcardApplied` and `railcardExclusion` (why a presented Railcard took nothing off, else `null`). `dataSource` (and `returnDataSource`, when the trains back differ) says whether times are published or modelled. `advisories` is there when trains use another terminal than the one asked for (`diverted`, `alternative_station`) or none runs after the time given (`no_later_trains`, with `lastDeparture`) |
| `GET /v1/stations/:crs/departures[?to=<CRS>&rows=1-20]` | `open-gbr-darwin-ingest` (`DarwinEntrypoint`) | Darwin `LDBWS` board (`source: "live"`) when `RDM_DARWIN_API_KEY` is set. Otherwise the published National Rail timetable from R2, with live Network Rail delays and cancellations laid over it (`source: "live"`), or on its own with no estimates when the live feed is simulated or unreachable (`source: "published-timetable"`). A sample board marked `source: "fixture"` only when neither is bound |
| `GET /v1/stations/:crs/delay-repay?fare_pence=<int>[&to=<CRS>&rows=1-20&ticket=single\|return&scheme=dr15\|dr30]` | `open-gbr-darwin-ingest` | Exact integer-pence DR15 / DR30 compensation preview against live delays |
| `POST /v1/tickets/issue` | `verifyMandate` → `open-gbr-tis` (`TisEntrypoint`) | Cryptographic `@sibylline-labs/mandate` checkout (`rail:ticket_issue` scope with `crs_route` & `max_pence`); fails closed `403` before touching `TIS`, then emits a watermarked `ZZ` RSPS3001 eTicket + Delay Repay status. Sells only at the journey planner's own price: see [The price of a sale](#the-price-of-a-sale) |
| `GET /v1/orders/{reconcileKey}/status` | `open-gbr-tis` | Where a ticket order stands. See [Order Status](#order-status-v1orders) |
| `POST /v1/orders/pickup` | `open-gbr-tis` | The ticket of an order, for its buyer. See [Collecting the ticket](#collecting-the-ticket) |
| `POST /v1/tickets/delay-repay` | `open-gbr-tis` → `verifyMandate` → `open-gbr-darwin-ingest` → `open-gbr-tis` | Settles one Delay Repay claim. Send `barcode233`, `from`, `to`, `leg` (`outward`\|`return`), `serviceId` and a `mandate` scoped `rail:delay_repay` to the ticket (`ticket_utn` & `max_pence`), plus optional `boardAt` / `alightAt` CRS codes when trains were diverted to a linked terminal. The delay is read from Darwin and is never accepted from the caller; the gateway refuses an unlinked terminal (`400 station_not_linked`) before calling Darwin or the ledger, the ledger refuses a route that is not the ticket's, and pays each delay once |
| `POST /v1/tickets/{refund,change}` & `/quote` under each | `open-gbr-tis` → `open-gbr-darwin-ingest` / `open-gbr-journey` → `verifyMandate` → `open-gbr-tis` | Gives money back on a ticket, or swaps it for another train on its route. See [Refunds and Changes](#refunds-and-changes-v1ticketsrefund--v1ticketschange) |
| `/v1/assist*` | `open-gbr-tis`, and `open-gbr-accounts` for a signed-in passenger | Help at the station on a ticket: ask, follow, change and cancel. See [Passenger Assist](#passenger-assist-v1assist) |
| `POST /v1/tickets/google-wallet` | `open-gbr-tis` | Turns a test ticket into a native Google Wallet pass (RSPS3030 §5). See [Google Wallet Passes](#google-wallet-passes) |
| `GET /v1/live/*` & `WS /v1/live/stream` | `open-gbr-live-ingest` | Live train positions, signalling areas and the one-second stream. See [Live Trains](#live-trains-v1live) |
| `/v1/auth/*` & `/v1/account*` | `open-gbr-accounts` (`AccountsEntrypoint`) | Passkey and email sign-in, and the signed-in passenger's account: tickets, Railcards, commutes, assist profile, Delay Repay preference, GDPR export and deletion. See [Passenger Accounts](#passenger-accounts-v1auth--v1account) |
| `/v1/developers*` | `open-gbr-clients` (`ClientsEntrypoint`) | A signed-in builder's own apps. See [Developer Apps](#developer-apps-v1developers) |
| `/v1/oauth/*` | `open-gbr-clients` | What the consent page asks and answers. See [Sign-In for Other Apps](#sign-in-for-other-apps-oauth) |
| `POST /v1/chat/stream` | `open-gbr-chat` (`ChatEntrypoint`) | The AI concierge, as server-sent events. See [Concierge](#concierge-v1chatstream) |
| `POST /mcp` & `DELETE /mcp` | `JOURNEY`, `DARWIN`, `TIS`, `LIVE_INGEST` | Streamable HTTP MCP server (`2025-03-26`) for AI agents: 18 tools and 3 resources |

### The price of a sale

`POST /v1/tickets/issue` and the `rail_book_with_mandate` tool ask the journey planner for the price of every sale. `farePence` says which fare is wanted, for everyone travelling, and never sets one.

* **Name the party.** Send `adults` (`0–9`, default 1), `children` (`0–9`, default 0) and `railcard` as they were in the search, since the total is checked against theirs (`adults + children >= 1`). For one-ticket-per-passenger issuance under a single Mandate, send `adults: 1, children: 0` (adult) or `adults: 0, children: 1` (child) with a distinct `passengerIndex` (`0–17`) per passenger.
* **`farePence` has to be a fare that train sells them**: the `partyTotalPence` (or `childUnitPence * children` for a child-only ticket) of one of its `ticketOptions` with `validForDeparture`, or `groupPricing.totalPence` (or `groupPricing.childUnitPence * children`) for its split. `ticketCode`, `travelClass` and `couponType` have to be that fare's when they are sent. On open returns (`couponType: "return"`), the response carries both `eticket` (`OUT:`) and `returnEticket` (`RET:`, origin and destination swapped, sharing the same UTN).
* **The train** is the first from `departAfter` (whether or not `farePence` is sent). Without `departAfter`, it is the first of the trains found that sells `farePence`, or the cheapest of the day's first few when `farePence` is omitted.
* **Without `farePence`** the ticket is that train's cheapest standard single for the party, split or not. A return or first class needs its price. A season ticket is not sold here.

Anything else is a `404` `no_such_fare`, before the Mandate is checked, so the same Mandate can still buy at the right price.

---

## Order Status (`/v1/orders`)

The railway sometimes gives no clear answer to a purchase. The order is then left open and tried again, and a repeat of it gets `409 order_reconciling`, never a second ticket. This route says how it ended.

```bash
curl https://opengbr.sibylline.group/api/orders/<reconcileKey>/status
```

The answer is `{ data: { reconcileKey, status, updatedAt } }`. It never holds the ticket.

| `status` | Means | Buy again? |
|---|---|---|
| `pending` | the first attempt is running, or was cut off | No |
| `reconciling` | the railway's answer was unclear, and the ledger is asking again. It stops after three tries, in about three minutes | No |
| `issued` | bought | No need |
| `needs_review` | the tries ran out, and an operator has to decide | No |
| `resolved_retry` | an operator tried again and it was bought | No need |
| `resolved_refund` | an operator refunded it. It has no ticket and never will | Yes, as a new order |
| `refused` | the railway said no, and nothing was sold | Yes |

The `reconcileKey` is worked out from the signed purchase, so whoever sent it can compute it. It is also in the accounts and the operator's queue, so it is not a secret. An unknown key gets `404 order_not_found`.

### Collecting the ticket

```bash
curl -X POST https://opengbr.sibylline.group/api/orders/pickup \
  -H "content-type: application/json" \
  -d '{"reconcileKey":"<reconcileKey>","pickupSecret":"<pickupSecret>"}'
```

The answer is the order's status with `ticket`: `{ utn, barcode233, totalPence }` while the order has a ticket that is good for travel, else `null`.

`pickupSecret` is a SHA-256 over the `reconcileKey` and the signatures in the Mandate ([`order-key.ts`](../packages/rail-core/src/order-key.ts)). Only whoever holds the signed Mandate can work it out. An app that opened the purchase knows what was asked for, but not the signature. To repeat a purchase, send the same Mandate again. The same order signed again, by anyone, has another secret: it collects nothing and gets `409 conflict`, and the ledger keeps only its hash. Treat it like the barcode, and never put it in an address. A wrong one gets `404 order_not_found`, as an unknown order does.

A ticket change is an order too. Its `reconcileKey` is `change:` and the digest of the Mandate's request, so its buyer can work out both values before sending it. If the change answers `409 order_reconciling`, do not sign another: send the same Mandate again, or collect the new ticket here once the status is `issued`.

One network may ask 120 times a minute about orders, over both routes and `/mcp`. After that the answer is `429`. Without its limiter the gateway answers `503`. The routes are for the site and `/mcp`, and are not on the API host for other apps.

---

## Passenger Assist (`/v1/assist`)

Every call names its ticket in the `x-rail-ticket` header, never in the address: the 233-character barcode, or the 11-character ticket number with `Authorization: Bearer` from a passenger whose account holds that ticket. The site serves the same paths under `/api/`, by barcode. These routes are on the internal door only.

| Method & Path | Body | Returns |
|---|---|---|
| `POST /v1/assist` | `{ leg, date, trains, needs, notes }` | the request. The same body again answers with the same request |
| `GET /v1/assist` | | every request made on the ticket, newest first |
| `GET /v1/assist/{requestId}` | | one of them |
| `POST /v1/assist/{requestId}/amend` | `{ date, trains, needs, notes }`, which replace what was asked | the request, as `amended` |
| `POST /v1/assist/{requestId}/cancel` | `{}` | the request, as `cancelled`, with its needs and note cleared |

* **What to send.** `leg` is `outward` or `return`. `date` is the day of the first train, which for the outward leg is the ticket's own. `trains` lists 1 to 8 trains in order as `{ from, to, operator, departs }`, from the ticket's origin to its destination. Where the ticket names a London terminal, the first or last train may use another one. `operator` is the two-letter company code, and `ZZ` means it is not known, so nobody answers. `needs` is `{ wheelchair, rampNeeded, visualAid, hearingAid }`. `notes` is at most 280 characters, and may be empty. Do not put a name, phone number or email address in it.
* **What comes back.** `{ requestId, utn, leg, status, date, trains, needs, notes, answerBy }`. Each train also has `acknowledged`. `status` is `submitted`, `confirmed`, `amended`, `pending_timeout` or `cancelled`. After `answerBy`, silence reads as `pending_timeout`, and the reply adds `turnUpAndGo`: what the passenger may still do.
* **Refusals**: a `date` no calendar holds, a key not listed here, or both a barcode and a ticket number (400). `assist_ticket_unknown` and `assist_not_found` (404), `assist_exists` (one live request a leg), `assist_closed` (an unanswered or cancelled request cannot be changed), `assist_departed` and `assist_limit` (409), `assist_wrong_journey` and `assist_nothing_needed` (422). A refunded or changed ticket answers `conflict` (409).

---

## Passenger Accounts (`/v1/auth/*` & `/v1/account`)

The request shapes are the Effect schemas in [`apps/accounts/src/contract.ts`](../apps/accounts/src/contract.ts). WebAuthn fields are base64url.

| Method & Path | Needs | Returns |
|---|---|---|
| `GET /v1/auth/methods` | | `{ passkey, email }`: the ways to sign in that this deployment is set up for |
| `POST /v1/auth/passkey/register/start` | | `{ challenge, rpId, userHandle, excludeCredentials }`, to create a passkey and with it an account |
| `POST /v1/auth/passkey/register/finish` | the new passkey | a session |
| `POST /v1/auth/passkey/start` | | `{ challenge, rpId }`, to sign in with a passkey the device finds by itself |
| `POST /v1/auth/passkey/verify` | the signed challenge | a session |
| `POST /v1/auth/email/start` | `{ email }` | `{ sent: true, attempt }`, whether or not the address has an account. `attempt` names the code that was sent. A `known` from an earlier sign-in, sent as `X-Open-GBR-Known`, still gets one when the hour's codes are gone, 5 an hour at most |
| `POST /v1/auth/email/verify` | `{ email, code, attempt? }` | a session, in a new account if the address had none. Without `attempt`, only the network that asked for the code can use it, and one of the 5 sent for `known` cannot be used at all. The session comes with `known`, good for 90 days |
| `POST /v1/auth/sign-out` | bearer | `{ signedOut: true }` |
| `GET /v1/account` | bearer | `{ userId, email, passkeys }` |
| `POST /v1/account/passkeys/start` & `/finish` | bearer, signed in within 15 minutes | as `register`, then `{ enrolled: true }` |
| `DELETE /v1/account/passkeys/{id}` | bearer, signed in within 15 minutes | the account, as `GET /v1/account`. The passkey stops signing in, its id can be added again, and every session but this one ends. `409 last_way_in` when the account would be left with no email address and no passkey for this site |
| `PATCH /v1/account/passkeys/{id}` | bearer, `{ label }` (up to 64 characters) | the account. `404 passkey_not_found` when the account does not hold it |
| `GET /v1/account/railcards` | bearer | `[{ code, label, expiresOn, isDefault }]` |
| `PUT /v1/account/railcards` | bearer, `{ code, label?, expiresOn?, isDefault }` | the saved list. `code` is `YNG`, `TSU`, `2TR`, `NEW`, `SRN`, `FAM` or `DIS`. One card is kept per code, so saving a code again replaces it, and saving one as the default makes the rest not |
| `DELETE /v1/account/railcards/{code}` | bearer | the saved list |
| `GET /v1/account/commutes` | bearer | `[{ id, originCrs, destCrs, label }]` |
| `PUT /v1/account/commutes` | bearer, `{ originCrs, destCrs, label? }` | the saved list. One route is kept once and renamed when sent again; at most 10 (`too_many_commutes`, 409) |
| `DELETE /v1/account/commutes/{id}` | bearer | the saved list |
| `GET /v1/account/assist-profile` | bearer | `{ wheelchair, rampNeeded, visualAid, hearingAid, notes }`, or `null` |
| `PUT /v1/account/assist-profile` | bearer, the same fields (`notes` up to 500 characters) | the profile. Health data: `409 consent_required` unless `assist_profile` consent is granted, and withdrawing that consent deletes the profile |
| `GET /v1/account/delay-repay` | bearer | `{ scheme, autoClaim, payout }`, or `null` |
| `PUT /v1/account/delay-repay` | bearer, `{ scheme: "dr15" \| "dr30", autoClaim, payout: "original_method" \| "bank_transfer" \| "rail_voucher" }` | the preference |
| `GET /v1/account/consents` | bearer | the consent events, oldest first |
| `POST /v1/account/consents` | bearer, `{ purpose: "terms" \| "privacy" \| "marketing" \| "assist_profile", action: "granted" \| "withdrawn", documentVersion }` | the event added. The ledger is append-only |
| `GET /v1/account/export` | bearer | the UK GDPR copy: `{ exportedAt, account, consents, railcards, commutes, assistProfile, delayRepay, tickets }`. It holds no passkey key and no session. The site serves it as a download at `/api/account/export` |
| `DELETE /v1/account` | bearer, signed in within 15 minutes (`403 reauth_required` otherwise) | `{ erasing: true }`. Every session ends, the email address and passkeys are freed and the vault is deleted, consent ledger included. Anonymised ledger entries in `open-gbr-tis` are untouched |

* **Sessions.** The gateway answers one as `{ userId, credential, expiresAt }` and takes the credential back as `Authorization: Bearer`. A browser never sees it: the site serves the same paths under `/api/` in place of `/v1/`, and keeps the credential in an `HttpOnly` cookie. There, a sign-in answers `{ "signedIn": true }`, and `GET /api/account` answers `{ "account": null }` to a visitor who is not signed in.
* **Writes name their passenger.** Another tab can change the session cookie after a page was drawn, so the site's pages send the `userId` they are showing as `x-open-gbr-passenger` with every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/account` and `/api/developers`, with the answer to an app (`POST /api/oauth/decision`) and with the approval of a purchase (`POST /api/checkout/intents/{id}/ceremony`). The site refuses a write without it (`passenger_required`), and the gateway refuses one that names anyone but the session's own passenger (`passenger_changed`) before it asks any other Worker.
* **Refusals** are RFC 7807 problems with a `code`: `passenger_required` (400, on the site), `unauthenticated` and `sign_in_refused` (401), `reauth_required` and, on the site, `cross_site_request` (403), `passkey_not_found` (404), `passenger_changed`, `already_linked`, `last_way_in`, `consent_required`, `too_many_commutes` and `too_many_tickets` (409), `commute_refused` and `ticket_refused` (422), `rate_limited` (429, with `Retry-After`) and `unavailable` (503).

---

## Developer Apps (`/v1/developers`)

What the [`/developers`](https://opengbr.sibylline.group/developers) page calls. The shapes are the Effect schemas in [`apps/clients/src/contract.ts`](../apps/clients/src/contract.ts). Every route takes a passenger's session as `Authorization: Bearer`, and the site serves the same paths under `/api/`, where each write names its passenger in `x-open-gbr-passenger` as an account write does. These routes are on the internal door only.

| Route | Body | Answers |
|---|---|---|
| `GET /v1/developers` | | `{ github: { required, linked }, apps }` |
| `POST /v1/developers/apps` | an app, as below | the app, `pending_contact` |
| `PUT /v1/developers/apps/{clientId}` | the whole app again | the app. A new contact address makes it `pending_contact` again |
| `DELETE /v1/developers/apps/{clientId}` | | `{ deleted: true }`. What it held is wiped and its id is never used again |
| `POST /v1/developers/apps/{clientId}/contact/start` | | `{ sent: true }`, once a 6-digit code is on its way to the contact address |
| `POST /v1/developers/apps/{clientId}/contact/verify` | `{ code }` | the app, `active` |
| `POST /v1/developers/github/start` | | `{ authorizeUrl }` |
| `POST /v1/developers/github/finish` | `{ code, state }` | `{ login, createdAt }` |
| `DELETE /v1/developers/github` | | `{ unlinked: true }` |

A browser app:

```json
{
  "mode": "spa",
  "name": "Cheap Trains",
  "contactEmail": "ada@example.com",
  "origins": ["https://cheap-trains.example"],
  "redirectUris": ["https://cheap-trains.example/signed-in"]
}
```

A server app has `"mode": "bff"`, and `auth` in place of the two lists: `{ "kind": "jwk", "keys": [...] }` with 1 or 2 ES256 public keys, or `{ "kind": "oidc", "jwksUri", "issuer", "subject", "audience" }`. `audience` is the `aud` your platform's tokens carry. Leave it out if the platform lets you set that to `https://opengbr.sibylline.group`.

**Refusals** are RFC 7807 problems with a `code`: `github_required` and `builder_closed` (403), `app_not_found` and `github_off` (404), `too_many_apps`, `mode_fixed`, `app_not_active`, `contact_confirmed` and `github_in_use` (409), `key_refused`, `loopback_refused`, `contact_refused` and `github_refused` (422), and those of [Passenger Accounts](#passenger-accounts-v1auth--v1account) for the session and the rate.

---

## Sign-In for Other Apps (`/oauth`)

How an app registered at [`/developers`](https://opengbr.sibylline.group/developers) gets an access token for `https://api.opengbr.sibylline.group`. Any OAuth 2.1 library can read the addresses from the discovery document. The issuer is `https://opengbr.sibylline.group`, and there is no client secret.

| Address | On | Is |
|---|---|---|
| `GET /.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | both hosts | the endpoints, scopes and methods. No ID token is issued |
| `GET /.well-known/jwks.json` | both hosts | the public keys access tokens are signed with |
| `GET /.well-known/oauth-protected-resource` | API | which issuer the API trusts (RFC 9728). A `401` names it |
| `GET /oauth/authorize` | site | where a browser app sends its visitor |
| `POST /oauth/token` | API | where every app gets its tokens |

| Scope | Opens | Server app | Browser app |
|---|---|---|---|
| `rail:read` | `/v1/stations`, `/v1/fares`, `/v1/journeys/search`, `/v1/stations/:crs/departures` | yes | yes |
| `live:read` | `/v1/live/snapshot`, `/v1/live/areas/:areaId`, `/v1/live/trains/:id` | yes | yes |
| `account:read` | `GET /v1/account`: `{ userId, email }` and nothing else | no | yes |
| `tickets:read` | `GET /v1/account/tickets`: the saved tickets, barcodes included | no | yes |
| `checkout:intent` | `POST /v1/checkout/intents`: [asks the passenger to buy something](#buying-through-another-app-v1checkoutintents) | no | yes |

An app that names no scope gets `rail:read live:read`.

**A server app** posts a form with `grant_type=client_credentials`, `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer` and `client_assertion`, which is one of:

* **A JWT signed with its own key** (`private_key_jwt`, ES256). `iss` and `sub` are the `client_id`, `aud` is the issuer above, `exp` is at most 5 minutes away, and `jti` is new each time. Each works once.
* **Its platform's OIDC token** (RS256 or ES256), whose `iss`, `sub` and `aud` are the ones it registered. Send `client_id` as well.

```bash
curl https://api.opengbr.sibylline.group/oauth/token \
  -d grant_type=client_credentials -d scope=rail:read \
  -d client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer \
  -d client_assertion="$ASSERTION"
```

**A browser app** uses the authorization code flow with PKCE (`S256` only). It sends the visitor to `/oauth/authorize` with `response_type=code`, `client_id`, `redirect_uri` (exactly as registered), `code_challenge`, `code_challenge_method=S256`, `scope` and `state`. The visitor signs in and allows it or does not. The page then posts `grant_type=authorization_code` with `code`, `code_verifier`, `client_id` and `redirect_uri`, from an origin it registered.

A code lasts 60 seconds. An access token lasts 5 minutes. A refresh token lasts 30 days, and each `grant_type=refresh_token` request answers a new one. Codes and refresh tokens work once. Using one again ends the whole grant, so two tabs must not refresh with the same token.

**Refusals** from `/oauth/token` are `{ error, error_description }` with the names in RFC 6749, and `slow_down` (429) or `temporarily_unavailable` (503). The API itself answers RFC 7807 problems: `unauthenticated` and `invalid_client` (401), `insufficient_scope`, `origin_not_allowed`, `contact_unverified` and `client_suspended` (403), and `rate_limited` (429).

### Documents for Coding Agents

Both hosts serve these. The gateway makes them from the schemas and the route table it runs with, so they cannot say something else. They need no token.

| Address | Is |
|---|---|
| `GET /openapi.json` | OpenAPI 3.1: every route an app can use, its parameters, replies and scopes. [`docs/openapi.json`](openapi.json) is the hosted site's copy |
| `GET /llms.txt` | what the API is, its routes and its rules, on one page |
| `GET /developers/setup.md` | how to register and sign in, with a prompt to paste for a server app and for a browser app |

### Limits

| What is counted | Most | Over it |
|---|---|---|
| Requests by one app | 60 a minute | `429`, `Retry-After: 60` |
| Reads by one app | 10,000 a day | `429`, and `Retry-After` is the seconds to midnight UTC |
| Purchases opened by one app | 200 a day | the same |
| Requests from one network (an IPv4 address or an IPv6 /64) | 120 a minute, and as many preflights | `429`, `Retry-After: 60` |
| Token requests from one network | 120 a minute | `slow_down`, `Retry-After: 60` |

* A read counts whether or not the edge had it. A refused request does not count against the day.
* At 80% of a day the app's contact address gets an email, once in 24 hours at most. Nothing is refused before 100%.
* A `429` problem has the address of the guide to running your own copy in `fields.selfHost`. A page may read `Retry-After`.
* A network that is over its limit is refused before its origin is looked up, so a page cannot read that one reply.
* The minute limits are counted in each Cloudflare location, so they are a brake and not an exact number. The day is exact.
* The site itself does not come through this door, and nothing an app does uses up its share.

## Buying Through Another App (`/v1/checkout/intents`)

An app cannot buy or claim by itself. `POST /v1/tickets/issue`, `/delay-repay`, `/refund` and `/change` answer every access token with `403 ceremony_required`, with a Mandate or without. The app opens a purchase, sends its visitor to the link in the answer, and gets them back with a reference:

```bash
curl https://api.opengbr.sibylline.group/v1/checkout/intents \
  -H "authorization: Bearer $ACCESS_TOKEN" -H "content-type: application/json" \
  -d '{"kind":"ticket","redirectUri":"https://app.example/bought","from":"PAD","to":"CDF","date":"2027-01-12","departAfter":"09:00"}'
```

```json
{ "data": { "intentId": "01…", "ceremonyUrl": "https://opengbr.sibylline.group/ceremony?intent=01…", "expiresAt": "2027-01-04T09:10:00.000Z", "maxPence": 11200 } }
```

| `kind` | Send | Sells |
|---|---|---|
| `ticket` | `redirectUri`, `from`, `to`, `date`, and `departAfter` and `railcard` if wanted | one single ticket for one adult: the first train from `departAfter`, or without it the cheapest of the day's first few |
| `delay_repay` | `redirectUri`, `barcode233`, `from`, `to`, `leg`, `serviceId`, and optional `boardAt` / `alightAt`, as for `/v1/tickets/delay-repay` | a claim on that ticket for that train, for at most the fare |

* **The price is ours.** It comes from the journey planner, or for a claim from the ticket and Darwin. `farePence`, or anything else that is not in the table, is ignored.
* **`redirectUri`** is one the app registered, exactly.
* **The passenger decides.** The page shows the route, each split ticket, the exact amount, and the app's name with the address they go back to. Only the passenger whose token opened the purchase can see it, signed in, and they approve it with a passkey on their account.
* **Ten minutes, once.** A purchase that is submitted is used up, even if its passkey proof is refused. Open another.
* **Afterwards** the browser goes to `redirectUri` with `intent` and `utn` added. `utn` is the ticket's reference, or for a claim the reference of the ticket it was made on. Treat both as a hint from the browser: with `tickets:read`, `GET /v1/account/tickets` says what the passenger really holds.

**Refusals:** `redirect_not_registered` (422), `insufficient_scope` (403), `app_not_active` (409), and the planner's own `not_found` when no train or fare fits.

---

## Concierge (`/v1/chat/stream`)

The passenger site calls it as `POST /api/chat/stream`, from its own pages only. It is not on the public API. The shapes are the Effect schemas in [`apps/chat/src/contract.ts`](../apps/chat/src/contract.ts).

```json
{
  "sessionId": "3f0c8f6e-2b0a-4a53-9d0e-5a1f6a1f0c11",
  "messages": [{ "role": "user", "content": "Cheapest way from Paddington to Cardiff on Tuesday morning?" }],
  "locale": "en-GB",
  "route": { "page": "results", "from": "PAD", "to": "CDF" }
}
```

Send 1 to 20 messages of up to 2,000 characters, the last from the user, in a body of up to 64 KiB. `locale` (`en-GB` or `cy-GB`) and `route` are optional. Any other field is dropped. A signed-in passenger's Railcards and tickets come from their account, never from the body.

Each event is one `data:` line of JSON:

| `type` | Carries |
|---|---|
| `open` | `mode` (`model` or `deterministic`) and `signedIn` |
| `text` | `delta`, the next words of the answer |
| `tool_call` & `tool_result` | A tool that ran, and its answer. For `rail_lookup_policy`, `data` is rail-core's `PolicyResult`: cited clauses, or `abstained` with a `reason` and an `escalation` packet. Read-only Aftercare lookups (`rail_get_assist_status`, `rail_check_order_status`, `rail_quote_refund`, `rail_quote_change`) are resolved by the gateway and stripped of barcodes, notes, health needs and pickup secrets. Split searches carry Journey's `dataSource` |
| `action_proposal` | `proposal`: a ticket purchase, Delay Repay claim, ticket refund (`rail:ticket_refund`), or booking change (`rail:ticket_change`) to sign, with its Mandate `scope`, `maxPence` and where to submit it. Nothing moves until the passenger signs |
| `done` | `finish` and `turnsLeft` |

The stream ends with `data: [DONE]`, or with `{"error":{"code","message"}}` if it failed part-way.

**Refusals, before the stream:** `invalid_request` (400), `cross_site_request` (403), `rate_limited` (429, 20 a minute from one network), `chat_budget_exhausted` (429, with `Retry-After`), `chat_model_unconfigured` (503), `chat_unavailable` (503).

---

## Live Trains (`/v1/live/*`)

Served by `open-gbr-live-ingest`. The shapes are the Effect schemas in [`packages/live-rail/src/wire.ts`](../packages/live-rail/src/wire.ts) and [`apps/live-ingest/src/contract.ts`](../apps/live-ingest/src/contract.ts).

| Path | Returns |
|---|---|
| `WS /v1/live/stream` | A `LiveSnapshot`, then one `LiveDelta` a second. Apply each with `applyDelta`. If it returns `null`, a delta was missed: read the snapshot again. With `frames=gzip`, each frame is a binary message holding the same JSON in gzip, about a fifth of the size. With `frames=gzip-compact`, frames also deduplicate places and station names per stream and omit default fields (`CompactEnvelope`, read with `createWireDecoder`) |
| `GET /v1/live/snapshot` | A `LiveSnapshot` |
| `GET /v1/live/areas/:areaId` | `{ at, feed, schematic }`: the berth diagram of a signalling area such as `D1`. Every berth, and every way out to another area, has its own place on a grid. `404` until a train has been seen there |
| `GET /v1/live/trains/:id` | A `LiveTrainDetail` with `at` and `feed`: calling points, coaches, delay reason, and what is in front |
| `GET /v1/live/health` | `{ at, feed }`, with a `200` in every state, including switched off |

The stream and the snapshot take at most one of these. With none, they cover Great Britain, trains only:

| Query | View |
|---|---|
| `area=D1` | One signalling area, with its berths, signals and routes |
| `bbox=west,south,east,north` | Trains on a map view. The box is widened to a half-degree grid, so the `scope` in the reply can be larger than the one asked for |
| `train=<id>` | One train, by the `id` in a snapshot |

* **Provenance.** Every reply carries `feed`, a `FeedHealth`: `mode` (`live` or `simulated`), `health` (`fresh`, `stale` or `unavailable`) and why. Show it. A simulated train is never marked `live`.
* **Map views.** With `bbox`, or no query at all, a train is sent again only when a map would show it differently. The signalling areas in its `berths` are right, but the berths may be from earlier. For every step, ask for the `area` or the `train`.
* **Caching.** Replies are cached at Cloudflare's edge for 3 seconds (`Cache-Control: public, s-maxage=3`).
* **When the stream is full.** At 2,000 viewers, or 10 from one address, the upgrade is refused with `429`, code `live_stream_full` and `X-Live-Fallback: poll`. Read the snapshot every 3 seconds instead. A browser's `WebSocket` hides the status, so treat any stream that will not open the same way.
* **Other refusals.** `503` with `live_ingest_disabled` (switched off), `live_ingest_starting` (the engine is booting; see `Retry-After`) or `live_ingest_unavailable` (the service cannot be reached).

### Connect the real feeds

With no credential set, the engine runs a simulated replay of about 80 trains on three main lines. Each secret holds one supplier's settings as JSON. Set any of them and the engine reads only real feeds:

| Secret on `open-gbr-live-ingest` | Feed | Where to get it |
|---|---|---|
| `RDM_KAFKA_DARWIN` | Darwin Push Port, the JSON topic | The Pub/Sub tab of the product on [Rail Data Marketplace](https://raildata.org.uk/) |
| `RDM_KAFKA_TD` | Network Rail Train Describer | As above |
| `RDM_KAFKA_TRUST` | Network Rail Train Movements | As above |
| `NROD_STOMP` | Train Describer and Train Movements, for whichever the marketplace does not supply; short-notice schedules (VSTP); and the CORPUS and SMART files that place trains on the map | Your [Network Rail Open Data](https://publicdatafeeds.networkrail.co.uk/) login. Network Rail offers no encrypted connection, so prefer the marketplace |

```jsonc
// RDM_KAFKA_DARWIN, RDM_KAFKA_TD, RDM_KAFKA_TRUST
{ "brokers": ["<bootstrap server>:9092"], "topic": "<topic>", "groupId": "<consumer group>", "username": "<consumer username>", "password": "<consumer password>" }
// NROD_STOMP
{ "username": "<email>", "password": "<password>" }
```

`bun run deploy` uploads any of these it finds in its environment. `health` is `fresh` while messages arrive from every one of Darwin and Train Describer that is connected. A secret that does not match its layout stops the engine, and the log line `live.start_failed` names it.

`NROD_STOMP` is enough by itself. In your Network Rail account, subscribe to Train Describer (all signalling areas), Train Movements (all operators), VSTP and All Reference Data. Without it, no train that Darwin does not know can be put on the map. With it and no Darwin, trains take their route, operator and calling points from the published timetable (the same R2 bucket the station boards read), so they move between stations; a train that more than one timetabled train fits has none. The log line `live.reference_loaded` gives the number of places and berths read, and `live.reference_failed` says that a download did not work. `live.timetable_loaded` gives the trains held for each day, how long the load took and the engine's memory; `live.timetable_failed` says that a load did not work.

**To switch the service off**, set `LIVE_INGEST_ENABLED` to `false`, either in the Cloudflare dashboard or in [`apps/live-ingest/cloudflare.config.ts`](../apps/live-ingest/cloudflare.config.ts) followed by a deploy.

---

## Try the Local Journey & Split-Ticket API (`bun run dev`)

Start `apps/journey` locally on `http://localhost:8788` (uses the built-in 3-corridor seed pack — zero keys required):

```bash
bun run dev
```

Example requests:

```bash
# 1. Station search by name or CRS code
curl "http://localhost:8788/v1/stations?q=Cardiff"

# 2. RSPS5045 fares + exact 5p-floor Railcard discount (e.g. 16-25 Railcard YNG)
curl "http://localhost:8788/v1/fares?from=PAD&to=CDF&date=2027-01-12&railcard=YNG&departAt=09:00"
# -> Super Off-Peak Single discounted from £60.20 (6020p) to £40.05 (4005p), £12.00 morning floor checked

# 3. Journey search + Routeing Guide + £0-fee NRCoT Condition 14 split-ticketing
curl "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=2"
# -> 08:18 PAD -> 10:12 CDF: through £149.50 vs split at SWI £129.10 (saves £20.40, £0.00 booking fee)

curl "http://localhost:8788/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&limit=1"
# -> 08:30 KGX -> 11:11 DHM: through £199.90 vs split at YRK £193.90 (saves £6.00, £0.00 booking fee)
```

---

## Refunds and Changes (`/v1/tickets/refund` & `/v1/tickets/change`)

Each has a `/quote` that says what it would pay or cost and moves nothing. The site's own pages reach them at `/api/tickets/*`, and agents through `/mcp`. The public API refuses them, as it does every ticketing route, so `docs/openapi.json` does not list them. The request shapes are the closed Effect schemas in [`apps/gateway/src/aftercare.ts`](../apps/gateway/src/aftercare.ts); a field that is not below is a `400`.

| Path | Send | Answers |
|---|---|---|
| `POST /v1/tickets/refund/quote` | `barcode233`, `serviceId?`, `boardAt?`, `alightAt?`, `outwardUsed?` | `circumstance`, `farePence`, `alreadyPaidPence`, `usedOutwardPence`, `grossPence`, `adminFeePence`, `netPence`, `maxPence` |
| `POST /v1/tickets/refund` | the same, and `mandate` | `status` (`refunded`\|`partially_refunded`), `grossReversedPence`, `adminFeePence`, `netRefundPence`, `duplicate` |
| `POST /v1/tickets/change/quote` | `barcode233`, `date`, `departs`, `ticketCode`, `travelClass?`, `serviceId?`, `boardAt?`, `alightAt?` | `crsRoute`, `circumstance`, `band`, `oldFarePence`, `newFarePence`, `fareDifferencePence`, `adminFeePence`, `totalDuePence`, `maxPence` |
| `POST /v1/tickets/change` | the same, and `mandate` | the amounts, `oldUtn`, `duplicate`, and the new `ticket` with its `barcode233` |

* **Nobody tells the gateway a price, a delay or a reason.** It reads the sale from the ledger, passengers and Railcard included, the new fare from the journey planner and the train from Darwin. `serviceId` only names the passenger's train. It waives the fee, and the Advance rule, when that train was cancelled or is 15 or more minutes late. When trains were diverted to a linked terminal, pass `boardAt` and/or `alightAt` alongside `barcode233`; an unlinked or self-collapsed station fails closed with `400 station_not_linked` before Darwin or TIS quote/money calls.
* **Sign for `maxPence`.** The Mandate is `rail:ticket_refund` (`ticket_utn`, `max_pence`) or `rail:ticket_change` (`ticket_utn`, `crs_route`, `max_pence`), lasts at most 15 minutes and works once. Anything missing, expired, for another ticket or route, or a penny under is `403` before the ledger is asked to move money.
* **Send it again after a lost reply.** The same Mandate brings back the same receipt, marked `duplicate`, and moves nothing more. For a change that receipt holds the new ticket.

| `409` code | Meaning |
|---|---|
| `ticket_void` | already refunded or changed |
| `advance_not_refundable` | an Advance ticket, and its train was not cancelled or late |
| `ticket_already_valid` | a refund by choice has to be asked for before the first day the ticket is valid |
| `nothing_to_refund` | the used half, Delay Repay and the fee leave nothing |
| `already_departed`, `new_train_departed` | too late to change from, or to, that train |
| `ticket_has_payouts` | a ticket that has paid money back cannot be changed |
| `train_not_disrupted`, `other_train` | the train named was on time, or is not the ticket's |
| `sale_record_incomplete` | the sale did not record the train or the passengers, as with tickets sold before this was kept |
| `not_a_return`, `used_fare_unknown` | `outwardUsed` on a single, or a used half that cannot be priced |

`no_such_fare` is a `404`: no train at that time sells that fare.

---

## Streamable HTTP MCP Server (`/mcp` — 18 Tools, 3 Resources + Mandate)

Connect any Streamable HTTP MCP client to `POST /mcp` (protocol version `2025-03-26`) — live on **[`https://opengbr.sibylline.group/mcp`](https://opengbr.sibylline.group/mcp)** via `open-gbr-web`'s `GATEWAY` service binding. Every tool validates its arguments with an Effect `Schema` (a bad argument is JSON-RPC `-32602`) and works in exact integer pence.

| MCP Tool | Inputs | Behaviour |
|---|---|---|
| `rail_search_split_tickets` | `from`, `to`, `date?`, `departAfter?`, `limit?`, `throughOnly?`, `adults?` (`1–9`), `children?` (`0–9`), `railcards?` (up to 9), `ticketType?` (`single`\|`return`\|`open_return`), `returnDate?`, `returnTime?` | Finds the cheapest NRCoT Condition 14 £0-fee split-ticket itinerary for the party and ticket type, as `GET /v1/journeys/search` does. `from` and `to` may be a city id, and the reply then holds the real stations of the cheapest journey. `boardAt` and `alightAt` are the stations its trains use, and `advisories` are passed on |
| `rail_search_stations` | `q?`, `limit?` (`1–50`) | Station autocomplete and lookup over the GB station directory via `JOURNEY` |
| `rail_get_fares` | `from`, `to`, `date?`, `departAt?`, `railcards?`, `ticketType?`, `adults?`, `children?` | Fare table for one pair with Railcard-discounted pence, the original struck-through pence, minimum-fare rules and restriction codes, as `GET /v1/fares` |
| `rail_live_departures` | `crs`, `to?`, `rows?` (`1–20`) | Queries live or fixture Darwin departures via the `DARWIN` service binding |
| `rail_live_trains` | one of `area?`, `bbox?`, `train?` (none = all of Great Britain) | Live train positions, delays, headcodes, operators and feed health via `LIVE_INGEST`; `503` without the binding |
| `rail_live_train_detail` | `train` | One live train: calling points, berth, delay and reason, Delay Repay eligibility |
| `rail_live_signals` | `areaId` | A signalling area's berth schematic, occupied berths, signal aspects and queuing trains |
| `rail_book_with_mandate` | `from`, `to`, `date?`, `departAfter?`, `adults?` (`0–9`), `children?` (`0–9`), `passengerIndex?` (`0–17`), `railcard?`, `farePence?`, `ticketCode?`, `travelClass?`, `couponType?`, `scheme?`, `mandate` | Sells at the journey planner's own price, or answers `no_such_fare` (see [The price of a sale](#the-price-of-a-sale)). Verifies a WebAuthn ES256 `@sibylline-labs/mandate` proof (`crs_route` + `max_pence`, offline `mandate-proof@1` or HTTP Edge PoP headers); fails closed `403` before `open-gbr-tis` on invalid, expired, wrong-route, or over-budget proofs. Open returns emit both `eticket` (`OUT:`) and `returnEticket` (`RET:`) sharing one UTN |
| `rail_inspect_eticket` | `utn` (11-char), `payload?` | Decodes and reports `IssuingSystemID` and `TEST / UNACCREDITED ISSUER` watermark status |
| `rail_check_delay_repay` | `crs`, `farePence`, `to?`, `rows?`, `ticket?`, `scheme?` | Evaluates DR15 / DR30 refunds in exact integer pence against live departures |
| `rail_check_order_status` | `reconcileKey` (`pickupSecret` opt) | Same answer as `GET /v1/orders/{reconcileKey}/status`, or with `pickupSecret` as `POST /v1/orders/pickup`. When `rail_book_with_mandate` fails in a way that may still end in a ticket, its error carries the `reconcileKey` and `pickupSecret` to ask with |
| `rail_claim_delay_repay` | `barcode233`, `from`, `to`, `boardAt?`, `alightAt?`, `leg`, `serviceId`, `mandate` | Same settlement as `POST /v1/tickets/delay-repay`. The Mandate is scoped `rail:delay_repay` to the ticket's `ticket_utn` and capped by `max_pence`; the delay is read from Darwin. When trains were diverted to a linked terminal, pass `boardAt` and/or `alightAt` alongside the sold `from` and `to`; an unlinked station fails closed (`400 station_not_linked`) before Darwin or the ledger is called. Any extra argument, such as a delay in minutes, is `-32602`. A missing, invalid, expired, other-ticket or over-cap Mandate is `403` before the ledger moves, and a repeated claim is reported as a `duplicate` and pays nothing more |
| `rail_quote_refund` | `barcode233`, `serviceId?`, `boardAt?`, `alightAt?`, `outwardUsed?` | What `POST /v1/tickets/refund/quote` answers. Moves nothing; an unlinked `boardAt`/`alightAt` fails closed (`400 station_not_linked`) before Darwin or TIS quote calls |
| `rail_refund_ticket` | the same, and `mandate` | Same refund as `POST /v1/tickets/refund`, under a `rail:ticket_refund` Mandate |
| `rail_quote_change` | `barcode233`, `date`, `departs`, `ticketCode`, `travelClass?`, `serviceId?`, `boardAt?`, `alightAt?` | What `POST /v1/tickets/change/quote` answers. Moves nothing and holds no seat; an unlinked `boardAt`/`alightAt` fails closed (`400 station_not_linked`) before Darwin or TIS quote calls |
| `rail_change_ticket` | the same, and `mandate` | Same change as `POST /v1/tickets/change`, under a `rail:ticket_change` Mandate |
| `rail_request_assist` | `barcode233` or `utn`, `leg`, `date`, `trains`, `needs`, `notes` | Same request as `POST /v1/assist`. `utn` needs `Authorization: Bearer` from the passenger who holds the ticket |
| `rail_get_assist_status` | `barcode233` or `utn`, `requestId?` | `{ requests }`, newest first. An unanswered one carries `turnUpAndGo`, to pass on to the passenger |

Resources (`resources/list`, `resources/read`, all `application/json`):

| URI | Contents |
|---|---|
| `open-gbr://live/health` | Health of the live feeds, from `LIVE_INGEST` |
| `open-gbr://railcards` | Supported Railcard codes with discount rates and minimum-fare rules |
| `open-gbr://capabilities` | The tool and resource names and which backends are bound |

---

## Barcode eTickets & Multi-Format Fulfilment (`RSPS3001` & `RSPS3030`)

Implemented as pure zero-Node ES2023 + WebCrypto modules in `packages/rail-core/src/{rsps3001,aztec,rsps3030}.ts` and exposed through `apps/tis` (`TisEntrypoint.fulfilEticket` / `verifyEticket`):

* **`RSPS3001` v03-00 Type 06:**
  * 15-char header + 218-char Base26-encoded 128-byte RSA-1024 PKCS#1 v1.5 signature over a 108-byte MSB-first bitfield and 8-byte SHA-256 seal (`233` chars total)
  * Appendix C 42-bit Base-30 11-char UTN (`ZZ` + 9-char Base-30 sequence)
  * Appendix E DEC 6-bit codec
* **Pluggable `RspSigningPort`:**
  * Backed by `RspTestSigner` (`IssuingSystemID = "ZZ"`).
  * Any live TOC issuer ID fails closed at both sign and verify time.
* **`RSPS3030` v05-02 Fulfilment:**
  * `buildRsps3030DisplayModel()` picks format `D01`, `D10` or `D11` and supplies every field and colour to all renderers
  * One sealed 233-char barcode rendered identically across:
    * ISO/IEC 24778 full Aztec SVG
    * The web ticket at `/tickets` and `/proofs`
    * Pure zero-dependency PDF 1.4 (Appendix B non-live pink/magenta styling + `SPECIMEN` banner)
    * Apple Wallet `.pkpass` ZIP archive (`PKBarcodeFormatAztec` + WebCrypto SHA-1 `manifest.json`)
    * Google Wallet `transitClass` and `transitObject` (RSPS3030 §5)
  * Every test artefact carries `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`.

---

## Google Wallet Passes

`POST /v1/tickets/google-wallet` returns `{ configured, saveUrl, transitClass, transitObject }`.

* Send `barcode233`, `from`, `to`, `fromName`, `toName`, `ticketName`, `routeDescription`, `couponType` and `purchaseDate`. `departureTime`, `restrictionCode`, `railcard` and `legs` are optional. The fare, travel date, class and passenger come from the barcode, which `open-gbr-tis` verifies first.
* `buildRsps3030GoogleWalletPass()` lays out formats `D01`, `D10` and `D11`, and chooses between the three itinerary methods of RSPS3030 §5.2.
* Without both secrets below, `configured` is `false` and `saveUrl` is `null`. The pass JSON is still complete, with `UNCONFIGURED` where the issuer id goes.
* With both, `saveUrl` is a signed `https://pay.google.com/gp/v/save/<jwt>` link. If either is malformed, the route answers `503 google_wallet_unavailable`.

To turn on signing, get an issuer id from the [Google Wallet console](https://pay.google.com/business/console), give a Google Cloud service account access to it, and store both on the gateway:

```bash
bunx cf workers secrets update GOOGLE_WALLET_ISSUER_ID --worker open-gbr-gateway --text:file ./issuer-id.txt
bunx cf workers secrets update GOOGLE_WALLET_SERVICE_ACCOUNT_KEY --worker open-gbr-gateway --text:file ./service-account.json
```

Google documents 1,800 characters as the safe length of a save link. A complete rail pass is longer, so test the link in the browsers you support.

---

## Plug In Live National Rail Data in 2 Minutes (`RDM_DARWIN_API_KEY`)

Without any API key, `open-gbr-darwin-ingest` serves real scheduled departures for every station from the published timetable in R2 (`TIMETABLE_R2`), with delays and cancellations from `open-gbr-live-ingest` laid over them when its feed is live. A train the live feed has not reported has no estimate, never an invented one. With no timetable bound at all (unit tests, zero-config local dev) it falls back to a fixed London Paddington (`PAD`) board plus modelled boards with invented delays, marked `source: "fixture"`, and the app labels them as samples. A `RDM_DARWIN_API_KEY` takes precedence over both with no code change. To switch to **Darwin LDBWS departures**:

1. Create a free [OGL v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) developer account at **[Rail Data Marketplace (`raildata.org.uk`)](https://raildata.org.uk/)**.
2. Subscribe to **Live Departure Board (`LDBWS` JSON)** (National Rail Darwin Open Data, schema: [`ldbws.json`](https://realtime.nationalrail.co.uk/LDBWS/static/ldbws.json)) and copy your consumer API key (`x-apikey`).
3. **Local Cloudflare Worker dev (`cf dev`):** create a gitignored `apps/darwin-ingest/.dev.vars` file:
   ```dotenv
   RDM_DARWIN_API_KEY=your-rdm-darwin-api-key
   ```
4. **Deployed Cloudflare Worker (`cf` CLI):** save the key in a local non-tracked file and upload it as a Worker secret:
   ```bash
   bunx cf workers secrets update RDM_DARWIN_API_KEY \
     --worker open-gbr-darwin-ingest \
     --text:file ./rdm-darwin-key.txt
   ```
   Remember to delete any temporary key file afterward and never paste keys into issues or logs.
5. Check `GET /healthz` on `open-gbr-darwin-ingest` (`"darwinConfigured": true`). Live boards cache per isolate for 30 seconds, and the 5-minute cron trigger (`*/5 * * * *`) polls `PAD`, `KGX`, `EUS`, `WAT`, and `EDB`, publishing `srn:obj:darwin/event#recorded` onto Cloudflare Queue `rail-events` (`rail-events-dlq` dead-letter queue).
