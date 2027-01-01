---
title: Known Limitations
description: Operational bounds for Open GBR's Streamable HTTP MCP server, Mandate verification, and local threat-simulation environment.
pillar: Agents & Verification
tier: known-limitations
---

These limits reflect how Open GBR's MCP surface, Mandate verification, and self-hosting pipeline behave today.

## MCP Server Bounds

- **Request body & transport limits:** `POST /mcp` enforces a **65,536-byte (`64 KiB`)** maximum JSON-RPC body size (`413`) and supports `POST` (JSON-RPC) and `DELETE` (204 session teardown); `GET /mcp` returns `405`.
- **No subscriptions or tool-list push notifications:** `initialize` advertises `tools.listChanged: false` and `resources.subscribe: false`. Clients poll `rail_live_trains` or read `open-gbr://live/health` on demand.
- **Internal gateway surface only:** `/mcp` is served on `https://opengbr.sibylline.group/mcp` via `open-gbr-web`'s `InternalGatewayEntrypoint` binding; it is deliberately unreachable from the third-party public API hostname (`https://api.opengbr.sibylline.group`).
- **Strict schema closure:** Every tool declares `additionalProperties: false` (and `rail_claim_delay_repay` explicitly rejects stray keys such as `delayMinutes`) returning JSON-RPC `-32602` on unexpected fields.

## Mandate & Local Verification Bounds

- **Local dev RP/Origin unpinned:** Hosted deployments pin `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` server-side on `open-gbr-gateway`. Local dev Workers leave both blank so loopback testing works without TLS certificates, meaning RP/origin pinning is active only when deployed or explicitly configured.
- **Offline replay store scope:** In-memory replay tracking guards single-isolate test proofs; production multi-isolate replay resistance relies on `TisLedger`'s deterministic idempotency keys (`reconcileKey`) plus short 15-minute (`900s`) Mandate TTLs.
- **Docker requirement for live-container gates:** Running `bun run build:workers`, `bun run test:e2e`, or the `live-container` CI gate requires a running local Docker daemon to build `apps/live-ingest/Dockerfile`. All other CI gates (`audit-docs`, `typecheck`, `oxlint`, `ast-grep`, `pragma-lint`, `test`, `threat-sim`) run without Docker.
