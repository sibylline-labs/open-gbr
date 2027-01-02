# Defect classes: gateway

What to check on a change to the `gateway` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#the-public-door-appsgateway), `rules/`, or the
7-vector suite in `packages/threat-sim/`.

## G1: Internal and public doors conflated

**Shape:** a route intended only for `open-gbr-web` (`/mcp`, `/v1/tickets/issue`,
`/v1/tickets/delay-repay`, `/v1/auth/*`, `/v1/account*`) becomes reachable through `fetch()`, or
`fetch()` reads a browser `Cookie` header.

**Why it kills:** third-party origins or unauthenticated callers bypass the BFF's `__Host-` cookie
isolation and CSRF checks, or invoke `/mcp` and ticketing directly on the public API host.

**Fingerprint:** `apps/gateway/src/public.ts` dispatching outside `READS` (`apps/gateway/src/reads.ts`),
`/oauth/token`, API discovery docs, `/v1/checkout/intents`, and `/v1/operator/*`, or reading
`cookie` on `fetch()`.

**Typical severity:** critical.

**Check mode:** deterministic. `tests/e2e/public-door.e2e.test.ts` and `apps/gateway/pragma.ts`
(`pragma lint . --strict`).

## G2: Wildcard or unvalidated CORS reflection

**Shape:** `Access-Control-Allow-Origin` is set to `*`, written from a raw `Origin` header, or
emitted from anywhere but Hera's `withCors`.

**Why it kills:** any arbitrary web page can read passenger data, OAuth tokens, or API responses
across origins, breaking the exact-origin developer app registry.

**Fingerprint:** any `access-control-allow-origin` header write not taking a `RegisteredOrigin`
parameter minted by `registeredOrigin()`, or a `withCors` call placed before edge-cache storage.

**Typical severity:** critical.

**Check mode:** deterministic. The CORS rules of Pragma's `EdgeGateway` (`pragma lint . --strict`)
and `tests/e2e/public-door.e2e.test.ts`.

## G3: Mandate or ceremony check skipped before TIS call

**Shape:** a ticketing or Delay Repay handler calls `TIS` without a passing `verifyMandate` (and
`checkCeremonyProof` for third-party checkout), or accepts a blank/short `SESSION_SIGNING_KEY` or
caller-supplied price/delay.

**Why it kills:** an unapproved, expired, replayed, delegated, or over-cap request issues a ticket
or triggers a Delay Repay payout past the passenger's signed authority.

**Fingerprint:** `booking.ts`, `checkout.ts`, or `mcp.ts` invoking `clients.tis` before
`verifyMandate` + `signGatewayAttestation`, `bookTicketWithMandate` selling at a `farePence` that did not
come back from `findFare`, `soldFare` matching a fare barred on that train or one adult's split price for a
party, `verifyMandate` returning success when `expectedRpId`
or `expectedOrigin` mismatches, or `mcp.ts` returning HTTP 200 instead of HTTP 403 / `-32003` on
Mandate refusal.

**Typical severity:** critical.

**Check mode:** hybrid. `packages/threat-sim` (7/7 attack & negative-mutant suite) and
`tests/e2e/checkout.e2e.test.ts` pin known bypasses, and `apps/gateway/test/fares.test.ts` the prices; new
routes require review.

## G4: Access token verified without live standing or origin binding

**Shape:** `authenticateToken` accepts an ES256 JWT without checking active app standing within the
4.5s window, drops the `(app.mode === "spa") !== (verified.passenger !== null)` check, or omits the
request `Origin` membership check against `app.origins`.

**Why it kills:** a suspended or retired app keeps reading passenger data until token expiry, or a
`bff` server token is replayed from a browser origin it never registered.

