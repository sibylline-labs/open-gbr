---
title: Known Limitations
description: Operational caps, token lifetimes, scope boundaries, and current non-goals for third-party developer apps, OAuth 2.1, and passenger accounts.
pillar: Build & OAuth Apps
tier: known-limitations
---

These limits are enforced structurally in `apps/clients/src/contract.ts`, `apps/accounts/src/contract.ts`, and `apps/gateway/cloudflare.config.ts`.

## Developer App & OAuth Bounds

- **Per-builder and per-app quotas:** Maximum **10 apps** per builder (`409 too_many_apps`), **5 origins** and **5 redirect URIs** per `spa` app, and **2 ES256 public keys** per `bff` app. App mode (`spa` vs `bff`) is immutable after creation (`409 mode_fixed`).
- **Public API scope & checkout ceremony:** The public hostname (`api.opengbr.sibylline.group`) serves the 9 scoped `GET` read routes (`rail:read`, `live:read`, `account:read`, `tickets:read`) plus `POST /v1/checkout/intents` (`checkout:intent`), which prices a purchase server-side and returns a `ceremonyUrl` on `/ceremony` where the passenger approves with their own passkey. Direct ticket writes and `/mcp` remain internal-door only.
- **Public API quotas:** One app may make **60 requests/minute**, **10,000 reads/day**, and **200 checkouts/day** (resetting at midnight UTC); one network may make **120 requests/minute**. Over-quota requests return `429` with `Retry-After`.
- **Machine-readable API specs:** `GET /openapi.json` (OpenAPI 3.1), `GET /llms.txt`, and `GET /developers/setup.md` are served on both the site and API hosts.
- **No OIDC ID tokens:** `/.well-known/openid-configuration` is served for library compatibility, but Open GBR is an OAuth 2.1 authorization server and issues **access tokens only** — never an OIDC `id_token`.
- **Single-use codes and refresh tokens:** Authorization codes expire in **60 seconds**; access tokens expire in **5 minutes**; refresh tokens expire in **30 days** and rotate on every use. Reusing a spent code or refresh token immediately revokes the entire grant.
- **Contact email required to activate:** Changing `contactEmail` returns an app to `pending_contact` until a new 6-digit code (5-minute TTL, 5 guesses max, 10 sends/hour per builder) is verified. Without `EMAIL_FROM` configured, `startContact` returns `503`.
- **Loopback origins disabled in production:** `http://localhost` and `http://127.0.0.1` are refused (`422 loopback_refused`) unless `CLIENTS_ALLOW_LOOPBACK=true` (local dev mode only).

## Passenger Account & Rate Limits

- **Vault capacity caps:** Up to **200 saved tickets** per passenger vault (max 12 per import batch), up to **10 saved commutes** (`409 too_many_commutes`), one saved Railcard per code, and max **500 characters** in `assist-profile.notes`.
- **Re-authentication window:** Enrolling an additional passkey or deleting an account (`DELETE /v1/account`) requires a fresh sign-in within the last **15 minutes** (`403 reauth_required`).
- **Edge rate limits:** Sign-in routes allow **30 tries/minute** per route per network (IPv4 or IPv6 `/64`), **10 emailed codes/minute** per network (5/hour for an address from one network, 20/hour in all, and 5 more for browsers whose last sign-in by email was to it), and **120 token requests/minute** per network on `/oauth/token`.
- **App suspension lag:** A suspended or deleted app is blocked across edge isolates within **5 seconds** (4.5 s standing cache); already-minted access tokens expire in at most 5 minutes.
