---
title: Build a Browser App
description: Integrate a third-party SPA frontend with Open GBR using OAuth 2.1 Authorization Code + PKCE (S256), single-use refresh tokens, and exact-origin CORS.
pillar: Build & OAuth Apps
tier: guide
---

Browser apps (`mode: "spa"`) never hold a client secret. Instead, Open GBR binds every browser app to exact `https://` origins and redirect URIs, requires **PKCE (`S256` only)**, and lets the passenger review and approve requested scopes on `https://opengbr.sibylline.group/oauth/consent`.

```mermaid
sequenceDiagram
  participant SPA as Browser App (spa)
  participant Web as opengbr.sibylline.group
  participant API as api.opengbr.sibylline.group
  SPA->>Web: GET /oauth/authorize (PKCE S256 + state + scope)
  Web->>Web: Passenger signs in & approves on /oauth/consent
  Web-->>SPA: Redirect to redirect_uri?code=...&state=...&iss=...
  SPA->>API: POST /oauth/token (code + code_verifier + Origin)
  API-->>SPA: access_token (5 min) + refresh_token (30 days)
  SPA->>API: GET /v1/journeys/search (Bearer + exact Origin)
```

:::steps
#### Step 1: Register an `spa` app and confirm its contact email

Register at [`/developers`](/developers) (or via `POST /api/developers/apps` while signed in). Up to **5 exact origins** and **5 exact redirect URIs** are permitted:

```json
{
  "mode": "spa",
  "name": "Rail Scout",
  "contactEmail": "team@railscout.example",
  "origins": ["https://railscout.example"],
  "redirectUris": ["https://railscout.example/auth/callback"]
}
```

Wildcards (`*.example`), paths inside `origins`, and plain `http://` are rejected (`422 loopback_refused` on hosted deployments; local dev Workers allow `http://localhost` and `http://127.0.0.1` when `CLIENTS_ALLOW_LOOPBACK=true`). Complete the 6-digit email verification code so the app reaches `active`.

#### Step 2: Generate a PKCE verifier and redirect to `/oauth/authorize`

Create a high-entropy `code_verifier`, compute its base64url SHA-256 `code_challenge`, and send the visitor to `https://opengbr.sibylline.group/oauth/authorize`:

```ts
const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
const codeVerifier = btoa(String.fromCharCode(...verifierBytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const params = new URLSearchParams({
  response_type: "code",
  client_id: CLIENT_ID,
  redirect_uri: "https://railscout.example/auth/callback",
  code_challenge: codeChallenge,
  code_challenge_method: "S256",
  scope: "rail:read live:read account:read",
  state: crypto.randomUUID(),
});

window.location.assign(`https://opengbr.sibylline.group/oauth/authorize?${params}`);
```

If you omit `scope`, the grant defaults to `rail:read live:read`. Available browser scopes:
- `rail:read` — `/v1/stations`, `/v1/fares`, `/v1/journeys/search`, `/v1/stations/:crs/departures`
- `live:read` — `/v1/live/snapshot`, `/v1/live/areas/:areaId`, `/v1/live/trains/:id`
- `account:read` — `GET /v1/account` (`{ userId, email }` only)
- `tickets:read` — `GET /v1/account/tickets` (passenger's saved eTickets)
- `checkout:intent` — `POST /v1/checkout/intents` (opens a passkey purchase ceremony on `/ceremony` priced by the gateway)

#### Step 3: Exchange the 60-second code at `POST /oauth/token`

On your callback route, verify `state` and `iss === "https://opengbr.sibylline.group"`, then exchange `code` from a registered browser origin within **60 seconds**:

```bash
curl -s -X POST https://api.opengbr.sibylline.group/oauth/token \
  -H "origin: https://railscout.example" \
  -H "content-type: application/x-www-form-urlencoded" \
  -d "grant_type=authorization_code" \
  -d "code=$AUTH_CODE" \
  -d "code_verifier=$CODE_VERIFIER" \
  -d "client_id=$CLIENT_ID" \
  -d "redirect_uri=https://railscout.example/auth/callback"
```

```json title="Example output"
{
  "access_token": "eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9...",
  "token_type": "Bearer",
  "expires_in": 300,
  "scope": "rail:read live:read account:read",
  "refresh_token": "gbr_rt_..."
}
```

#### Step 4: Call scoped routes and handle single-use refresh tokens carefully

Send the access token as `Authorization: Bearer <access_token>`. The gateway checks the ES256 signature, issuer, audience, active app standing, and exact `Origin` match before answering:

```bash
curl -s \
  "https://api.opengbr.sibylline.group/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&limit=1" \
  -H "origin: https://railscout.example" \
  -H "authorization: Bearer $ACCESS_TOKEN"
```

```json title="Example output"
{
  "from": { "crs": "PAD", "name": "London Paddington" },
  "to": { "crs": "CDF", "name": "Cardiff Central" },
  "journeys": [{ "splitTicket": { "splitPence": 12910, "savingsPence": 2040, "bookingFeePence": 0 } }]
}
```
:::

:::caution[Single-use refresh tokens — coordinate across browser tabs]
Access tokens last **5 minutes** (`300s`); refresh tokens last **30 days** and rotate on every `grant_type=refresh_token` call. **Both authorization codes and refresh tokens work strictly once.** Replaying a used code or refresh token revokes the entire grant and every token under it. A passenger can also revoke your app from `/account`, after which a refresh answers `invalid_grant`: send them through sign-in again. Use a BroadcastChannel or Web Locks lock (`navigator.locks`) so two open tabs never refresh with the same token simultaneously.
:::

## Next Steps

- Review every scope and refusal code in [OAuth 2.1 & Scopes](/docs/developers/reference/oauth-scopes).
- Understand how CORS and shared edge caching stay isolated in [Public Door & CORS](/docs/developers/concepts/public-door-cors).
