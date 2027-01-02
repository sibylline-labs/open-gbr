---
title: Passenger Accounts
description: Understand passwordless WebAuthn passkeys, EU-resident per-passenger vaults, saved Railcards and commutes, explicit Passenger Assist health-data consent, and UK GDPR export and deletion.
pillar: Build & OAuth Apps
tier: guide
---

Nobody needs an account to search trains or buy a test ticket on Open GBR. Passengers who want cross-device ticket sync, saved Railcards, one-tap commutes, or a Passenger Assist profile create an account at [`/account`](/account) with **no password and no third-party identity vendor**.

Every passenger owns one isolated EU-jurisdiction Durable Object (`PassengerVaultDO` in `open-gbr-accounts`) that stores only SHA-256 session hashes and deletes cleanly on request.

```mermaid
flowchart LR
  Browser["Browser (__Host-open-gbr-session cookie)"] -->|"Same-origin check"| Web["open-gbr-web (/api/*)"]
  Web -->|"Authorization: Bearer (account routes only)"| Gw["open-gbr-gateway"]
  Gw -->|"userId + SHA-256(bearer)"| Vault["open-gbr-accounts (PassengerVaultDO · EU)"]
```

:::steps
#### Step 1: Discover available sign-in methods (`GET /api/auth/methods`)

The web app asks `GET /api/auth/methods` (backed by `GET /v1/auth/methods`) before rendering sign-in options, so email OTP only appears when `EMAIL_FROM` and `OTP_PEPPER` (`>= 32` chars) are configured:

```bash
curl -s "https://opengbr.sibylline.group/api/auth/methods"
```

```json title="Example output"
{
  "passkey": true,
  "email": true
}
```

#### Step 2: Sign in with a WebAuthn passkey or 6-digit email code

- **Passkey registration & sign-in:** `POST /v1/auth/passkey/register/start` → `/finish` (creates an account with zero email address) or `POST /v1/auth/passkey/start` → `/verify` (discoverable credential).
- **Email OTP:** `POST /v1/auth/email/start` always returns `{ "sent": true, "attempt": "…" }` whether or not an account exists (capped at 5 codes/hour for an address from one network, 20/hour for the address in all, 10/minute per network; browsers whose last sign-in by email was to the address, within 90 days, share 5 more); `POST /v1/auth/email/verify` takes the code and its `attempt`, and opens a session or creates a new account. Requests and wrong guesses from another network never replace or lock a passenger's code, and one network alone cannot use up the address's 20. When several do, a browser whose last sign-in by email was to the address still gets a code.
- **Spent before opened:** Every WebAuthn challenge (5-minute TTL) and email code is marked used before writing a session, so a replayed proof opens at most one session.
- **Browser cookie isolation:** On `opengbr.sibylline.group`, `open-gbr-web` stores the bearer in an `HttpOnly` `__Host-open-gbr-session` cookie and returns `{ "signedIn": true }` — browser scripts never see the raw bearer token. What makes the browser known is kept the same way, in `__Host-open-gbr-known`, until 90 days after the last sign-in by email or the account is deleted. State-changing requests (`POST`/`PUT`/`PATCH`/`DELETE`) fail closed with `403 cross_site_request` if `Origin` does not match the site.
- **Writes for the passenger on the page:** Each account write also says which passenger the page was showing, and so does every change to a builder's apps, answer to an app that asks for access, and approval of a purchase. If another tab has signed somebody else in since, it is refused with `409 passenger_changed`, nothing changes for either passenger, and the page shows who is signed in now.

#### Step 3: Store travel preferences and Passenger Assist (health data)

Inside their vault, a signed-in passenger can save:
- **Tickets:** Synced from the offline PWA wallet once (keyed by 11-char UTN via `INSERT OR IGNORE`, up to 12 per batch and 200 per vault).
- **Railcards (`PUT /v1/account/railcards`):** One per code (`YNG`, `TSU`, `2TR`, `NEW`, `SRN`, `FAM`, `DIS`), with one default filling search automatically.
- **Commutes (`PUT /v1/account/commutes`):** Up to 10 saved origin–destination presets (`409 too_many_commutes` beyond 10).
- **Delay Repay preference (`PUT /v1/account/delay-repay`):** Scheme (`dr15`/`dr30`), `autoClaim`, and payout (`original_method`, `bank_transfer`, or `rail_voucher`).
- **Passenger Assist (`PUT /v1/account/assist-profile`):** Wheelchair, ramp, visual/hearing aid, and notes (up to 500 chars). Because accessibility needs are UK GDPR special-category health data, saving fails with **`409 consent_required`** unless the latest append-only event in `POST /v1/account/consents` granted `assist_profile`. Withdrawing `assist_profile` consent deletes the profile in the same SQLite transaction.

On [`/tickets`](/tickets), each ticket has a **Passenger Assist** form that this profile fills in. Sending it asks the train companies on that journey for help (`POST /v1/assist`) and shows whether they have answered. Nobody needs an account for that: the ticket's own barcode is enough. If no company answers in time, the page says so and explains how to turn up and go. Cancelling a request deletes what it said.

#### Step 4: See and revoke connected apps

**Connected apps** on [`/account`](/account) lists every app you let act for you: its name, origins, scopes and the date you agreed. **Revoke** (`DELETE /v1/account/apps/{clientId}`) ends its grant at once, so its next refresh answers `invalid_grant`. An access token it already holds still works until it expires, at most 5 minutes later.

#### Step 5: Rename a passkey, or remove one from a lost device

**Your passkeys** on [`/account`](/account) lists each passkey with **Rename** and **Remove**.

- **Remove (`DELETE /v1/account/passkeys/{id}`):** Needs a sign-in within the last **15 minutes** (`403 reauth_required` otherwise). The passkey stops signing in at once, and every session except the one you are using ends, so a lost phone is signed out however it signed in.
- **The last way in stays:** An account must keep an email address or one passkey, so removing the only one fails with **`409 last_way_in`**. Add another passkey first.
- **Rename (`PATCH /v1/account/passkeys/{id}`):** Changes the label and nothing else.

#### Step 6: Export all personal data or erase the account (UK GDPR) [agent]

- **Full portability export (`GET /v1/account/export`):** Reads `account`, `consents`, `railcards`, `commutes`, `assistProfile`, `delayRepay`, and `tickets` in one consistent transaction — containing zero passkey private material and zero session hashes. Served as `open-gbr-account-export.json` at `/api/account/export`.
- **Right to erasure (`DELETE /v1/account`):** Requires a sign-in within the last **15 minutes** (`403 reauth_required` otherwise). Revokes every session, frees the email and passkeys, deletes any developer apps owned by the user, and schedules a repeating alarm that destroys `PassengerVaultDO` (including the append-only consent ledger). Anonymised `LENNON` clearing rows in `open-gbr-tis` remain untouched.
:::

## Next Steps

- See every route, payload, and RFC 7807 refusal code in [Accounts & Apps API](/docs/developers/reference/accounts-apps-api).
- Inspect the consent-scoped `account:read` and `tickets:read` OAuth endpoints in [OAuth 2.1 & Scopes](/docs/developers/reference/oauth-scopes).
