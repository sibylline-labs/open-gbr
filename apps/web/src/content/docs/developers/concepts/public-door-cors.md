---
title: Public Door & CORS
description: How Open GBR separates InternalGatewayEntrypoint from the public api door, enforces exact-origin CORS statically, and prevents cross-origin edge cache poisoning.
pillar: Build & OAuth Apps
tier: concept
---

`open-gbr-gateway` exposes two completely separate entrypoints declared in `apps/gateway/pragma.ts`. Neither can stand in for the other:

- **`InternalGatewayEntrypoint` (`internal` door):** Service-binding only, restricted by `pragma lint --strict` exclusively to `open-gbr-web`. Serves the entire API, `/mcp`, `/v1/developers*`, passenger account routes, and ticket writes.
- **Public API (`fetch()` on `https://api.opengbr.sibylline.group`):** Drops any incoming `Cookie` header immediately before routing, refuses every non-discovery/non-token request without a valid ES256 Bearer access token (`401` with RFC 9728 `WWW-Authenticate`), and exposes the 9 governed `GET` read routes (`apps/gateway/src/reads.ts`) plus `POST /v1/checkout/intents` (which opens a passkey ceremony on `/ceremony` without issuing tickets directly). Ticket write routes and `/mcp` are unreachable here.

## What Every Public Request Must Pass

1. **Token signature & claims (`apps/gateway/src/access.ts`):** Verifies the ES256 signature against `open-gbr-clients`'s published JWKS, plus `iss` (`https://opengbr.sibylline.group`), `aud` (`https://api.opengbr.sibylline.group`), `typ`, and expiry (`<= 5` minutes).
2. **Active app standing (within 5 seconds):** Queries `open-gbr-clients` (`ClientRegistryDO` by `client:<ulid>`) and caches the standing in each isolate for **4.5 seconds**. Suspending or deleting an app cuts off its tokens within 5 seconds regardless of stale origin indexes.
3. **Origin binding:** If a request includes an `Origin` header, that exact origin must belong to the token's own active app (else `403 origin_not_allowed`).
4. **Scope table (`READS` in `apps/gateway/src/public.ts`):** The request path must match one of the nine governed read routes, and the token must hold that route's exact scope (`rail:read`, `live:read`, `account:read`, or `tickets:read`). Passenger-owned reads (`account:read`, `tickets:read`) also assert `passenger !== null` so a server `client_credentials` token can never reach them.

## Exact-Origin CORS & Body-Only Edge Caching

Open GBR enforces two structural invariants around cross-origin responses:

- **Zero wildcard CORS, enforced by `ast-grep`:** `apps/gateway/src/cors.ts` is the sole module allowed to write `Access-Control-Allow-Origin`, and it accepts only a branded `RegisteredOrigin` minted by a live registry lookup. Two `ast-grep` rules (`no-wildcard-cors` and `no-unvalidated-origin-reflect`) fail CI on any shortcut. CORS headers are applied **after** route execution, so `401`, `403`, `404`, and `503` refusals follow the exact same rule and always emit `Vary: Origin`.
- **Body-only edge cache (`apps/gateway/src/edge-cache.ts`):** Shared public rail reads (`/v1/stations` 3600 s, `/v1/fares` & `/v1/journeys/search` 30 s, `/v1/stations/:crs/departures` 15 s, `/v1/live/*` 3 s) store only the response body and `Content-Type` at Cloudflare's edge. CORS headers, `X-Request-Id`, and cache headers are decorated per caller outside the cache, preventing one registered origin's header from ever leaking to another caller or an unregistered site.
- **No caching of passenger reads:** `account:read` and `tickets:read` responses always return `Cache-Control: private, no-store`.

Verified in real `workerd` by `tests/e2e/public-door.e2e.test.ts` across two registered origins and an unregistered origin.
