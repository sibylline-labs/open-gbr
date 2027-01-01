---
title: Origin Story
description: Why Open GBR built a zero-secret OAuth 2.1 public door with exact-origin CORS instead of handing out static API keys or opening wildcard cross-origin access.
pillar: Build & OAuth Apps
tier: origin-story
---

As soon as Open GBR went live with 2,632 stations, `RSPS5045` fares, £0-fee split-ticketing, and live GB train streaming, builders naturally asked to plug their own UK rail UIs, mobile clients, and commute bots into the backend.

## Why Wildcard CORS and Static API Keys Break Down

The fast-and-loose way to open a public API is to slap `Access-Control-Allow-Origin: *` on every route or hand out long-lived `X-API-Key` strings. Both approaches fail almost immediately in production:

1. **Unaccountable scraping & abuse:** An anonymous wildcard API cannot identify which site is hammering upstream National Rail feeds or revoke a misbehaving caller without cutting off everyone else.
2. **Leaked browser secrets:** Embedding a static API key inside a client-side JavaScript bundle guarantees it will be copied into third-party sites within hours.
3. **Cache-poisoned CORS headers:** Naïve gateways cache full HTTP responses at the CDN edge, inadvertently caching `Access-Control-Allow-Origin: https://app-a.example` and serving it (or reflecting an attacker's `Origin` header) to unrelated callers.
4. **Password and vendor bloat:** Bolting a commercial SaaS identity provider onto a public reference rail app adds lock-in, monthly seat fees, and unnecessary PII custody.

## The Structural Design Choice

Open GBR solved both third-party apps and passenger identity with two small EU-jurisdiction Domain Workers (`open-gbr-accounts` and `open-gbr-clients`) behind a split-door gateway (`open-gbr-gateway`):

- **Two isolated gateway doors:** `InternalGatewayEntrypoint` serves `open-gbr-web` exclusively (enforced statically by `pragma lint`). The public hostname (`api.opengbr.sibylline.group`) runs `fetch()`, strips cookies on arrival, blocks every write and `/mcp` route, and demands a valid short-lived ES256 access token.
- **Zero shared secrets:** Browser apps use OAuth 2.1 PKCE (`S256`) bound to exact `https://` origins; server apps use ES256 `private_key_jwt` or platform workload OIDC.
- **Verified contact & 5-second kill switch:** Every app verifies a contact email before becoming active, and the gateway re-checks app standing every 4.5 seconds per isolate so suspending an app stops it across the edge within 5 seconds.
- **One EU vault per passenger:** Passkeys and optional email OTP require zero external identity vendors, and deleting an account wipes its Durable Object cleanly while leaving anonymised `LENNON` ledger rows intact.
