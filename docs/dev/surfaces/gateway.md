# Defect classes: gateway

What to check on a change to the `gateway` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#the-public-door-appsgateway), `rules/`, or the
7-vector suite in `packages/threat-sim/`.

## G1: Internal and public doors conflated

**Shape:** a route intended only for `open-gbr-web` (`/mcp`, `/v1/tickets/issue`,
`/v1/tickets/delay-repay`, `/v1/auth/*`, `/v1/account*`) becomes reachable through `fetch()`, or
`fetch()` reads a browser `Cookie` header.
Refund and change routes (`/v1/tickets/{refund,change}` and `/quote`) are internal in the same way.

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
The same holds for the refund and change handlers in `apps/gateway/src/aftercare.ts`, which also take
no circumstance or used fare from the caller.

**Why it kills:** an unapproved, expired, replayed, delegated, or over-cap request issues a ticket
or triggers a Delay Repay payout past the passenger's signed authority.

**Fingerprint:** `booking.ts`, `checkout.ts`, or `mcp.ts` invoking `clients.tis` before
`verifyMandate` + `signGatewayAttestation`, `verifyMandate` returning success when `expectedRpId`
or `expectedOrigin` mismatches, or `mcp.ts` returning HTTP 200 instead of HTTP 403 / `-32003` on
Mandate refusal.

**Typical severity:** critical.

**Check mode:** hybrid. `packages/threat-sim` (7/7 attack & negative-mutant suite) and
`tests/e2e/checkout.e2e.test.ts` pin known bypasses; new routes require review.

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
