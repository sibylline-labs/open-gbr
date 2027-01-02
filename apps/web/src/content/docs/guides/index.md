---
title: All Guides
description: Browse all 12 step-by-step Open GBR guides covering split-ticket pricing, RSPS3001 eTickets, Delay Repay, live WebSockets, OAuth 2.1 apps, Mandate checkout, and Cloudflare deployment.
pillar: Platform & Evaluation
tier: overview
---

Every guide below solves one concrete engineering or operational job from start to finish, with verified commands, payloads, and example output.

## Fares & Ticketing

:::cards
- [Split-Ticket Pricing](/docs/guides/split-ticket-pricing) — Compute £0-fee NRCoT Condition 19 split-tickets, party pricing, and Railcard discounts in exact integer pence.
- [Issue & Verify eTickets](/docs/guides/issue-verify-etickets) — Issue watermarked RSPS3001 Type 06 Aztec barcodes and render PDF 1.4, Apple Wallet `.pkpass`, and Google Wallet passes.
- [Claim Delay Repay](/docs/guides/claim-delay-repay) — Preview DR15/DR30 compensation against live boards and settle verified, idempotent Delay Repay claims with a passkey Mandate.
- [Refund or Change a Ticket](/docs/guides/refund-change-ticket) — Quote a refund or a move to another train, then settle it once with a passkey Mandate for that ticket.
:::

## Live Rail & Signals

:::cards
- [Stream Live Trains](/docs/guides/stream-live-trains) — Connect to `WS /v1/live/stream` with `bbox`/`area`/`train` scoping, `frames=gzip` deltas, resync logic, and `429` polling fallback.
- [Read Signal Schematics](/docs/guides/read-signal-schematics) — Query Traksy-style TD berth grids, signal aspects, queuing trains, and detailed train calling points via HTTP or MCP.
- [Connect National Rail](/docs/guides/connect-national-rail) — Wire free `RDM_DARWIN_API_KEY`, Rail Data Marketplace Kafka topics, or Network Rail STOMP feeds into your deployment.
:::

## Build & OAuth Apps

:::cards
- [Build a Browser App](/docs/guides/build-browser-app) — Register an `spa` client at `/developers`, run OAuth 2.1 Authorization Code + PKCE (`S256`), and call the API with exact-origin CORS.
- [Build a Server App](/docs/guides/build-server-app) — Authenticate a `bff` backend via ES256 `private_key_jwt` or workload OIDC federation without storing long-lived API keys.
- [Passenger Accounts](/docs/guides/passenger-accounts) — Integrate passwordless WebAuthn passkeys, EU-resident vaults, Passenger Assist health-data consent, GDPR export, and erasure.
:::

## Agents & Verification

:::cards
- [Cap Agent Rail Spend](/docs/guides/cap-agent-rail-spend) — Bind AI agent ticket purchases and Delay Repay claims to WebAuthn passkey Mandates (`rail:ticket_issue`, `rail:delay_repay`).
- [Run Threat Simulation](/docs/guides/run-threat-sim) — Execute the 8-vector adversarial threat simulator, 1,000-seed `HeraDst` suites, and static `pragma lint --strict` boundary checks.
- [Self-Host with cf CLI](/docs/guides/self-host-cf-deploy) — Deploy all 10 Workers in topological order via `bun run deploy`, pin a custom domain, and rotate OAuth signing keys with zero downtime.
:::
