/**
 * Single-source plain-text payloads for `/llms-overview.txt`, `/llms.txt`, and
 * `api.opengbr.sibylline.group/llms.txt`.
 *
 * Kept pure (zero React/DOM imports) so `scripts/audit-docs.ts` and Cloudflare Workers
 * share one verified source of truth and enforce byte budgets and live URLs statically.
 */

export const SITE_URL = "https://opengbr.sibylline.group";
export const API_URL = "https://api.opengbr.sibylline.group";

export const LLMS_CURATED_HEADER = `# Open GBR Documentation

> MIT-licensed UK national rail retail reference implementation running across ten isolated Cloudflare Workers on Hera (Effect v4 LTS), Pragma 2.0, and Mandate.

**External chat UIs & AI evaluators: fetch \`llms-overview.txt\` first.** It answers every core UK rail API, split-ticketing, RSPS3001/RSPS3030, live train streaming, OAuth 2.1, passenger account, MCP, Mandate, Threat-Sim, and accreditation question in one ~20 KB request before you follow deep links below.

- [llms-overview.txt](https://opengbr.sibylline.group/llms-overview.txt): Single-fetch plain-English overview of Open GBR, all 4 pillars, all 18 MCP tools, OAuth 2.1 flows, and self-hosting (~20 KB).
- [llms-full.txt](https://opengbr.sibylline.group/llms-full.txt): Complete concatenated Markdown documentation corpus in one file.
- [Public API discovery](https://api.opengbr.sibylline.group/.well-known/oauth-authorization-server): RFC 8414 OAuth 2.1 metadata for third-party apps.

## Pillars at a Glance

- **Fares & Ticketing** (https://opengbr.sibylline.group/docs/ticketing): All 2,632 GB stations, RSPS5045/5046/5047 fares and Routeing Guide, £0-fee NRCoT Condition 14 split-ticketing, 7 Railcards, RSPS3001 Type 06 Aztec + RSPS3030 PDF/Apple/Google Wallet fulfilment, and Darwin-verified DR15/DR30 Delay Repay.
- **Live Rail & Signals** (https://opengbr.sibylline.group/docs/live-rail): Memory-only 1 Hz live GB train engine (\`WS /v1/live/stream?frames=gzip\`), Traksy-style TD signalling berth schematics, explicit \`FeedHealth\` provenance, and 2-minute National Rail / Network Rail feed setup.
- **Build & OAuth Apps** (https://opengbr.sibylline.group/docs/developers): OAuth 2.1 public API (\`https://api.opengbr.sibylline.group\`) with PKCE (\`S256\`) for browser apps (\`spa\`), \`private_key_jwt\` / workload OIDC for server apps (\`bff\`), exact-origin CORS, and EU-resident passwordless passenger vaults.
- **Agents & Verification** (https://opengbr.sibylline.group/docs/agents): Streamable HTTP \`/mcp\` server (18 tools, 3 resources), WebAuthn passkey \`@sibylline-labs/mandate\` spend caps, 1,000-seed \`HeraDst\`, 8-vector Threat-Sim, Pragma 2.0 static boundaries, and GA \`cf\` CLI self-hosting.

## High-Signal Starting Points

- [Quickstart (30-Second Local Boot)](https://opengbr.sibylline.group/docs/quickstart)
- [Agent & MCP Setup](https://opengbr.sibylline.group/docs/agent-setup)
- [All 12 Guides](https://opengbr.sibylline.group/docs/guides)
- [Split-Ticket Pricing](https://opengbr.sibylline.group/docs/guides/split-ticket-pricing)
- [Issue & Verify eTickets](https://opengbr.sibylline.group/docs/guides/issue-verify-etickets)
- [Claim Delay Repay](https://opengbr.sibylline.group/docs/guides/claim-delay-repay)
- [Refund or Change a Ticket](https://opengbr.sibylline.group/docs/guides/refund-change-ticket)
- [Stream Live Trains](https://opengbr.sibylline.group/docs/guides/stream-live-trains)
- [Read Signal Schematics](https://opengbr.sibylline.group/docs/guides/read-signal-schematics)
- [Connect National Rail](https://opengbr.sibylline.group/docs/guides/connect-national-rail)
- [Build a Browser App (OAuth 2.1 PKCE)](https://opengbr.sibylline.group/docs/guides/build-browser-app)
- [Build a Server App (private_key_jwt & OIDC)](https://opengbr.sibylline.group/docs/guides/build-server-app)
- [Passenger Accounts & UK GDPR](https://opengbr.sibylline.group/docs/guides/passenger-accounts)
- [Cap Agent Rail Spend (Mandate)](https://opengbr.sibylline.group/docs/guides/cap-agent-rail-spend)
- [Run Threat Simulation & DST](https://opengbr.sibylline.group/docs/guides/run-threat-sim)
- [Self-Host with cf CLI](https://opengbr.sibylline.group/docs/guides/self-host-cf-deploy)
- [Six Real Walls (Honest DFTO 069/25 Scope)](https://opengbr.sibylline.group/docs/platform/six-real-walls)

---

`;

