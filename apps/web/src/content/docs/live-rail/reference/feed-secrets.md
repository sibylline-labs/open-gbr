---
title: Feed Secrets & Engine
description: Exact JSON secret schemas, Cloudflare Worker bindings, container settings, and operational log lines for open-gbr-live-ingest and open-gbr-darwin-ingest.
pillar: Live Rail & Signals
tier: reference
---

Both ingest Workers operate fail-closed and require zero secrets for local development or labelled demo deployments.

## `open-gbr-live-ingest` Secrets

Stored on Worker `open-gbr-live-ingest` via `bunx cf workers secrets update <NAME> --worker open-gbr-live-ingest --text:file <file>` (or picked up automatically from environment variables by `bun run deploy`):

| Secret Name | Supplier & Feed | Exact JSON Layout |
|---|---|---|
| `RDM_KAFKA_DARWIN` | Rail Data Marketplace — Darwin Push Port (JSON topic) | `{ "brokers": ["host:9092"], "topic": "...", "groupId": "...", "username": "...", "password": "..." }` |
| `RDM_KAFKA_TD` | Rail Data Marketplace — Network Rail Train Describer | Same Kafka JSON object as above |
| `RDM_KAFKA_TRUST` | Rail Data Marketplace — Network Rail Train Movements | Same Kafka JSON object as above |
| `NROD_STOMP` | Network Rail Open Data — STOMP (TD, TRUST, VSTP) + CORPUS/SMART | `{ "username": "<email>", "password": "<password>" }` |

### Behaviour Matrix

- **No secrets set:** Runs the bundled ~80-train replay across three main lines (`feed.mode: "simulated"`).
- **Any secret set:** Disables simulated replay completely and connects only to configured real feeds (`feed.mode: "live"`).
- **Malformed JSON:** Logs `live.start_failed` naming the invalid secret and stops cleanly without falling back to simulated data.
- **`NROD_STOMP` alone:** Populates CORPUS/SMART coordinates and matches TRUST/TD trains against the daily published timetable read from `TIMETABLE_R2` via the Worker's `timetable.internal` read-only intercept.

## `open-gbr-live-ingest` Configuration (`cloudflare.config.ts`)

| Binding / Setting | Value & Role |
|---|---|
| `ENGINE` | `LiveEngine` Durable Object (`storage: "sqlite"`, owns container `open-gbr-live-engine`, `schedulingPolicy: "durable-object"`, `ssh.enabled: false`). |
| `LIVE_INGEST_ENABLED` | Text variable; must be `"true"` to run. Any other value stops the container within 1 minute and refuses reads with `503 live_ingest_disabled`. |
| `TIMETABLE_R2` | Read-only R2 bucket (`open-gbr-rdm-snapshots`) accessed exclusively by the Worker intercept (`TIMETABLE_HOST = "timetable.internal"`). |
| `VERSION` | Cloudflare `versionMetadata()` binding; triggers automatic container replacement on new Worker deploys. |
| Cron trigger | `* * * * *` — restarts the container if stopped while `LIVE_INGEST_ENABLED === "true"`, or halts it if disabled. |

## `open-gbr-darwin-ingest` Secrets & Bindings

| Setting | Role |
|---|---|
| `TIS_ATTESTATION_KEY` | Required shared HMAC signing secret (16+ trimmed characters, identical across `open-gbr-tis`, `open-gbr-darwin-ingest`, and `open-gbr-gateway`) used to attest queue-driven Delay Repay settlements sent to `TisDelayRepayEntrypoint`. Unset or weak keys fail closed and retry the queue batch. |
| `RDM_DARWIN_API_KEY` | Optional secret (`x-apikey` for National Rail Darwin `LDBWS` JSON). Cached 30 s per isolate. |
| `TIMETABLE_R2` | R2 bucket `open-gbr-rdm-snapshots` supplying scheduled boards when `RDM_DARWIN_API_KEY` is unset. |
| `LIVE_INGEST` | Service binding to `open-gbr-live-ingest` for overlaying live delays and cancellations onto R2 schedules. |
| `RAIL_EVENTS` | Cloudflare Queue `rail-events` (DLQ `rail-events-dlq`) populated by the 5-minute cron (`*/5 * * * *`) polling `PAD`, `KGX`, `EUS`, `WAT`, and `EDB`. |
| `TIS` | Service binding to `TisDelayRepayEntrypoint` on `open-gbr-tis` for queue-driven Delay Repay settlements. |
