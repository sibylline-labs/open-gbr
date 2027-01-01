---
title: Developers Quickstart
description: Discover Open GBR's OAuth 2.1 metadata, register your first browser or server app at /developers, verify its 6-digit contact code, and confirm it is active.
pillar: Build & OAuth Apps
tier: quickstart
---

Requires a passenger account at [`/account`](/account) (created in seconds with a passkey or 6-digit email code) and an email address you can reach for the app's contact verification.

**End state:** You have inspected Open GBR's RFC 8414 / RFC 9728 discovery metadata and registered an `active` `spa` or `bff` app ready to mint 5-minute ES256 access tokens at `https://api.opengbr.sibylline.group/oauth/token`.

:::steps
#### Step 1: Read the OAuth 2.1 discovery document

Any standard OAuth 2.1 library can configure itself from `/.well-known/oauth-authorization-server` (served on both `opengbr.sibylline.group` and `api.opengbr.sibylline.group`):

```bash
curl -s "https://api.opengbr.sibylline.group/.well-known/oauth-authorization-server"
```

```json title="Example output"
{
  "issuer": "https://opengbr.sibylline.group",
  "authorization_endpoint": "https://opengbr.sibylline.group/oauth/authorize",
  "token_endpoint": "https://api.opengbr.sibylline.group/oauth/token",
  "jwks_uri": "https://api.opengbr.sibylline.group/.well-known/jwks.json",
  "scopes_supported": ["rail:read", "live:read", "account:read", "tickets:read", "checkout:intent"],
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token", "client_credentials"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": ["none", "private_key_jwt"],
  "token_endpoint_auth_signing_alg_values_supported": ["ES256", "RS256"]
}
```

#### Step 2: Sign in and open `/developers`

1. Visit [`/account`](/account) and sign in with a passkey (no password or email required) or a 6-digit emailed code.
2. Open [`/developers`](/developers). If the deployment enforces GitHub builder linking (`GITHUB_OAUTH_CLIENT_ID` configured), link your GitHub account once (asks for zero scopes; records login and account creation date only).

#### Step 3: Register your app (`spa` or `bff`)

Choose your app mode (immutable after creation) and fill in its exact configuration:
- **Browser app (`spa`):** App name, contact email, up to 5 exact `https://` origins (no wildcards, no paths), and up to 5 exact redirect URIs.
- **Server app (`bff`):** App name, contact email, and either 1–2 ES256 public JWKs (`kty: "EC"`, `crv: "P-256"`, `x`, `y`, optional `kid`) or workload OIDC (`jwksUri`, `issuer`, `subject`, optional `audience`).

Your app is created in state `pending_contact` with a ULID `clientId`.

#### Step 4: Confirm the 6-digit contact code

Trigger contact verification from `/developers` (or `POST /api/developers/apps/{clientId}/contact/start`) and enter the 6-digit code sent to `contactEmail` within 5 minutes (5 guesses max, single-use). The app transitions immediately to `active`.

#### Step 5: Verify the public API door requires a Bearer token [agent]

```bash
curl -sI "https://api.opengbr.sibylline.group/v1/stations?q=Cardiff"
```

```text title="Example output"
HTTP/2 401
www-authenticate: Bearer resource_metadata="https://api.opengbr.sibylline.group/.well-known/oauth-protected-resource"
content-type: application/problem+json
```
:::

## Next Steps

- Complete a browser PKCE sign-in flow in [Build a Browser App](/docs/guides/build-browser-app).
- Mint a backend `client_credentials` token in [Build a Server App](/docs/guides/build-server-app).
- Review every scope and token rule in [OAuth 2.1 & Scopes](/docs/developers/reference/oauth-scopes).
