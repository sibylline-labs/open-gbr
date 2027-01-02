---
title: Accounts & Apps API
description: Complete internal BFF and gateway endpoint reference for passwordless passkey/email sign-in, EU passenger vaults, GDPR export/erasure, and developer app management.
pillar: Build & OAuth Apps
tier: reference
---

All routes below are served on `open-gbr-gateway`'s `internal` door (`/v1/*`) and proxied by `open-gbr-web` under `/api/*` using the `HttpOnly` `__Host-open-gbr-session` cookie (with same-origin checks on every `POST`, `PUT`, `PATCH`, and `DELETE`). Effect schemas live in `apps/accounts/src/contract.ts` and `apps/clients/src/contract.ts`.

## Passenger Auth & Vault Routes (`/v1/auth/*`, `/v1/account*`)

| Method & Path | Auth Requirement | Response / Behaviour |
|---|---|---|
| `GET /v1/auth/methods` | None | `{ passkey, email }` supported by this deployment. |
| `POST /v1/auth/passkey/register/start` | None | `{ challenge, rpId, userHandle, excludeCredentials }` (5-minute TTL). |
| `POST /v1/auth/passkey/register/finish` | Registration payload | Creates account + session (`{ signedIn: true }` on `/api/*`). |
| `POST /v1/auth/passkey/start` | None | `{ challenge, rpId }` for discoverable passkey sign-in. |
| `POST /v1/auth/passkey/verify` | Signed assertion | Opens a 30-day session (rolling on use, at most once/day). |
| `POST /v1/auth/email/start` | `{ email }` | `{ sent: true, attempt }` unconditionally (5 codes/hour for an address from one network, 20 in all). Sent with the `known` of an earlier sign-in as `X-Open-GBR-Known`, it can use 5 more kept for such browsers. On `/api/*` the cookie `__Host-open-gbr-known` stands in for that header. |
| `POST /v1/auth/email/verify` | `{ email, code, attempt? }` | Opens a session (creates an account if new). Without `attempt`, only the network that asked can use the code, and one of the 5 kept for a `known` browser cannot be used at all. Also answers `known`, good for 90 days, which `/api/*` puts in that cookie instead. |
| `POST /v1/auth/sign-out` | Session | `{ signedOut: true }`; revokes session in vault and clears cookie. |
| `GET /v1/account` | Session | `{ userId, email, passkeys }` (`{ account: null }` on `/api/account` when signed out). |
| `POST /v1/account/passkeys/start` & `/finish` | Session (`<= 15m` reauth) | Enrols an additional WebAuthn passkey (`{ enrolled: true }`). |
| `DELETE /v1/account/passkeys/{id}` | Session (`<= 15m` reauth) | `{ userId, email, passkeys }`; removes the passkey and ends every other session. `409 last_way_in` when nothing else signs in to the account. |
| `PATCH /v1/account/passkeys/{id}` | Session, `{ label }` | `{ userId, email, passkeys }`; renames the passkey (max 64 chars). `404 passkey_not_found` if the account does not hold it. |
| `GET` / `PUT` / `DELETE /v1/account/railcards[/{code}]` | Session | Saved Railcards (`YNG`, `TSU`, `2TR`, `NEW`, `SRN`, `FAM`, `DIS`); one per code, one default. |
| `GET` / `PUT` / `DELETE /v1/account/commutes[/{id}]` | Session | Saved station pairs (max 10; `409 too_many_commutes`). |
| `GET` / `PUT /v1/account/assist-profile` | Session + consent | `{ wheelchair, rampNeeded, visualAid, hearingAid, notes }` (max 500 chars); `409 consent_required` without `assist_profile` consent. |
| `GET` / `PUT /v1/account/delay-repay` | Session | `{ scheme: "dr15"\|"dr30", autoClaim, payout: "original_method"\|"bank_transfer"\|"rail_voucher" }`. |
| `GET` / `POST /v1/account/consents` | Session | Append-only consent ledger (`terms`, `privacy`, `marketing`, `assist_profile`; `granted`\|`withdrawn`). |
| `GET /v1/account/export` | Session | Full UK GDPR JSON export (`open-gbr-account-export.json` download on `/api/*`); no passkey secrets or session hashes. |
| `GET /v1/account/apps` | Session | Apps that hold a working grant: `{ apps: [{ clientId, name, origins, scopes, grantedAt }] }`, at most 200 apps. |
| `DELETE /v1/account/apps/{clientId}` | Session | `{ revoked: true }`; ends that app's grants, codes and refresh tokens at once. Access tokens it holds run out within 5 minutes. |
| `DELETE /v1/account` | Session (`<= 15m` reauth) | `{ erasing: true }`; deletes sessions, developer apps, identities, and schedules full vault wipe. |

Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/account` carries the `userId` its page is showing in an `x-open-gbr-passenger` header. Without one it is refused with `400 passenger_required`. When the session belongs to someone else by then, it is refused with `409 passenger_changed` and nothing changes.

## Developer Portal Routes (`/v1/developers*`)

Every route requires an active passenger session (internal door only):

| Method & Path | Body | Response |
|---|---|---|
| `GET /v1/developers` | — | `{ github: { required, linked }, apps }`. |
| `POST /v1/developers/apps` | `AppDetails` (`spa` or `bff`) | Created app in state `pending_contact`. |
| `PUT /v1/developers/apps/{clientId}` | Full `AppDetails` | Updated app (changing `contactEmail` resets state to `pending_contact`). |
| `DELETE /v1/developers/apps/{clientId}` | — | `{ deleted: true }`; wipes keys/origins/contact and permanently retires `clientId`. |
| `POST /v1/developers/apps/{clientId}/contact/start` | — | `{ sent: true }` after sending 6-digit verification code. |
| `POST /v1/developers/apps/{clientId}/contact/verify` | `{ code }` | App transitioned to `active`. |
| `POST /v1/developers/github/start` | — | `{ authorizeUrl }` for optional GitHub builder linking. |
| `POST /v1/developers/github/finish` | `{ code, state }` | `{ login, createdAt }`. |
| `DELETE /v1/developers/github` | — | `{ unlinked: true }`. |

Every `POST`, `PUT` and `DELETE` under `/api/developers` names its passenger in `x-open-gbr-passenger` too, and is refused in the same way. So are the answer to an app that asks for access (`POST /api/oauth/decision`) and the approval of a purchase (`POST /api/checkout/intents/{id}/ceremony`).

## Refusal Codes (RFC 7807 `problem+json`)

- **Accounts:** `passenger_required` (`400`), `unauthenticated` (`401`), `sign_in_refused` (`401`), `reauth_required` (`403`), `cross_site_request` (`403`), `passkey_not_found` (`404`), `passenger_changed` (`409`), `already_linked` (`409`), `last_way_in` (`409`), `consent_required` (`409`), `too_many_commutes` (`409`), `too_many_tickets` (`409`), `commute_refused` (`422`), `ticket_refused` (`422`), `rate_limited` (`429`, `Retry-After`), `unavailable` (`503`).
- **Developers:** `github_required` (`403`), `builder_closed` (`403`), `app_not_found` (`404`), `github_off` (`404`), `too_many_apps` (`409`), `mode_fixed` (`409`), `app_not_active` (`409`), `contact_confirmed` (`409`), `github_in_use` (`409`), `key_refused` (`422`), `loopback_refused` (`422`), `contact_refused` (`422`), `github_refused` (`422`).
