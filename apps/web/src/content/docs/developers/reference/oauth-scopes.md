---
title: OAuth 2.1 & Scopes
description: Complete reference for Open GBR's OAuth 2.1 discovery endpoints, scopes, public API read routes, token lifetimes, assertion claims, and RFC 6749 / RFC 7807 error codes.
pillar: Build & OAuth Apps
tier: reference
---

Open GBR's OAuth 2.1 Authorization Server runs in `open-gbr-clients` behind `open-gbr-gateway` and `open-gbr-web`. Issuer: **`https://opengbr.sibylline.group`**. Resource server: **`https://api.opengbr.sibylline.group`**. There is no dynamic client registration endpoint and no client secret.

## Discovery & Protocol Endpoints

| Method & Path | Host | Purpose |
|---|---|---|
| `GET /.well-known/oauth-authorization-server` | Both hosts | RFC 8414 authorization server metadata (`Cache-Control: public, max-age=300`). |
| `GET /.well-known/openid-configuration` | Both hosts | Same metadata plus OIDC compatibility fields. No ID token is issued. |
| `GET /.well-known/jwks.json` | Both hosts | Active ES256 public verification keys (`OAUTH_JWT_SIGNING_KEY` versions). |
| `GET /.well-known/oauth-protected-resource` | API host | RFC 9728 protected resource metadata naming issuer `https://opengbr.sibylline.group`. Referenced in `401 WWW-Authenticate`. |
| `GET /oauth/authorize` | Site host | Browser PKCE (`S256`) authorization endpoint backed by `/oauth/consent`. |
| `POST /oauth/token` | API host | Exchanges `authorization_code`, `refresh_token`, or `client_credentials` assertions for 5-minute ES256 access tokens. |

## Scopes & Governed Public Read Routes

If an app omits `scope`, it receives `rail:read live:read`.

| Scope | Routes | Edge Cache | `bff` Server | `spa` Browser |
|---|---|---|---|---|
| `rail:read` | `/v1/stations` (`3600s`), `/v1/fares` (`30s`), `/v1/journeys/search` (`30s`), `/v1/stations/:crs/departures` (`15s`) | Public body-only | Yes | Yes |
| `live:read` | `/v1/live/snapshot`, `/v1/live/areas/:areaId`, `/v1/live/trains/:id` | Public (`3s`) | Yes | Yes |
| `account:read` | `GET /v1/account` — returns `{ userId, email }` only | `private, no-store` | No | Yes |
| `tickets:read` | `GET /v1/account/tickets` — passenger's saved eTickets (barcodes included) | `private, no-store` | No | Yes |
| `checkout:intent` | `POST /v1/checkout/intents` — opens a purchase ceremony priced by the gateway; passenger approves with their own passkey on `/ceremony` and returns with `intent` and `utn` | — | No | Yes |

## Grant Types & Lifetimes

| Artifact | Lifetime | Replay Policy |
|---|---|---|
| Authorization code | `60` seconds | Single-use; replay revokes the entire grant. |
| Access token (ES256 JWT) | `300` seconds (`5` minutes) | Stateless verification + `4.5s` isolate app-standing check. |
| Refresh token (`spa` only) | `30` days | Rotates on every refresh; replay revokes the entire grant. |
| `private_key_jwt` assertion (`bff`) | `exp` at most `5` minutes ahead | `jti` stored until expiry; strictly single-use. |

### `client_credentials` Form Parameters (`POST /oauth/token`)

- `grant_type=client_credentials`
- `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
- `client_assertion=<ES256 private_key_jwt OR RS256/ES256 workload OIDC JWT>`
- `client_id=<ULID>` (required for workload OIDC; matches `iss`/`sub` for `private_key_jwt`)
- `scope` (optional; subset of `rail:read live:read`)

## Error Responses

- **`POST /oauth/token`** responds with standard RFC 6749 JSON `{ "error", "error_description" }` (`invalid_request`, `invalid_client`, `invalid_grant`, `unauthorized_client`, `unsupported_grant_type`, `invalid_scope`, plus `429 slow_down` and `503 temporarily_unavailable`) and `Cache-Control: no-store`.
- **Governed `/v1/*` API routes** respond with RFC 7807 `application/problem+json` carrying `code`: `unauthenticated` (`401`), `invalid_client` (`401`), `insufficient_scope` (`403`), `origin_not_allowed` (`403`), `origin_not_registered` (`403` on preflight), `contact_unverified` (`403`), `client_suspended` (`403`), `not_found` (`404`), `rate_limited` (`429`).
