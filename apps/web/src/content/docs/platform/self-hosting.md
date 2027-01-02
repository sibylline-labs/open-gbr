---
title: Self-Hosting & Operations
description: Deploy all ten Open GBR Workers to your own Cloudflare account with the GA cf CLI, align custom domains for passkeys and OAuth, manage secrets, and rotate keys with zero downtime.
pillar: Platform & Evaluation
tier: security-platform
---

Open GBR deploys strictly with the official GA **`cf` CLI** and typed `cloudflare.config.ts` manifests — zero `wrangler` configuration or state is allowed anywhere in the repository.

## Topological Deploy Order

`scripts/deploy.ts` builds all 10 Workers, runs preflight domain and secret checks, ensures US-jurisdiction queues (`rail-events-dlq`, `rail-events`, `tis-events-dlq`, `tis-events`), deploys in dependency order, uploads missing required secrets via stdin, and runs live HTTPS smoke verification:

1. `open-gbr-tis` (`TIS_ATTESTATION_KEY`, optional `OPERATOR_ALERT_EMAIL`)
2. `open-gbr-journey` (no secrets)
3. `open-gbr-live-ingest` (container image + optional `RDM_KAFKA_DARWIN`, `RDM_KAFKA_TD`, `RDM_KAFKA_TRUST`, `NROD_STOMP`)
4. `open-gbr-darwin-ingest` (the same `TIS_ATTESTATION_KEY` as `tis`, optional `RDM_DARWIN_API_KEY`)
5. `open-gbr-accounts` (`OTP_PEPPER`, min 32 chars)
6. `open-gbr-clients` (`OTP_PEPPER` min 32 chars, `OAUTH_JWT_SIGNING_KEY`, optional `GITHUB_OAUTH_CLIENT_ID` & `GITHUB_OAUTH_CLIENT_SECRET`)
7. `open-gbr-campaign` (`OTP_PEPPER`, min 32 chars)
8. `open-gbr-chat` (optional `CHAT_LLM_API_KEY` & `CHAT_LLM_BASE_URL`)
9. `open-gbr-gateway` (`SESSION_SIGNING_KEY`, the same `TIS_ATTESTATION_KEY` as `tis`, optional `OPERATOR_ADMIN_TOKEN`, and optional `GOOGLE_WALLET_ISSUER_ID` & `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY`)
10. `open-gbr-web` (binds `InternalGatewayEntrypoint`, owns the public site domain)

## Required & Optional Worker Secrets

| Worker | Secret | Required | Format / Behaviour When Unset |
|---|---|---|---|
| `open-gbr-tis`, `open-gbr-darwin-ingest` and `open-gbr-gateway` | `TIS_ATTESTATION_KEY` | Yes | One value on all three, 16 characters or more. `scripts/deploy.ts` gives all three a new random one when any lacks it. It takes the old one off the gateway before it changes any, so if a deploy stops half way, the next one repairs it. If they differ, `tis` refuses ticket issuance, Delay Repay, nightly LENNON export, refunds, changes and what an operator decides about an order. |
| `open-gbr-tis` | `OPERATOR_ALERT_EMAIL` | Optional | Recipient for `tis.order.needs_review@1` operator alerts sent by the `tis-events` queue consumer (without `reconcileKey`). Unset logs `tis.order_needs_review` without emailing. |
| `open-gbr-gateway` | `SESSION_SIGNING_KEY` | Yes | Random key auto-generated on first deploy (16 characters or more); signs gateway response attestations on verified Mandate bookings (`TIS_ATTESTATION_KEY` attests RPC calls to `tis`). |
| `open-gbr-gateway` | `OPERATOR_ADMIN_TOKEN` | Optional | Minimum 32 characters. Opens `/v1/operator/*`: app suspension, and the queue of orders the railway never confirmed. Unset refuses everyone (`403`); `scripts/deploy.ts` warns that orders in review cannot be settled. |
| `open-gbr-gateway` | `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY` | Optional | Without both, `POST /v1/tickets/google-wallet` returns `configured: false` and `saveUrl: null` with full unsigned pass JSON. |
| `open-gbr-accounts` | `OTP_PEPPER` | Yes | Minimum 32 characters; hashes email sign-in codes. Blank disables email OTP (`503`) while passkeys continue working. |
| `open-gbr-clients` | `OTP_PEPPER` | Yes | Minimum 32 characters; hashes 6-digit developer app contact verification codes. |
| `open-gbr-clients` | `OAUTH_JWT_SIGNING_KEY` | Yes | Versioned ES256 PKCS#8 hex keyring: `v1:<hex>` (or `v1:<old>,v2:<new>` during rotation). Blank makes `/oauth/token` return `503`. |
| `open-gbr-clients` | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | Optional | When both are set, builders must link a GitHub account before registering an app (`https://<domain>/api/developers/github/callback`). |
| `open-gbr-campaign` | `OTP_PEPPER` | Yes | Minimum 32 characters; hashes open-letter email codes. |
| `open-gbr-chat` | `CHAT_LLM_API_KEY`, `CHAT_LLM_BASE_URL` | Optional | Any OpenAI-compatible service, such as Cloudflare AI Gateway. Without both, `POST /v1/chat/stream` returns `503 chat_model_unconfigured`; `CHAT_MODE=deterministic` answers from the rail tools with no model. |
| `open-gbr-darwin-ingest` | `RDM_DARWIN_API_KEY` | Optional | Free Rail Data Marketplace LDBWS key. Unset falls back to R2 published timetable + live overlay (or labelled fixture). |
| `open-gbr-live-ingest` | `RDM_KAFKA_DARWIN`, `RDM_KAFKA_TD`, `RDM_KAFKA_TRUST`, `NROD_STOMP` | Optional | JSON feed credentials. With none set, the engine runs the labelled 80-train replay. |

