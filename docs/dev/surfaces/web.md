# Defect classes: web

What to check on a change to the `web` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#from-the-browser-to-the-vault),
`apps/web/src/server/account.ts`, `apps/web/src/server/gateway.ts`, and `apps/web/src/server/oauth.ts`.

## W1: Session bearer exposed to script or cookie attributes weakened

**Shape:** `__Host-open-gbr-session` drops `HttpOnly`, `Secure`, `SameSite=Lax`, or `Path=/`, adds a
`Domain` attribute, leaks the `gbr_` bearer in JSON responses, or sets/drops the cookie on a read
route.

**Why it kills:** XSS or sibling subdomains can steal the passenger's bearer, or a racy read can
overwrite a concurrent sign-in or sign-out.

**Fingerprint:** `apps/web/src/server/account.ts` forwarding raw gateway sign-in JSON instead of
`{ signedIn: true }`, altering `COOKIE`/`cookie()`, or setting `set-cookie` outside `starts`/`ends`/`erases`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/web/test/` and `tests/e2e/accounts.e2e.test.ts`.

## W2: Cross-site state change allowed (missing Origin check)

**Shape:** a `POST`, `PUT`, `PATCH`, or `DELETE` handler on `/api/auth/*`, `/api/account*`,
`/api/developers*`, `/api/oauth/*`, or `/api/checkout/*` proceeds when
`request.headers.get("origin") !== url.origin`.

**Why it kills:** enables cross-site request forgery to sign a victim into an attacker's account,
consent to an OAuth app, or mutate account preferences.

**Fingerprint:** `apps/web/src/server/account.ts` weakening the `method !== "GET"` exact-origin
guard or adding a mutating route outside `handleAccount`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/web/test/` and `tests/e2e/accounts.e2e.test.ts`.

## W3: Framing or security headers dropped on ceremony/app pages

**Shape:** `withSecurityHeaders` omits `X-Frame-Options: DENY`, `frame-ancestors 'none'` in CSP, or
`X-Content-Type-Options: nosniff`, or a route bypasses `withSecurityHeaders`.

**Why it kills:** clickjacking can frame WebAuthn passkey sign-in, OAuth consent, or Mandate
checkout ceremonies.

**Fingerprint:** `apps/web/src/server/gateway.ts` weakening `withSecurityHeaders` or returning
early from `createWebFetchHandler` without wrapping the response (except accepted WebSocket upgrades).

**Typical severity:** high.

**Check mode:** deterministic. `apps/web/test/` and `tests/e2e/web-meta.e2e.test.ts`.

## W4: Unbounded proxy body, unallowlisted headers, or silent fallback on writes

**Shape:** `/api/tickets/*`, `/api/account*`, or `/mcp` skips `readCappedBody` (65,536 bytes),
forwards arbitrary headers (including `cookie` to `/api/live/*`), or falls back to synthetic local
data when `GATEWAY` is unbound on ticketing, accounts, live, or MCP routes.

**Why it kills:** permits memory exhaustion, leaks session cookies into non-account backends, or
silently masks a broken service binding with fake ticketing/live responses.

**Fingerprint:** `apps/web/src/server/gateway.ts` or `proxy.ts` raising/removing `MAX_BODY_BYTES`,
removing `FORWARDED_*_HEADERS` allowlists, keeping `cookie` in `handleLive`, or returning 200
fallback on unbound writes.

**Typical severity:** high.

**Check mode:** deterministic. `apps/web/test/` and `tests/e2e/topology.e2e.test.ts`.

## W5: Open redirect in OAuth authorize or ceremony return

**Shape:** `/oauth/authorize` redirects anywhere outside `/oauth/consent`, or `/ceremony/return`
redirects to a query-controlled URL instead of the settled intent's `back` field from the gateway.

**Why it kills:** turns Open GBR's trusted origin into a phishing or OAuth token-redirection vector.

**Fingerprint:** `apps/web/src/server/oauth.ts` or `account.ts` (`handleCeremonyReturn`) reading a
redirect target from query parameters rather than the gateway's settled intent response.

**Typical severity:** high.

**Check mode:** deterministic. `tests/e2e/oauth.e2e.test.ts` and `tests/e2e/checkout.e2e.test.ts`.

## W6: Account write not tied to the passenger on the page

**Shape:** a non-GET route on `/api/account*` is sent on without `x-open-gbr-passenger`, takes the name
from the cookie instead of the page, or the gateway calls a Worker before it compares the name with
the bearer's user.

**Why it kills:** another tab can change the cookie after the page was drawn, so one passenger's
Railcards, commutes or health data land in the next passenger's vault, or the wrong account is erased.

**Fingerprint:** `apps/web/src/server/account.ts` narrowing `isAccountWrite` or filling in a missing
name, `apps/web/src/lib/account.ts` sending an account write other than through `writeAs`, or
`apps/gateway/src/accounts.ts` giving a route its claim without `namedSession`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/web/test/account.test.ts`, `apps/gateway/test/accounts.test.ts`
and `tests/e2e/topology.e2e.test.ts`.

## W7: App consent, developer or purchase write not tied to the passenger on the page

**Shape:** a non-GET route on `/api/developers*`, `/api/oauth/decision` or
`/api/checkout/intents/*/ceremony` is sent on without `x-open-gbr-passenger`, a route that changes
something is marked `reads`, or the gateway calls a Worker before it compares the name with the
bearer's user.

**Why it kills:** another tab can change the cookie after the page was drawn, so an app is let in to
the next passenger's account, or is registered to the wrong builder, by somebody who was shown
another account.

**Fingerprint:** `apps/web/src/server/account.ts` exempting a route from `writes` or filling in a
missing name; `apps/web/src/lib/consent.ts`, `developers.ts` or `checkout.ts` sending a write other
than through `writeAs`; or `apps/gateway/src/oauth.ts`, `developers.ts` or `checkout.ts` taking a
write's session from `presentedSession` and not `namedSession`. GitHub's redirect to
`/api/developers/github/callback` names nobody, and is held by its one-use `state`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/web/test/account.test.ts`, `apps/gateway/test/accounts.test.ts`,
`apps/gateway/test/checkout.test.ts`, and the oauth, developers and checkout suites in `tests/e2e/`.

## W8: Known-browser token exposed or sent too widely

**Shape:** `__Host-open-gbr-known` drops `HttpOnly`, `Secure`, `SameSite=Lax` or `Path=/`, adds a
`Domain` attribute, is set by anything but a sign-in, reaches a response body, or is sent on by any route
but `/api/auth/email/start`.

**Why it kills:** whoever reads the token learns that the address was signed in to from this browser, and
can use up the codes kept for its passenger.

**Fingerprint:** `apps/web/src/server/account.ts` writing an upstream `known` that `KNOWN_RE` has not
matched, setting `x-open-gbr-known` outside `EMAIL_START`, or keeping the cookie after the account is
deleted.

**Typical severity:** medium.

**Check mode:** deterministic. `apps/web/test/` and `tests/e2e/accounts.e2e.test.ts`.
