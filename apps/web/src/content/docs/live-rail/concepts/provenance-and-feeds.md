---
title: Provenance & Feeds
description: How Open GBR combines CORPUS, SMART, read-only R2 timetables, Darwin, and Network Rail streams while preserving strict live vs simulated provenance.
pillar: Live Rail & Signals
tier: concept
---

A single Network Rail feed never tells the whole story on its own: Train Describer emits 4-character headcodes and berth numbers without coordinates or stations, TRUST emits movement timestamps keyed by TIPLOC/STANOX, and Darwin carries passenger-facing schedules and delay reasons. Open GBR merges them cleanly inside the memory-only `LiveEngine` container while keeping credentials isolated.

## How Trains Get Placed and Routed

1. **CORPUS & SMART reference files (`NROD_STOMP`):** Downloaded on startup and refreshed daily. CORPUS maps STANOX, TIPLOC, and CRS codes to stations; SMART maps Train Describer berths to timing points. If a download fails, the engine backs off between 5 seconds and 10 minutes and continues with what it has. A train passing a junction without coordinates holds its last reported station rather than jumping off the track.
2. **Published timetable from R2 (read-only intercept):** With `NROD_STOMP` and no Darwin feed, a train would otherwise lack a calling-point route. The engine loads today's published timetable (plus yesterday's overnights and tomorrow's early services) every 3 hours from `TIMETABLE_R2`. Crucially, the container holds **no R2 bucket binding and no secret**: `open-gbr-live-ingest` intercepts internal requests to `timetable.internal/timetable/*` and serves read-only objects from the Worker side.
3. **Train matching & headcode disambiguation:** Trains match first by UID and run date, or (if activated before engine start) by TRUST reporting location and booked time narrowed until uniquely identified. Darwin and VSTP short-notice schedules always override static timetables, and ambiguous matches receive no guessed route. Duplicate headcodes in neighbouring TD areas are disambiguated by checking whose route continues across the area boundary.

## The `FeedHealth` Provenance Contract

Every `/v1/live/*` response carries `{ at, feed }`:

| Field | Values | Meaning |
|---|---|---|
| `feed.mode` | `"live"` \| `"simulated"` | `"live"` only when real upstream credentials are configured; `"simulated"` for the bundled 80-train 3-main-line replay. Never conflated. |
| `feed.health` | `"fresh"` \| `"stale"` \| `"unavailable"` | `"fresh"` while messages arrive from every connected Darwin and TD feed; `"stale"` when feeds go quiet; `"unavailable"` when starting or switched off. |

## Departure Board Precedence (`open-gbr-darwin-ingest`)

Station boards (`GET /v1/stations/:crs/departures`) follow a strict three-tier precedence and report `source` on every response:

1. **`RDM_DARWIN_API_KEY` set (`source: "live"`):** Direct Darwin `LDBWS` JSON API cached per isolate for 30 seconds.
2. **R2 timetable + live overlay (`source: "live"` or `"published-timetable"`):** Published National Rail schedule from `TIMETABLE_R2`, overlaid with live delays and cancellations from `open-gbr-live-ingest` when live; never invents estimates for trains the live feed has not reported.
3. **Zero-config local dev (`source: "fixture"`):** Built-in Paddington and corridor sample boards labelled explicitly as samples.
