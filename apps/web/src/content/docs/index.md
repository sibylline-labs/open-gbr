---
title: Open GBR Documentation
description: Run an MIT-licensed UK national rail retail reference stack, call its OAuth 2.1 rail API, stream live GB trains, or connect an AI agent over Streamable HTTP MCP.
pillar: Start Here
tier: overview
---

Open GBR is an **MIT-licensed UK national rail retail reference implementation** running live at `https://opengbr.sibylline.group` across eight isolated Cloudflare Workers. Built in response to DFTO tender `069/25` (£804m inc-VAT ceiling over 10 years), it proves what modern edge software, exact integer-pence financial boundaries, and deterministic simulation deliver in the open.

- **Fares, Routeing & £0-fee split-ticketing** — Evaluates `RSPS5045` fares, permitted routes, Railcard discounts (5p floor, £12.00 morning minimum, July/August exemption), and NRCoT Condition 19 splits across all 2,632 GB stations in integer `Pence`.
- **Live GB train map & TD signalling** — Streams 1 Hz train positions and Traksy-style berth schematics over `WS /v1/live/stream` with explicit `FeedHealth` provenance (`live`, `stale`, or `simulated`).
- **OAuth 2.1 public API & passwordless accounts** — Lets third-party browser (`spa`) and server (`bff`) apps call `https://api.opengbr.sibylline.group` with exact-origin CORS and zero shared client secrets, backed by EU-resident passkey vaults.
- **Passkey-capped AI agent checkout & proofs** — Exposes 15 rail tools and 3 resources at `POST /mcp`, enforces WebAuthn `@sibylline-labs/mandate` spend and route caps fail-closed before touching ticketing, and proves every defence with 1,000-seed simulation and 7-vector threat testing.

:::note[Single-fetch discovery for AI agents and evaluators]
Reading with a coding agent or chat UI? Fetch [`https://opengbr.sibylline.group/llms-overview.txt`](/llms-overview.txt) first — it answers every core architecture, API, OAuth, MCP, and accreditation question in one ~20 KB plain-text request. Every documentation page is also served as raw Markdown by appending `.md` (for example `/docs/quickstart.md`).
:::

## Explore by Pillar

:::cards
- [Fares & Ticketing](/docs/ticketing) — Search journeys, compute £0-fee Condition 19 splits, issue RSPS3001/RSPS3030 test eTickets, and settle verified Delay Repay claims.
- [Live Rail & Signals](/docs/live-rail) — Stream live GB trains over WebSocket, inspect TD berth schematics, and connect free Rail Data Marketplace or Network Rail feeds.
- [Build & OAuth Apps](/docs/developers) — Register a browser or server app at `/developers`, authenticate via OAuth 2.1 PKCE or private_key_jwt, and understand UK GDPR passenger accounts.
- [Agents & Verification](/docs/agents) — Connect Claude Code, OpenCode, Cursor, VS Code, or Codex to `/mcp`, enforce Mandate spend caps, run `bun run threat-sim`, and self-host with `cf`.
:::

## High-Signal Starting Points

:::cards
- [Quickstart](/docs/quickstart) — Boot the local journey API, passenger web app, 8-Worker build, and 7-vector threat simulator in 30 seconds with zero API keys.
- [Agent & MCP Setup](/docs/agent-setup) — Copy-paste Streamable HTTP `/mcp` setup for every major coding agent and inspect all 15 tools and 3 resources.
- [Six Real Walls](/docs/platform/six-real-walls) — Honest breakdown of why test eTickets carry `ZZ` watermarks today and the exact accreditation milestones to open station barriers.
- [Write to Your MP & Open Letter](/open-letter) — Look up your local UK MP by postcode, email them the `DFTO 069/25` receipts, and add your verified name to the public open letter.
- [All Guides](/docs/guides) — Browse all 12 step-by-step outcome guides with runnable commands, payloads, and verification checks.
:::
