---
title: Build & OAuth Apps
description: Build your own UK rail frontend or backend on https://api.opengbr.sibylline.group using OAuth 2.1 with zero shared secrets, exact-origin CORS, and EU-resident passwordless passenger vaults.
pillar: Build & OAuth Apps
tier: overview
---

Open GBR welcomes third-party UK rail frontends, mobile apps, and backend integrations without handing out static shared API keys or exposing wildcard CORS (`*`). Register your app at [`/developers`](/developers), verify a contact email, and obtain short-lived ES256 access tokens over standard **OAuth 2.1** (`issuer: https://opengbr.sibylline.group`).

- **Browser apps (`spa`) with PKCE (`S256`)** — Register up to 5 exact `https://` origins and 5 redirect URIs, send passengers to `/oauth/authorize`, and call `https://api.opengbr.sibylline.group` with exact-origin CORS and optional passenger consent (`account:read`, `tickets:read`).
- **Server apps (`bff`) with zero client secrets** — Authenticate `client_credentials` using up to 2 ES256 public JWKs (`private_key_jwt`) or your cloud platform's workload OIDC tokens (RS256/ES256). Private keys are never accepted.
- **Passwordless EU passenger accounts** — Passengers sign in at [`/account`](/account) with WebAuthn passkeys or 6-digit email OTP into an isolated EU-resident `PassengerVaultDO` holding saved tickets, Railcards, commutes, explicit-consent Passenger Assist profiles, and one-click UK GDPR export and deletion.
- **Fail-closed public door** — `https://api.opengbr.sibylline.group` strips cookies, serves scoped GET reads only, propagates app suspension within 5 seconds, and decorates CORS outside the shared edge cache.

```mermaid
flowchart LR
  Builder["Builder (/developers)"] --> Reg["open-gbr-clients (EU)"]
  BrowserApp["Browser App (spa · PKCE S256)"] -->|"GET /oauth/authorize"| Web["open-gbr-web (/oauth/consent)"]
  BrowserApp -->|"POST /oauth/token"| Api["api.opengbr.sibylline.group"]
  ServerApp["Server App (bff · JWT / OIDC)"] -->|"POST /oauth/token"| Api
  Api -->|"ES256 Access Token (5 min)"| Reads["/v1/stations · /v1/fares · /v1/journeys/search · /v1/live/*"]
```

## Where to Start

:::cards
- [Developers Quickstart](/docs/developers/quickstart) — Register your first app, verify its contact code, and discover OAuth 2.1 endpoints in two minutes.
- [Origin Story](/docs/developers/concepts/origin-story) — Why Open GBR refuses wildcard CORS and shared API keys in favour of exact-origin OAuth 2.1.
- [Build a Browser App](/docs/guides/build-browser-app) — End-to-end PKCE (`S256`) walkthrough with consent, single-use refresh tokens, and CORS verification.
- [OAuth 2.1 & Scopes Reference](/docs/developers/reference/oauth-scopes) — Discovery URLs, scopes, token lifetimes, assertion claims, and RFC 6749 / RFC 7807 error codes.
:::
