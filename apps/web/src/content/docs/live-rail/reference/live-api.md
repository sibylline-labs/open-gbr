---
title: Live Rail API
description: Complete HTTP and WebSocket reference for live GB train snapshots, 1 Hz gzip delta streams, TD signalling schematics, train details, health checks, and error codes.
pillar: Live Rail & Signals
tier: reference
---

Served by `open-gbr-live-ingest` behind `open-gbr-gateway` (under `/v1/live/*` on `api.opengbr.sibylline.group` with OAuth scope `live:read`, and under `/api/live/*` on `opengbr.sibylline.group`). Wire schemas are declared in `packages/live-rail/src/wire.ts` and `apps/live-ingest/src/contract.ts`.

## Endpoints

| Method & Path | Public API Scope | Edge Cache | Response |
|---|---|---|---|
| `WS /v1/live/stream` | Internal / BFF | None | Initial `LiveSnapshot`, then one `LiveDelta` per second. Pass `frames=gzip` for binary gzip JSON frames, or `frames=gzip-compact` for compact dictionary-encoded gzip frames (`CompactEnvelope`). |
| `GET /v1/live/snapshot` | `live:read` | `public, s-maxage=3` | Current `LiveSnapshot` for the requested scope. |
| `GET /v1/live/areas/:areaId` | `live:read` | `public, s-maxage=3` | `{ at, feed, schematic }` grid for a 2-character TD area (`^[A-Z0-9]{2}$`). Returns `404` until a train has been seen there. |
| `GET /v1/live/trains/:id` | `live:read` | `public, s-maxage=3` | `{ at, feed, ...LiveTrainDetail }` with calling points, coaches, delay reason, and train ahead. |
| `GET /v1/live/health` | Internal / BFF | `public, s-maxage=3` | `{ at, feed }` — always returns HTTP `200`, even when `LIVE_INGEST_ENABLED` is `false`. |

## Scope Query Parameters (`stream` & `snapshot`)

Supply **at most one** of these parameters; passing more than one returns `400 bad_request`. Supplying none returns Great Britain (trains only).

| Parameter | Format | Behaviour |
|---|---|---|
| `area` | `^[A-Z0-9]{2}$` | One signalling area with full berth occupancy, signal aspects, and set routes. |
| `bbox` | `west,south,east,north` (degrees) | Map viewport overlapping Great Britain, snapped outward to a half-degree grid (`0.5°`) for shared edge caching. |
| `train` | `1–80` printable ASCII chars | Single train by `id` from a snapshot, emitting every berth step. |
| `frames` (`WS` only) | `gzip` \| `gzip-compact` | `gzip` sends each WebSocket frame as binary gzip JSON (`LiveEnvelope`, ~20% of raw size). `gzip-compact` adds per-stream place and station-name tables and omits default fields (`CompactEnvelope`, read with `createWireDecoder`). |

## Refusal & Capacity Codes

| HTTP Status | Error `code` | Headers / Meaning |
|---|---|---|
| `400` | `bad_request` | Multiple scope parameters supplied, malformed `bbox`, or `bbox` outside Great Britain. |
| `404` | `not_found` | Signalling area has seen no trains since startup, or train ID is not currently active. |
| `429` | `live_stream_full` | Viewer cap reached (`2,000` global or `10` per IP). Includes `X-Live-Fallback: poll` — read `GET /v1/live/snapshot` every 3 seconds. |
| `503` | `live_ingest_disabled` | `LIVE_INGEST_ENABLED` is not `"true"`. |
| `503` | `live_ingest_starting` | Container is booting; respect `Retry-After`. |
| `503` | `live_ingest_unavailable` | Engine could not be reached (`Retry-After: 5`). |
