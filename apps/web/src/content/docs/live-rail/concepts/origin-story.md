---
title: Origin Story
description: Why Open GBR folds 150 million monthly UK rail feed messages in one memory-only container instead of queuing, persisting, or inventing fake train estimates.
pillar: Live Rail & Signals
tier: origin-story
---

Great Britain's real-time railway emits roughly **150 million messages per month** across Network Rail Train Describer berth steps, TRUST movement reports, VSTP short-notice schedules, and Darwin Push Port updates.

## Why Conventional Streaming Architectures Blow Up

The textbook cloud architecture pushes every incoming rail message onto a durable message queue, fans out stateless consumers, and writes every berth step into a time-series database. On national UK rail data, that textbook pattern breaks on three fronts immediately:

1. **Runaway metering bills:** Pushing 150M+ messages/month through managed queues and writing each berth transition to durable storage costs thousands of pounds per year just to compute a picture that expires three seconds later.
2. **Consumer-group and ordering constraints:** Rail Data Marketplace issues one consumer group per product, and Darwin sequences messages across partitions. Multiple competing readers fragment train state and misattribute headcodes crossing signalling-area fringes.
3. **Silent provenance lies:** When live feeds drop during disruption, naïve frontends mix stale cached estimates or sample data directly into live boards without telling the passenger.

## The Structural Design Choice

Open GBR's `open-gbr-live-ingest` Worker takes the opposite path: **one fixed-name Durable Object (`LiveEngine`) owns one 1 GiB memory-only container** running pure state-folding logic (`@open-gbr/live-rail`).

- **Zero persistence, enforced statically:** Live train positions are kept exclusively in memory and discarded on restart; the `no-persistence-in-live-ingest` `ast-grep` rule fails CI if anyone adds storage or a queue to `apps/live-ingest`.
- **Cheap crowd fan-out:** Changes gather for 1 second, render once per distinct view (`gb`, snapped half-degree `bbox`, `area`, or `train`), and ship as gzip WebSocket frames. HTTP snapshots cache at Cloudflare's edge for 3 seconds (`s-maxage=3`), so a national disruption spike costs the engine one read every three seconds regardless of viewer count.
- **Unforgeable provenance:** Every single reply embeds `FeedHealth` (`mode: "live" | "simulated"`, `health: "fresh" | "stale" | "unavailable"`). A simulated replay can never emit `mode: "live"`, and an unreported train on a published timetable carries `null` for estimates rather than an invented clock time.
