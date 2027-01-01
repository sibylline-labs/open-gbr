---
title: Known Limitations
description: Operational capacity bounds, cold-start rebuild behaviour, and upstream feed constraints for Open GBR's live train and signalling engine.
pillar: Live Rail & Signals
tier: known-limitations
---

`open-gbr-live-ingest` is engineered to stay predictable and inexpensive under national traffic spikes. These bounds are intentional design limits.

## Concurrency & Buffer Caps

- **WebSocket viewer limits:** Maximum **2,000 concurrent WebSocket viewers** globally and **10 concurrent connections per IP address**. Additional upgrades fail fast with HTTP `429` (`live_stream_full`) and `X-Live-Fallback: poll` so clients switch to the 3-second edge-cached snapshot.
- **Unread frame memory cap:** Capped at **256 MB** total unread WebSocket buffer across viewers to prevent slow clients from exhausting the 1 GiB container.
- **Map-view berth elision:** Subscriptions scoped to `bbox` or all of Great Britain re-emit a train only when its map marker changes, so intermediate berth hops may lag behind; request `area=<ID>` or `train=<id>` when every berth step matters.

## Memory-Only Restart & Cold-Start Behaviour

- **No historical replay database:** Because `open-gbr-live-ingest` persists zero train history, a container restart or deploy rebuilds the national picture incrementally from newly arriving feed messages.
- **404 before first observation:** `GET /v1/live/areas/:areaId` returns HTTP `404` until at least one train has stepped through that signalling area since startup.
- **Single consumer engine:** Because Rail Data Marketplace issues one consumer group per product, exactly one `LiveEngine` container runs at a time; a 1-minute cron restarts it if stopped, and deploying a new Worker version replaces the running container image automatically.

## Upstream Feed Constraints

- **Unencrypted Network Rail STOMP:** Network Rail Open Data does not offer TLS on its public STOMP endpoint; prefer Rail Data Marketplace Kafka topics (`RDM_KAFKA_*`) wherever available and use `NROD_STOMP` only for missing feeds, VSTP, and CORPUS/SMART reference downloads.
- **Simulated replay default:** Without any feed credential bound, the engine runs an ~80-train replay across three main lines marked `feed.mode: "simulated"`.