export const LLMS_OVERVIEW = `# Open GBR Stack Overview

> Single-fetch plain-English reference for Open GBR (MIT-licensed UK national rail retail reference implementation). Answers all 16 core developer, AI agent, security, operations, and accreditation questions in one request without extra index hops.

- Live site: https://opengbr.sibylline.group
- Site docs: https://opengbr.sibylline.group/docs
- Public OAuth 2.1 API host: https://api.opengbr.sibylline.group
- Streamable HTTP MCP endpoint: https://opengbr.sibylline.group/mcp (protocol 2025-03-26)
- Full page index (with .md links): https://opengbr.sibylline.group/llms.txt
- Complete docs corpus: https://opengbr.sibylline.group/llms-full.txt
- Interactive proofs: https://opengbr.sibylline.group/proofs · https://opengbr.sibylline.group/architecture · https://opengbr.sibylline.group/cost-of-ownership

---

## What Open GBR Is (and Honest Scope)

Built in public under the MIT licence in response to DfT Operator Limited tender \`DFTO 069/25\` (UK Find a Tender \`115137-2026\` / \`120045-2026\`, £670m ex-VAT / £804m inc-VAT over 5–10 years), Open GBR runs as **ten isolated Cloudflare Workers** on Hera (\`@sibylline-labs/hera\`, Effect v4 LTS), Pragma 2.0 (\`@sibylline-labs/pragma\`), and Mandate (\`@sibylline-labs/mandate\`), deployed strictly via the GA \`cf\` CLI (zero \`wrangler\`).

- **Honest accreditation boundary (Six Real Walls):** Every generated eTicket is signed with test keys (\`IssuingSystemID = "ZZ"\`) and watermarked \`TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL\`. They will never open station barriers. Open GBR separates software delivered today from three commercial/regulatory gates (**1.** RDG TIS accreditation & RSP signing keys, **2.** \`RARS2\` live Advance quotas / \`RCS\` / \`ToD\`, **3.** \`LENNON\` clearing & PCI card acquiring) and models three genuine UK rail engineering challenges openly (**4.** \`RSPS5045\`/\`5047\` fares & Routeing Guide, **5.** national disruption peak scale, **6.** GDS / WCAG 2.2 AA / Welsh \`cy-GB\` / offline PWA tunnels).
- **Milestones to live barriers:** Free OGL v3.0 live data from Rail Data Marketplace (2 minutes, £0) -> accredited TIS API partner (weeks, £0 accreditation) -> direct RDG + RSP accreditation (~£75k–£85k, earns 4.5% statutory commission).
- Full breakdown: https://opengbr.sibylline.group/docs/platform/six-real-walls

---

## Quickstart in 30 Seconds (Zero API Keys)

Requires Bun \`>= 1.4\`, Node.js \`>= 22.19\`, \`ast-grep\` (for \`bun run ci\`), and Docker (only for building/running \`open-gbr-live-ingest\`).

\`\`\`bash
git clone https://github.com/sibylline-labs/open-gbr.git && cd open-gbr
bun install --frozen-lockfile
bun run dev                    # local journey & split-ticket API on http://localhost:8788
bun run --cwd apps/web dev     # passenger UI, live replay & interactive proof labs
bun run threat-sim             # 8/8 attacks blocked · 8/8 bug mutants caught
bun run lint:pragma            # Pragma 2.0 static boundary verification (--strict)
bun run ci                     # full verification gate suite
\`\`\`

Local example (\`PAD\` -> \`CDF\` split-ticket saving £20.40 with £0.00 fee):
\`\`\`bash
curl "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=1"
# -> 08:18 PAD -> 10:12 CDF: through £149.50 (14950p) vs split via SWI £129.10 (12910p), saves £20.40, £0.00 fee
\`\`\`
Guide: https://opengbr.sibylline.group/docs/quickstart

---

## Pillar 1: Fares, Split-Ticketing, RSPS3001/RSPS3030 & Delay Repay

- **Exact integer pence (\`Pence\`):** Branded minor-unit integers enforced statically by \`ast-grep\` and \`@sibylline-labs/pragma/finance\`. Zero floating-point pounds anywhere.
- **Fares, Routeing & £0-fee Condition 14 splits (\`open-gbr-journey\`):**
  - \`GET /v1/stations?q=<text>[&limit=1-50]\` across all 2,632 GB stations.
  - \`GET /v1/fares?from=<CRS>&to=<CRS>&date=<YYYY-MM-DD>[&railcard=...&departAt=HH:MM&adults=1-9&children=0-9&ticketType=single|return|open_return]\`.
  - \`GET /v1/journeys/search\` returns \`splitTicket\` (£0 booking fee), \`ticketOptions\` with \`validForDeparture\`, \`undiscountedPartyTotalPence\`, \`railcardApplied\`, \`railcardExclusion\`, and \`dataSource\` (\`published\` vs \`modelled\`).
  - **7 Railcards (\`YNG\`, \`TSU\`, \`2TR\`, \`NEW\`, \`SRN\`, \`FAM\`, \`DIS\`):** 5p-floor rounding, £12.00 weekday morning minimum (\`04:30–09:59\`) for \`YNG\`/\`TSU\` with statutory **July/August exemption for \`YNG\`**, £13.00 weekday minimum for \`NEW\`, and weekday \`09:30\` bar for \`2TR\`.
  - Guide: https://opengbr.sibylline.group/docs/guides/split-ticket-pricing · Reference: https://opengbr.sibylline.group/docs/ticketing/reference/journey-fares-api
- **RSPS3001 v03-00 Type 06 & RSPS3030 v05-02 Fulfilment (\`packages/rail-core\`, \`open-gbr-tis\`):**
  - Exact 233-character barcode: 15-char header (\`IssuingSystemID = "ZZ"\`, Appendix C 42-bit Base-30 11-char UTN \`ZZ...\`) + 218-char Base26 RSA-1024 PKCS#1 v1.5 signature over a 108-byte MSB-first bitfield (Appendix E DEC 6-bit codec) and 8-byte SHA-256 seal. Live TOC issuer IDs fail closed at sign and verify time.
  - One sealed barcode renders identically across ISO/IEC 24778 Aztec SVG, web wallet (\`/tickets\`), zero-dependency PDF 1.4 (Appendix B magenta specimen styling), Apple Wallet \`.pkpass\` (WebCrypto SHA-1 \`manifest.json\`), and Google Wallet \`transitClass\`/\`transitObject\` (RSPS3030 §5, formats \`D01\` single/walk-up, \`D10\` Advance/itinerary, \`D11\` split/multi-leg; \`POST /v1/tickets/google-wallet\` — proxied at \`/api/tickets/google-wallet\` on the web host; signed \`saveUrl\` when \`GOOGLE_WALLET_ISSUER_ID\` + \`GOOGLE_WALLET_SERVICE_ACCOUNT_KEY\` are set on \`open-gbr-gateway\`, else unsigned pass JSON with \`configured: false\`).
  - Guide: https://opengbr.sibylline.group/docs/guides/issue-verify-etickets · Reference: https://opengbr.sibylline.group/docs/ticketing/reference/rsps-barcodes
- **Darwin-verified Delay Repay (\`open-gbr-darwin-ingest\`, \`open-gbr-tis\`):**
  - Preview: \`GET /v1/stations/:crs/delay-repay?fare_pence=<int>[&to=<CRS>&rows=1-20&ticket=single|return&scheme=dr15|dr30]\`.
  - Settlement: \`POST /v1/tickets/delay-repay\` (and MCP \`rail_claim_delay_repay\`) accepts \`barcode233\`, \`from\`, \`to\`, optional \`boardAt\`/\`alightAt\` for diverted linked terminals, \`leg\` (\`outward\`|\`return\`), \`serviceId\`, and a passkey Mandate scoped \`rail:delay_repay\` to \`ticket_utn\` and \`max_pence\`. Unlinked stations fail closed (\`400 station_not_linked\`) before Darwin or \`TisLedger\`, delays are read strictly from Darwin (stray caller delay fields are rejected), and \`TisLedger\` settles idempotently on the sold route so duplicates pay \`0p\` more. Automated 5-minute cron (\`*/5 * * * *\`) polls \`PAD\`, \`KGX\`, \`EUS\`, \`WAT\`, \`EDB\` onto Cloudflare Queue \`rail-events\` (DLQ \`rail-events-dlq\`).
  - Guide: https://opengbr.sibylline.group/docs/guides/claim-delay-repay
- **Refunds and changes (\`open-gbr-gateway\`, \`open-gbr-tis\`):**
  - \`POST /v1/tickets/refund/quote\` and \`POST /v1/tickets/change/quote\` say what it pays or costs and move nothing. \`POST /v1/tickets/refund\` and \`POST /v1/tickets/change\` do it, with a passkey Mandate scoped \`rail:ticket_refund\` or \`rail:ticket_change\` to one \`ticket_utn\` and \`max_pence\`, plus optional \`boardAt\`/\`alightAt\` CRS codes when trains were diverted to a linked terminal (\`400 station_not_linked\` fail-closed on unlinked stations before Darwin or TIS quote/money calls). On the site host they are under \`/api/tickets/\`; MCP has the same four as tools. Access tokens are refused with \`403 ceremony_required\`.
  - The fee is £5.00 when the passenger changes their mind, and nothing when Darwin shows their train cancelled or 15 or more minutes late. Delay Repay plus a refund never passes the fare. A refunded or changed ticket stops working at once.
  - Guide: https://opengbr.sibylline.group/docs/guides/refund-change-ticket

---

## Pillar 2: Live Rail & TD Signalling (\`open-gbr-live-ingest\`)

- **Endpoints:** \`WS /v1/live/stream\`, \`GET /v1/live/snapshot\`, \`GET /v1/live/areas/:areaId\` (2-char TD code; \`404\` until a train is observed), \`GET /v1/live/trains/:id\`, \`GET /v1/live/health\` (always \`200\`).
- **Scoping & bandwidth:** Pass at most one of \`area=<2-char>\`, \`bbox=west,south,east,north\` (snapped outward to 0.5° grid), or \`train=<id>\`; none = all Great Britain. Pass \`frames=gzip\` on \`WS /v1/live/stream\` for binary gzip JSON frames (~5x smaller; 1–6 MB/hour at national peak). Fold 1 Hz \`LiveDelta\` messages via \`applyDelta\` from \`@open-gbr/live-rail\`; if \`applyDelta\` returns \`null\`, re-read \`GET /v1/live/snapshot\`.
- **Capacity caps & graceful fallback:** Max 2,000 WebSocket viewers globally, 10 per IP, 256 MB unread buffer. Excess upgrades return HTTP \`429\` (\`live_stream_full\`) with \`X-Live-Fallback: poll\` — poll \`GET /v1/live/snapshot\` every 3 seconds (\`Cache-Control: public, s-maxage=3\`).
- **Memory-only architecture & provenance:** One 1 GiB container owned by \`LiveEngine\` DO holds zero persistent storage (enforced by \`ast-grep\` rule \`no-persistence-in-live-ingest\`). Every reply embeds \`FeedHealth\` (\`mode: "live" | "simulated"\`, \`health: "fresh" | "stale" | "unavailable"\`); simulated replays never claim \`live\`. CORPUS/SMART files and read-only R2 timetables (intercepted via \`timetable.internal\`, zero bucket credentials inside the container) place and route trains.
- **Connecting live UK feeds:**
  - 2-minute live station boards: \`bunx cf workers secrets update RDM_DARWIN_API_KEY --worker open-gbr-darwin-ingest --text:file ./rdm-darwin-key.txt\` (or \`apps/darwin-ingest/.dev.vars\` locally). Verify \`darwinConfigured: true\` on \`open-gbr-darwin-ingest\` \`GET /healthz\` (and \`gatewayBound: true\` on \`https://opengbr.sibylline.group/healthz\`). Without it, \`open-gbr-darwin-ingest\` serves R2 published timetables + live overlay (or \`source: "fixture"\` locally).
  - Live engine feeds on \`open-gbr-live-ingest\`: JSON secrets \`RDM_KAFKA_DARWIN\`, \`RDM_KAFKA_TD\`, \`RDM_KAFKA_TRUST\` (\`{ brokers, topic, groupId, username, password }\`) and \`NROD_STOMP\` (\`{ username, password }\`). Verify via \`GET /v1/live/health\`. Set \`LIVE_INGEST_ENABLED=false\` to stop the container within 1 minute (\`503 live_ingest_disabled\`).
- Guides: https://opengbr.sibylline.group/docs/guides/stream-live-trains · https://opengbr.sibylline.group/docs/guides/read-signal-schematics · https://opengbr.sibylline.group/docs/guides/connect-national-rail

---

## Pillar 3: Build & OAuth 2.1 Apps, Exact-Origin CORS & EU Passenger Vaults

- **Split gateway doors (\`open-gbr-gateway\`):**
  - \`InternalGatewayEntrypoint\`: service-binding only for \`open-gbr-web\` (full API, \`/mcp\`, accounts, developers, ticketing writes).
  - Public door (\`https://api.opengbr.sibylline.group\`): strips cookies immediately, demands an ES256 Bearer access token (\`401\` with RFC 9728 \`WWW-Authenticate\`), exposes 9 governed \`GET\` read routes plus \`POST /v1/checkout/intents\` (opens a passkey ceremony on \`/ceremony\` priced server-side; direct ticket writes and \`/mcp\` are unreachable), enforces quotas (\`60\` req/min per app, \`120\` req/min per network, \`10,000\` reads/day, \`200\` checkouts/day), caches app standing 4.5 s per isolate (<=5 s suspension propagation), and caches public responses body-only at the edge so CORS headers are decorated per caller and never leak. Pragma's \`EdgeGateway\` rules forbid wildcard \`*\` CORS. Also serves \`GET /openapi.json\` (OpenAPI 3.1), \`GET /llms.txt\`, and \`GET /developers/setup.md\`.
- **OAuth 2.1 Authorization Server (\`open-gbr-clients\`, EU jurisdiction):**
  - Issuer: \`https://opengbr.sibylline.group\` · Discovery: \`/.well-known/oauth-authorization-server\`, \`/.well-known/openid-configuration\`, \`/.well-known/jwks.json\`, \`/.well-known/oauth-protected-resource\` · Authorize: \`GET /oauth/authorize\` · Token: \`POST /oauth/token\`. Zero client secrets; no OIDC ID tokens.
  - **Browser apps (\`mode: "spa"\`):** Register at \`/developers\` (max 5 exact \`https://\` origins, 5 redirect URIs, 6-digit email verification code). Authorization Code + PKCE (\`S256\` only). 60 s single-use code, 5 min ES256 access token, 30-day rotating single-use refresh token (replay revokes the entire grant).
  - **Server apps (\`mode: "bff"\`):** Register 1–2 ES256 public JWKs (\`private_key_jwt\`, private \`d\` rejected \`422 key_refused\`, single-use \`jti\`, \`exp <= 5m\`) or workload OIDC (\`jwksUri\`, \`issuer\`, \`subject\`, optional \`audience\`). \`grant_type=client_credentials\`; no passenger \`sub\`; capped to \`rail:read\` and \`live:read\`.
  - **Scopes:** \`rail:read\` (\`/v1/stations\`, \`/v1/fares\`, \`/v1/journeys/search\`, \`/v1/stations/:crs/departures\`), \`live:read\` (\`/v1/live/snapshot\`, \`/v1/live/areas/:areaId\`, \`/v1/live/trains/:id\`), \`account:read\` (\`GET /v1/account\` — \`spa\` only, \`private, no-store\`), \`tickets:read\` (\`GET /v1/account/tickets\` — \`spa\` only, \`private, no-store\`), \`checkout:intent\` (\`POST /v1/checkout/intents\` — opens a passkey purchase ceremony on \`/ceremony\`). Default when omitted: \`rail:read live:read\`.
- **Passwordless EU passenger accounts (\`open-gbr-accounts\`):**
  - WebAuthn passkeys (zero password/email) + optional 6-digit email OTP. Browser keeps \`HttpOnly\` \`__Host-open-gbr-session\` cookie (same-origin checked); gateway sends only SHA-256 hash to EU-resident \`PassengerVaultDO\`.
  - Stores synced tickets (max 200, deduped by UTN), saved Railcards, up to 10 commutes, Delay Repay preference, and Passenger Assist health profile (requires granted \`assist_profile\` consent in append-only \`consent_events\`, else \`409 consent_required\`; withdrawal deletes profile atomically).
  - UK GDPR: \`GET /v1/account/export\` (consistent JSON download, zero passkey secrets or session hashes) and \`DELETE /v1/account\` (requires sign-in within 15 min, \`403 reauth_required\`, erases vault & developer apps while leaving anonymised \`LENNON\` ledger rows intact).
- Guides: https://opengbr.sibylline.group/docs/guides/build-browser-app · https://opengbr.sibylline.group/docs/guides/build-server-app · https://opengbr.sibylline.group/docs/guides/passenger-accounts · Reference: https://opengbr.sibylline.group/docs/developers/reference/oauth-scopes

---

## Pillar 4: AI Agents (MCP + Mandate), Threat-Sim & Self-Hosting

- **Streamable HTTP MCP (\`POST https://opengbr.sibylline.group/mcp\`, \`DELETE /mcp\`, protocol \`2025-03-26\`):**
  - **18 tools** (all \`additionalProperties: false\`, bad args return JSON-RPC \`-32602\`): \`rail_search_split_tickets\`, \`rail_search_stations\`, \`rail_get_fares\`, \`rail_live_departures\`, \`rail_live_trains\`, \`rail_live_train_detail\`, \`rail_live_signals\`, \`rail_book_with_mandate\`, \`rail_inspect_eticket\`, \`rail_check_delay_repay\`, \`rail_check_order_status\`, \`rail_claim_delay_repay\`, \`rail_quote_refund\`, \`rail_refund_ticket\`, \`rail_quote_change\`, \`rail_change_ticket\`, \`rail_request_assist\`, \`rail_get_assist_status\`.
  - **3 JSON resources:** \`open-gbr://live/health\`, \`open-gbr://railcards\`, \`open-gbr://capabilities\`.
  - **Client setup configs (\`https://opengbr.sibylline.group/mcp\`):**
    - Claude Code: \`claude mcp add --transport http open-gbr https://opengbr.sibylline.group/mcp\`
    - OpenCode: \`opencode mcp add open-gbr --url https://opengbr.sibylline.group/mcp --global\`
    - Cursor (\`.cursor/mcp.json\`): \`{ "mcpServers": { "open-gbr": { "type": "http", "url": "https://opengbr.sibylline.group/mcp" } } }\`
    - VS Code (\`.vscode/mcp.json\`): \`{ "servers": { "open-gbr": { "type": "http", "url": "https://opengbr.sibylline.group/mcp" } } }\`
    - Codex (\`~/.codex/config.toml\`): \`[mcp_servers.open-gbr]\\nurl = "https://opengbr.sibylline.group/mcp"\`
    - Full guide: https://opengbr.sibylline.group/docs/agent-setup · Reference: https://opengbr.sibylline.group/docs/agents/reference/mcp-reference
- **Mandate passkey spend caps (\`@sibylline-labs/mandate\`):**
  - \`rail:ticket_issue\` requires \`crs_route\` (sorted set of \`CRS-CRS\`, e.g. \`rail:ticket_issue?crs_route=CDF-PAD,PAD-CDF&max_pence=12910\`) and integer \`max_pence\` (default \`exp_seconds: 900\`, \`max_depth: 2\`, \`max_uses: 1\`).
  - \`rail:delay_repay\` requires \`ticket_utn\` (11-char UTN set, e.g. \`rail:delay_repay?max_pence=4000&ticket_utn=ZZ000000001\`) and integer \`max_pence\` (\`exp_seconds: 900\`, \`max_depth: 1\`, \`max_uses: 1\`).
  - Verification inputs: pass an offline \`mandate-proof@1\` JSON object in the \`mandate\` field (e.g. \`{ "from": "PAD", "to": "CDF", "farePence": 12910, "mandate": { "version": "mandate-proof@1", ... } }\`) OR HTTP Edge PoP headers (\`x-mandate-proof\`, \`signature\`, \`signature-input\`, \`content-digest\`). Fails closed HTTP \`403\` / JSON-RPC \`-32003\` at \`open-gbr-gateway\` before touching \`open-gbr-tis\` on over-budget (+1p), wrong-route, expired, revoked, or replayed proofs; hosted deployments pin \`PASSKEY_RP_ID\` and \`PASSKEY_ORIGIN\`. Test live on https://opengbr.sibylline.group/proofs.
  - Guide: https://opengbr.sibylline.group/docs/guides/cap-agent-rail-spend
- **Adversarial verification (\`bun run threat-sim\` & Pragma 2.0):**
  - 8 vectors (S1 forged barcode, S2 \`RARS2\` seat oversell race across 1,000 DST seeds, S3 double Delay Repay drain across 1,000 seeds, S4 AI agent spend-cap escape, S5 float GBP salami drift catching £13.75 leak, S6 boundary/secret leak, S7 scorecard tampering, S8 concierge prompt injection) — proves \`8/8 attacks blocked · 8/8 bug mutants caught\`.
  - Static boundary verification: \`bunx pragma lint . --strict\`, \`bunx pragma inspect <service>\`, \`bun run graph\`, \`bun run lint:rules\`.
  - Guide: https://opengbr.sibylline.group/docs/guides/run-threat-sim
- **Self-hosting all 10 Workers with GA \`cf\` CLI (zero \`wrangler\`):**
  - Authenticate with \`bunx cf auth login\`, align custom domains in \`apps/web/cloudflare.config.ts\`, \`apps/gateway/cloudflare.config.ts\`, and \`apps/accounts/passkey-site.ts\`, then run \`CLOUDFLARE_ACCOUNT_ID=<32-hex> bun run deploy\` (\`--dry-run\`, \`--smoke-only\`, \`--rotate-secrets\`).
  - Topological 10-Worker deploy order: \`1. open-gbr-tis\` -> \`2. open-gbr-journey\` -> \`3. open-gbr-live-ingest\` -> \`4. open-gbr-darwin-ingest\` -> \`5. open-gbr-accounts\` -> \`6. open-gbr-clients\` -> \`7. open-gbr-campaign\` -> \`8. open-gbr-chat\` -> \`9. open-gbr-gateway\` -> \`10. open-gbr-web\`.
  - Zero-downtime \`OAUTH_JWT_SIGNING_KEY\` rotation: set \`v1:<old>,v2:<new>\` on \`open-gbr-clients\`, wait 5 minutes, then drop \`v1\`.
  - Guides: https://opengbr.sibylline.group/docs/guides/self-host-cf-deploy · https://opengbr.sibylline.group/docs/platform/self-hosting
`;