**Fingerprint:** `apps/gateway/src/access.ts` widening `STANDING_MS` past 4.5s, setting non-zero
`negativeTtlMs`, caching failures, or skipping `app.status !== "active"` / `app.origins.includes`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/gateway/test/` and `tests/e2e/oauth.e2e.test.ts`.

## G5: Caller-specific headers cached or limiters fail open

**Shape:** the edge cache stores `Access-Control-Allow-Origin` or caller headers in Cloudflare
Cache, or `quota.ts` permits requests when `PUBLIC_LIMIT`, `APP_LIMIT`, or `ClientRegistryDO` is
missing or errors.

**Why it kills:** one registered origin poisons cached replies for an unregistered origin, or an
outage turns off per-network and per-app abuse protection.

**Fingerprint:** a read cached other than through Hera's `originFreeEdgeCache`, or `quota.ts`
changing `onUnavailable: "refuse"` or catching limiter failures into success.

**Typical severity:** high.

**Check mode:** deterministic. `tests/e2e/public-door.e2e.test.ts` and `tests/e2e/quotas.e2e.test.ts`.

## G6: Operator admin guard weakened or secrets/PII logged

**Shape:** `OPERATOR_ADMIN_TOKEN` is compared non-constant-time, accepted when unset or `< 32`
characters, served with CORS headers, or a token, email address, OTP, or barcode is written to
`log.ts` / `gateway.governed_call`.

**Why it kills:** an attacker can suspend/purge arbitrary developer apps, trigger operator actions
from a browser page, or harvest passenger PII and bearers from operational logs.

**Fingerprint:** `apps/gateway/src/operator.ts` removing `constantTimeEqual`, `MIN_TOKEN_LENGTH`, or
`Effect.ensuring(forgetApp(...))`; `log.ts` logging raw headers, emails, tokens, or error messages.

**Typical severity:** high.

**Check mode:** hybrid. `tests/e2e/third-party.e2e.test.ts` inspects emitted log lines; new log
fields and operator handlers require review.

## G7: Refund or change settled on the caller's word

**Shape:** `/v1/tickets/{refund,change}` or a `/quote` under them becomes reachable through `fetch()`, or
a handler in `apps/gateway/src/aftercare.ts` calls a TIS money door without a passing `verifyMandate`
for that ticket, or takes a price, party, Railcard, circumstance, departure or used fare from the request.

**Why it kills:** a passenger or agent names their own refund, blames a train that ran on time, or swaps
a ticket for more travel than was paid for.

**Fingerprint:** a request schema in `aftercare.ts` that is not a `closedStruct` or gains one of those
fields; a used half priced below the dearest single in its band; a day compared in UTC, not
`Europe/London`; a 403 from TIS reported as `ticket_void`; or `soldFare` in `booking.ts` giving a band to a
sale whose code, class or kind is not the fare's.

**Typical severity:** critical.

**Check mode:** hybrid. `apps/gateway/test/aftercare.test.ts`, `packages/threat-sim` (S3, S4) and
`tests/e2e/public-door.e2e.test.ts` pin known bypasses; new request fields require review.

## G8: An order's ticket collected by someone who did not buy it

**Shape:** `/v1/orders/*` is served by the public `fetch()` door; a ticket, barcode or UTN is in the answer to a
`reconcileKey` alone; the pickup secret is in an address, a log or an edge cache, or is made of anything but the Mandate's signatures; or
either route, or
`rail_check_order_status`, asks the ledger before it has counted the caller's network.

**Why it kills:** the key is in the accounts and the operator's queue, so whoever reads those could travel on the
ticket. An uncounted route lets anyone load the one ledger.

**Fingerprint:** `apps/gateway/src/orders.ts` dropping `no-store`, `counted` or `closedStruct`, a pickup by `GET`,
`/v1/orders` added to `READS` in `apps/gateway/src/reads.ts`, a `reconcileKey` or `pickupSecret` field in `log.ts`,
or a proxy in `apps/web/src/server/gateway.ts` that drops `cf-connecting-ip`.

**Typical severity:** high.

**Check mode:** hybrid. `apps/gateway/test/mcp.test.ts` and `tests/e2e/recovery.e2e.test.ts`; new log fields
require review.

## G9: Concierge turn carries what the request named

**Shape:** a turn built for `open-gbr-chat` that takes a passenger, account or ticket from the request body
instead of the verified session (`apps/gateway/src/chat-turn.ts`).

**Why it kills:** a prompt or a crafted body could read another passenger's vault.

**Fingerprint:** a spread of the request body into the turn, or a new caller-named identity field.

**Typical severity:** critical.

**Check mode:** deterministic. `bun run threat-sim` (the suite now has 8 vectors; all 8 attacks are blocked and all
8 negative mutants caught) and `apps/gateway/test/chat.test.ts`.

## G10: Concierge Aftercare lookup bypasses session, ORDER_LIMIT, or leaks barcode/notes

**Shape:** `apps/gateway/src/chat-aftercare.ts` calls `tis.orderStatus` directly without `ORDER_LIMIT`
counting (`orderStatus`), calls `tis.collectOrder` or places a UTN/barcode/pickupSecret in
`ChatOrderLookup`, sends `barcode233`, `needs`, or `notes` inside `AftercareSnapshot`, or reads a
ticket or quote price from `ChatRequest` rather than the verified session and `open-gbr-tis`.

**Why it kills:** an unauthenticated caller could flood the single `TisLedger` DO, harvest tickets or
health notes through the concierge stream, or forge an Aftercare quote.

**Fingerprint:** `apps/gateway/src/chat-aftercare.ts` bypassing `orderStatus` / `quoteTicketRefund` /
`quoteTicketChange`, serializing `savedTickets` into `ChatTurnInput`, or omitting `sanitizeAssist`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/gateway/test/chat.test.ts`, `bun run threat-sim` (`S8`), and
`tests/e2e/chat.e2e.test.ts`.