## What the Concierge May Spend

`apps/chat/cloudflare.config.ts` sets the limits on a language model's bill. All are whole pence:

- `CHAT_DAILY_BUDGET_PENCE` (default `500`) — the most the concierge spends in a UTC day. `0` turns it off.
- `CHAT_LLM_INPUT_PENCE_PER_MILLION` and `CHAT_LLM_OUTPUT_PENCE_PER_MILLION` — what your model costs for a million tokens. The daily limit is only as true as these, so change them whenever you change `CHAT_LLM_MODEL`.

## Custom Domain Alignment

Passkeys and OAuth 2.1 tokens are cryptographically bound to your hostnames. Update all three files together before deploying to your own domain:

- `apps/web/cloudflare.config.ts` — `domains: ["rail.your-domain.example"]`
- `apps/gateway/cloudflare.config.ts` — `domains: ["api.rail.your-domain.example"]`
- `apps/accounts/passkey-site.ts` — `hostedSite` (`PASSKEY_RP_ID`, `PASSKEY_ORIGIN`) and `hostedOAuth` (`OAUTH_ISSUER`, `API_ORIGIN`)

`scripts/deploy.ts` refuses to deploy if `PASSKEY_ORIGIN` disagrees with `open-gbr-web`, if `API_ORIGIN` disagrees with `open-gbr-gateway`, or if `ACCOUNTS_ALLOW_DEV_OTP` is non-blank in a production build.

## Zero-Downtime OAuth Key Rotation

Access tokens expire in 5 minutes. To rotate `OAUTH_JWT_SIGNING_KEY` without rejecting any live token:

1. Generate a new P-256 PKCS#8 DER key in hex and prepend or append it as `v2:<new-hex>` alongside `v1:<old-hex>`.
2. Store `v1:<old-hex>,v2:<new-hex>` on `open-gbr-clients` (`cf workers secrets update OAUTH_JWT_SIGNING_KEY --worker open-gbr-clients --text:file ./signing-keys.txt`). The highest version signs new tokens while all versions remain published at `/.well-known/jwks.json`.
3. Wait at least 5 minutes, then update the secret to `v2:<new-hex>` alone.

## Emergency Live-Engine Kill Switch

Set `LIVE_INGEST_ENABLED` to anything other than `"true"` (for example `"false"`) in `apps/live-ingest/cloudflare.config.ts` and redeploy (or update via the Cloudflare dashboard). The 1-minute cron stops the container, closes all upstream feeds, and answers `/v1/live/*` reads with `503 live_ingest_disabled`.

For a full walkthrough, see [Self-Host with cf CLI](/docs/guides/self-host-cf-deploy).