export const GATEWAY_API_LLMS_TXT = `# Open GBR Public API (api.opengbr.sibylline.group)

> OAuth 2.1 read-only UK rail API served by open-gbr-gateway. Zero wildcard CORS, zero shared client secrets.

## Start Here (Single-Fetch Full Documentation)

- Full stack overview (~20 KB): https://opengbr.sibylline.group/llms-overview.txt
- Complete docs index: https://opengbr.sibylline.group/llms.txt
- Human developer docs: https://opengbr.sibylline.group/docs/developers
- App registration portal: https://opengbr.sibylline.group/developers

## OAuth 2.1 Discovery Endpoints (No Token Required)

- GET https://api.opengbr.sibylline.group/.well-known/oauth-authorization-server
- GET https://api.opengbr.sibylline.group/.well-known/openid-configuration
- GET https://api.opengbr.sibylline.group/.well-known/oauth-protected-resource
- GET https://api.opengbr.sibylline.group/.well-known/jwks.json
- POST https://api.opengbr.sibylline.group/oauth/token

## Governed Read-Only Routes (ES256 Bearer Access Token Required)

- Scope rail:read -> GET /v1/stations, GET /v1/fares, GET /v1/journeys/search, GET /v1/stations/:crs/departures
- Scope live:read -> GET /v1/live/snapshot, GET /v1/live/areas/:areaId, GET /v1/live/trains/:id
- Scope account:read (browser spa only) -> GET /v1/account
- Scope tickets:read (browser spa only) -> GET /v1/account/tickets

Note: Streamable HTTP MCP (18 tools, 3 resources) is served on the site host at POST https://opengbr.sibylline.group/mcp, not on this API hostname.
`;

export function buildLlmsTxt(
  pages: ReadonlyArray<{ readonly route: string; readonly title: string; readonly description: string; readonly pillar: string }>,
): string {
  const byPillar = new Map<string, Array<{ readonly route: string; readonly title: string; readonly description: string }>>();
  for (const page of pages) {
    const list = byPillar.get(page.pillar) ?? [];
    list.push({ route: page.route, title: page.title, description: page.description });
    byPillar.set(page.pillar, list);
  }

  const sections: string[] = [LLMS_CURATED_HEADER.trimEnd(), ""];
  for (const [pillar, items] of byPillar.entries()) {
    sections.push(`## ${pillar}`, "");
    for (const item of items) {
      const mdUrl = item.route === "/docs" ? `${SITE_URL}/docs/index.md` : `${SITE_URL}${item.route}.md`;
      sections.push(`- [${item.title}](${mdUrl}): ${item.description}`);
    }
    sections.push("");
  }
  return `${sections.join("\n").trimEnd()}\n`;
}
