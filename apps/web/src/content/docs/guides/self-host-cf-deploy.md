---
title: Self-Host with cf CLI
description: Deploy all ten Open GBR Cloudflare Workers to your own Cloudflare account in topological order using the GA cf CLI, custom domains, and live HTTPS smoke checks.
pillar: Agents & Verification
tier: guide
---

Open GBR deploys strictly with the official GA **`cf` CLI** and typed `cloudflare.config.ts` files — zero `wrangler` binaries or config files exist in this repository. `scripts/deploy.ts` builds all 10 Workers, validates passkey and OAuth domain alignment before touching Cloudflare, creates US-jurisdiction queues, deploys in topological dependency order (`1. open-gbr-tis` → `2. open-gbr-journey` → `3. open-gbr-live-ingest` → `4. open-gbr-darwin-ingest` → `5. open-gbr-accounts` → `6. open-gbr-clients` → `7. open-gbr-campaign` → `8. open-gbr-chat` → `9. open-gbr-gateway` → `10. open-gbr-web`), binds secrets via stdin, and runs live HTTPS smoke tests.

Requires Bun `>= 1.4`, Node.js `>= 22.19`, a running Docker daemon (for `open-gbr-live-ingest`'s container image), and a Cloudflare account authenticated via `bunx cf auth login`.

:::steps
#### Step 1: Authenticate with Cloudflare and configure your custom domains

Sign in with the GA `cf` CLI:

```bash
bunx cf auth login
```

To deploy under your own domain instead of `opengbr.sibylline.group`, update these three files together (never commit account IDs or secrets):
1. `apps/web/cloudflare.config.ts` — set `domains: ["rail.yourdomain.example"]`
2. `apps/gateway/cloudflare.config.ts` — set `domains: ["api.rail.yourdomain.example"]`
3. `apps/accounts/passkey-site.ts` — align `hostedSite` (`PASSKEY_RP_ID`, `PASSKEY_ORIGIN`) and `hostedOAuth` (`OAUTH_ISSUER`, `API_ORIGIN`) to those exact origins

`scripts/deploy.ts` fails closed during preflight if `PASSKEY_ORIGIN`, `API_ORIGIN`, and the Worker `domains` disagree, or if `ACCOUNTS_ALLOW_DEV_OTP` is non-blank.

#### Step 2: Run a dry-run preflight across all 10 Workers

Pass your 32-hex Cloudflare account ID at runtime via `CLOUDFLARE_ACCOUNT_ID`:

```bash
CLOUDFLARE_ACCOUNT_ID=<your-32-hex-account-id> bun run deploy -- --dry-run
```

```text title="Example output"
==> Building all 10 Workers via cf build (preflight)
  OK: built 10/10 Workers (zero wrangler)
  OK: passkeys are for https://rail.yourdomain.example
==> Ensuring Cloudflare Queues (US jurisdiction)
  [dry-run] would create queue rail-events-dlq (jurisdiction: us)
  [dry-run] would create queue rail-events (jurisdiction: us)
  [dry-run] would create queue tis-events-dlq (jurisdiction: us)
  [dry-run] would create queue tis-events (jurisdiction: us)
==> Deploying 10 Workers in topological order via GA cf deploy
DRY RUN COMPLETE
```

#### Step 3: Deploy all 10 Workers and verify live HTTPS smoke checks

Optionally export any live rail credentials (`RDM_DARWIN_API_KEY`, `RDM_KAFKA_*`, `NROD_STOMP`, `GITHUB_OAUTH_CLIENT_ID`/`SECRET`, `GOOGLE_WALLET_*`, `CHAT_LLM_API_KEY` with `CHAT_LLM_BASE_URL`) in your shell environment — `scripts/deploy.ts` uploads them via stdin and auto-generates required test-only signing secrets (`TIS_ATTESTATION_KEY`, `SESSION_SIGNING_KEY`, `OTP_PEPPER`, `OAUTH_JWT_SIGNING_KEY`) if not already bound:

```bash
CLOUDFLARE_ACCOUNT_ID=<your-32-hex-account-id> bun run deploy
```

The deploy finishes with 8 live HTTPS smoke checks against your domain: `/healthz`, SSR `/`, the static files `/og-image.png` and one `/assets/*` file the page names (retried for a few minutes while a new deploy's files appear), `WEB -> GATEWAY -> JOURNEY` Paddington–Cardiff split (`£149.50 -> £129.10`, £0 fee), `WEB -> GATEWAY -> DARWIN` Delay Repay board, `403` fail-closed Mandate refusal on `POST /api/tickets/issue`, live `ACCOUNTS` passkey challenge, and `POST/DELETE /mcp` Streamable HTTP.

#### Step 4: Run smoke verification or rotate OAuth signing keys later [agent]

Re-run live smoke checks against any deployed host without redeploying:

```bash
bun scripts/deploy.ts --smoke-only --domain rail.yourdomain.example
```

To rotate `OAUTH_JWT_SIGNING_KEY` with zero rejected tokens (5-minute access token TTL):
1. Upload `v1:<old-hex>,v2:<new-hex>` to `open-gbr-clients` (`bunx cf workers secrets update OAUTH_JWT_SIGNING_KEY --worker open-gbr-clients --text:file ./signing-keys.txt`). The highest version signs new tokens while both stay in `/.well-known/jwks.json`.
2. Wait 5 minutes, then upload `v2:<new-hex>` alone and remove `./signing-keys.txt`.
:::

## Next Steps

- Review every secret and kill switch in [Self-Hosting & Operations](/docs/platform/self-hosting).
- Connect live UK rail data in [Connect National Rail](/docs/guides/connect-national-rail).
