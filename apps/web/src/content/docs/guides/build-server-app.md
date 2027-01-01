---
title: Build a Server App
description: Authenticate a backend service to https://api.opengbr.sibylline.group using ES256 private_key_jwt assertions or cloud workload OIDC tokens with zero shared client secrets.
pillar: Build & OAuth Apps
tier: guide
---

Server apps (`mode: "bff"`) call `https://api.opengbr.sibylline.group` from backend infrastructure without browser redirects or passenger login. Open GBR issues **zero shared client secrets**; instead, a server app proves its identity with either its own ES256 key pair (`private_key_jwt`) or its cloud platform's OIDC workload token.

Server tokens carry **no passenger `sub`** and are limited strictly to `rail:read` and `live:read`.

:::steps
#### Step 1: Register a `bff` app with ES256 public JWKs or workload OIDC

Choose one `auth` method when registering at [`/developers`](/developers):

**Option A — ES256 public JWK (`private_key_jwt`, 1 or 2 keys for rotation):**

```json
{
  "mode": "bff",
  "name": "Commuter Notifier",
  "contactEmail": "ops@commuternotifier.example",
  "auth": {
    "kind": "jwk",
    "keys": [
      {
        "kty": "EC",
        "crv": "P-256",
        "x": "<43-char-base64url-x>",
        "y": "<43-char-base64url-y>",
        "kid": "key-2026-12"
      }
    ]
  }
}
```

Sending a JWK containing a private `d` member is rejected immediately (`422 key_refused`) and never echoed back.

**Option B — Platform workload OIDC (GitHub Actions, GCP, AWS, Cloudflare, Kubernetes):**

```json
{
  "mode": "bff",
  "name": "Commuter Notifier",
  "contactEmail": "ops@commuternotifier.example",
  "auth": {
    "kind": "oidc",
    "jwksUri": "https://token.actions.githubusercontent.com/.well-known/jwks",
    "issuer": "https://token.actions.githubusercontent.com",
    "subject": "repo:acme/rail-notifier:ref:refs/heads/main",
    "audience": "https://opengbr.sibylline.group"
  }
}
```

`audience` is optional; if omitted, your platform tokens must carry `aud: "https://opengbr.sibylline.group"`. Complete the 6-digit email verification code so your app transitions from `pending_contact` to `active`.

#### Step 2: Sign a single-use ES256 `client_assertion` (Option A)

Build a compact JWS signed with your P-256 private key (`alg: "ES256"`, matching `kid` or RFC 7638 thumbprint):

| Claim | Required Value |
|---|---|
| `iss` | Your ULID `client_id` |
| `sub` | Your ULID `client_id` |
| `aud` | `https://opengbr.sibylline.group` |
| `iat` | Current Unix timestamp (seconds) |
| `exp` | At most **5 minutes** (`300s`) in the future |
| `jti` | Fresh unique ID per request — each `jti` works **strictly once** |

#### Step 3: Request an access token (`POST /oauth/token`)

Post form-encoded `client_credentials` to `https://api.opengbr.sibylline.group/oauth/token` (for Option B workload OIDC, also pass `-d client_id=$CLIENT_ID` alongside your platform's RS256/ES256 JWT):

```bash
curl -s -X POST https://api.opengbr.sibylline.group/oauth/token \
  -H "content-type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials" \
  -d "scope=rail:read live:read" \
  -d "client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer" \
  -d "client_assertion=$ASSERTION"
```

```json title="Example output"
{
  "access_token": "eyJhbGciOiJFUzI1NiIsInR5cCI6ImF0K2p3dCJ9...",
  "token_type": "Bearer",
  "expires_in": 300,
  "scope": "rail:read live:read"
}
```

#### Step 4: Call `rail:read` and `live:read` endpoints [agent]

```bash
curl -s \
  "https://api.opengbr.sibylline.group/v1/stations/PAD/departures?to=CDF&rows=3" \
  -H "authorization: Bearer $ACCESS_TOKEN"
```

```json title="Example output"
{
  "data": {
    "source": "live",
    "crs": "PAD",
    "stationName": "London Paddington",
    "services": [
      { "serviceId": "srv_0818", "scheduledDeparture": "08:18", "expectedDeparture": "On time" }
    ]
  }
}
```
:::

:::tip[Rotating server keys with zero downtime]
Because `auth.keys` accepts up to **2 public ES256 keys**, add your new public key via `PUT /api/developers/apps/{clientId}` (or `/developers`), switch your backend signer to the new `kid`, and remove the old key once every 5-minute assertion window has passed.
:::

## Next Steps

- See every OAuth scope and rate limit in [OAuth 2.1 & Scopes](/docs/developers/reference/oauth-scopes).
- Inspect the developer portal endpoints in [Accounts & Apps API](/docs/developers/reference/accounts-apps-api).
