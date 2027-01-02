# Defect classes: clients

What to check on a change to the `clients` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#developer-apps-appsclients) and the developer, OAuth,
and checkout suites (`apps/clients/test/`, `tests/e2e/developers.e2e.test.ts`,
`tests/e2e/oauth.e2e.test.ts`, `tests/e2e/checkout.e2e.test.ts`).

## C1: Wildcard origin, non-HTTPS origin, or private JWK accepted

**Shape:** app registration accepts a wildcard origin (`*`), path/query in an origin, plain `http://`
on a non-loopback host, or a JWK containing private key component `d` (or echoes the rejected key).

**Why it kills:** widens exact-origin CORS to untrusted hosts or exposes a developer's accidentally
pasted private key in storage, responses, or logs.

**Fingerprint:** `apps/clients/src/contract.ts`, `developers.ts`, or `keys.ts` relaxing `AppOrigin`
validation, skipping private-member refusal (`d`, `p`, `q`, `dp`, `dq`, `qi`), or echoing raw JWK
inputs in errors.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/clients/test/` and `tests/e2e/developers.e2e.test.ts`.

## C2: Retired client ID revived or stale origin index trusted

**Shape:** a `deleted_retired` client ID can be re-registered or reinstated, or `originStanding`
trusts the `origin:<sha256>` index without confirming the app's own `client:<ulid>` object is
`active`.

**Why it kills:** a new builder can hijack a retired app's ID/grants, or a suspended/deleted app
continues receiving CORS headers after suspension.

**Fingerprint:** `client-registry-do.ts` or `lifecycle.ts` allowing transitions out of
`deleted_retired`, deleting the tombstone row, or skipping the live `client:<ulid>` standing check.

**Typical severity:** high.

**Check mode:** deterministic. `apps/clients/test/` and `tests/e2e/developers.e2e.test.ts`.

## C3: OAuth code, refresh token, or assertion replayed or spent before checks

**Shape:** an authorization code, refresh token, or `private_key_jwt` `jti` can be exchanged more
than once, reuse does not revoke the entire grant, PKCE S256 is bypassed, or a code is consumed
before verifying `OAUTH_JWT_SIGNING_KEY` and client standing.

**Why it kills:** enables token theft/replay, breaks OAuth 2.1 replay detection, or permanently
burns a passenger's authorization code on server misconfiguration.

**Fingerprint:** `oauth-grants-do.ts`, `oauth.ts`, `proof.ts`, or `tokens.ts` storing plaintext
codes/refresh tokens, omitting replay-triggered grant revocation, or mutating before validation.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/clients/test/` and `tests/e2e/oauth.e2e.test.ts`.

## C4: Signing key fails open or private coordinates leak to JWKS

**Shape:** `/oauth/token` signs with a fallback key when `OAUTH_JWT_SIGNING_KEY` is unset/malformed,
or `signingKeys` / `/.well-known/jwks.json` includes `d` or non-public JWK fields.

**Why it kills:** allows forged access tokens with a predictable key or publishes the OAuth signing
private key to the internet.

**Fingerprint:** `apps/clients/src/tokens.ts` or `keys.ts` falling back instead of failing closed
(`503`), or serializing full private JWK objects into JWKS output.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/clients/test/` and `tests/e2e/oauth.e2e.test.ts`.

## C5: Checkout intent double-spent or open redirect on return

**Shape:** `spendCheckout` allows two concurrent submissions to settle one `CheckoutIntentDO`, a
refused proof leaves the intent `open`, another passenger can distinguish an existing intent from a
nonexistent one (oracle), or `/ceremony/return` redirects to an unverified URL or suspended app.

**Why it kills:** double-issues tickets from one intent, enables passkey-proof brute force, leaks
intent existence, or turns `/ceremony/return` into an open redirect.

**Fingerprint:** `checkout-intent-do.ts` or `checkout.ts` separating status read from `open -> spent`
write, returning different errors for foreign vs missing intents, or omitting the active-app +
registered-redirect check on return.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/clients/test/` and `tests/e2e/checkout.e2e.test.ts`.

## C6: Outbound JWKS redirect/SSRF or GitHub token retained

**Shape:** workload-OIDC JWKS fetching follows HTTP 3xx redirects or reads unbounded response bodies,
or a builder's GitHub OAuth access token is persisted or logged after reading profile metadata.

**Why it kills:** turns JWKS resolution into an SSRF/memory-exhaustion vector or creates a stored
third-party credential liability.

**Fingerprint:** `apps/clients/src/proof.ts` or `github.ts` allowing `redirect: "follow"`, omitting
response byte caps, or writing GitHub access tokens to SQLite or `log.ts`.

**Typical severity:** high.

**Check mode:** hybrid. `apps/clients/test/` covers unit cases; outbound fetch options require review.
