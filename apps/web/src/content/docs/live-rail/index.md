---
title: Live Rail & Signals
description: Stream real-time Great Britain train positions at 1 Hz, inspect signalling berth schematics and queuing trains, and connect free National Rail and Network Rail feeds.
pillar: Live Rail & Signals
tier: overview
---

Open GBR tracks Britain's live railway in memory inside `open-gbr-live-ingest` and serves departure boards via `open-gbr-darwin-ingest`. Explore the live map, departure boards, and signal berths interactively on [`/live`](/live) or consume the same feeds over HTTP, WebSocket, or MCP.

- **1 Hz WebSocket deltas with gzip compression** — `WS /v1/live/stream` delivers an initial `LiveSnapshot` followed by once-per-second `LiveDelta` frames, scoped to Great Britain, a map `bbox`, a signalling `area`, or a single `train`.
- **Traksy-style signalling schematics** — `GET /v1/live/areas/:areaId` exposes occupied berths, signal aspects, set routes, and queuing trains derived purely from observed Train Describer steps.
- **Explicit feed provenance (`FeedHealth`)** — Every response carries `mode` (`live` or `simulated`) and `health` (`fresh`, `stale`, or `unavailable`) so a simulated replay can never masquerade as live running.
- **Zero-storage memory engine** — Handles ~150 million monthly rail messages in one 1 GiB container owned by `LiveEngine` without billing queues or persisting train history.

```mermaid
flowchart LR
  Feeds["RDM Kafka / NROD STOMP / Replay"] --> Engine["LiveEngine Container (Memory Only)"]
  Ref["CORPUS + SMART + R2 Timetable"] --> Engine
  Engine --> Cache["3 s Edge Cache (Snapshots)"]
  Engine --> Ws["1 Hz WebSocket (frames=gzip)"]
  Cache --> Clients["/live Map · Public API · MCP"]
  Ws --> Clients
```

## Where to Start

:::cards
- [Live Rail Quickstart](/docs/live-rail/quickstart) — Fetch live health, a scoped GB train snapshot, and a signalling area schematic in under a minute.
- [Origin Story](/docs/live-rail/concepts/origin-story) — Why holding 150M monthly messages in one memory-only engine beats queuing and database persistence.
- [Stream Live Trains Guide](/docs/guides/stream-live-trains) — Wire `WS /v1/live/stream`, `frames=gzip`, `applyDelta`, and automatic `429` polling fallback.
- [Live Rail API Reference](/docs/live-rail/reference/live-api) — Every `/v1/live/*` route, scope query, cache header, capacity cap, and refusal code.
:::
