---
title: Live Rail Quickstart
description: Inspect feed health, fetch a scoped Great Britain train snapshot, and read a train's calling points and Delay Repay status from Open GBR's live rail API.
pillar: Live Rail & Signals
tier: quickstart
---

Works directly against `https://opengbr.sibylline.group/api/live/*` (or against `https://api.opengbr.sibylline.group/v1/live/*` with a `live:read` OAuth 2.1 Bearer token). No API key is needed to test via the web host or MCP.

**End state:** You have checked `FeedHealth` provenance, fetched a geographic bounding-box snapshot of trains, and inspected one train's calling points and delay status.

:::steps
#### Step 1: Check live feed health (`GET /v1/live/health`)

`/v1/live/health` answers HTTP `200` in every engine state, including when switched off:

```bash
curl -s "https://opengbr.sibylline.group/api/live/health"
```

```json title="Example output"
{
  "at": 1798711200000,
  "feed": {
    "mode": "live",
    "health": "fresh",
    "reason": "Darwin and Train Describer messages arriving normally"
  }
}
```

#### Step 2: Fetch a scoped train snapshot (`GET /v1/live/snapshot`)

Pass at most one of `bbox`, `area`, or `train` (omit all three for Great Britain, trains only). Here we query the London–Reading–Bristol corridor bounding box:

```bash
curl -s \
  "https://opengbr.sibylline.group/api/live/snapshot?bbox=-2.7,51.2,0.1,51.7"
```

```json title="Example output"
{
  "at": 1798711201000,
  "seq": 412,
  "feed": { "mode": "live", "health": "fresh" },
  "scope": { "kind": "bbox", "west": -3.0, "south": 51.0, "east": 0.5, "north": 52.0 },
  "trains": [
    {
      "id": "202612317104218",
      "headcode": "1B12",
      "toc": "GW",
      "lat": 51.4586,
      "lon": -0.9718,
      "delayMinutes": 6,
      "berths": [{ "area": "R1", "berth": "0142" }]
    }
  ]
}
```

Notice the `bbox` is snapped outward to a half-degree grid so edge cache keys stay shared across viewers (`Cache-Control: public, s-maxage=3`).

#### Step 3: Inspect one train's detail (`GET /v1/live/trains/:id`) [agent]

Take a train `id` from the snapshot (or from `rail_live_trains` over MCP) to read calling points, coach loading, delay reason, and what train is in front:

```bash
curl -s \
  "https://opengbr.sibylline.group/api/live/trains/202612317104218"
```

```json title="Example output"
{
  "at": 1798711202000,
  "feed": { "mode": "live", "health": "fresh" },
  "id": "202612317104218",
  "headcode": "1B12",
  "operator": "Great Western Railway",
  "delayMinutes": 6,
  "delayReason": "Waiting for a train crew member",
  "ahead": { "headcode": "2P34", "berth": "0144" },
  "calls": [
    { "crs": "PAD", "name": "London Paddington", "booked": "08:18", "actual": "08:20" },
    { "crs": "RDG", "name": "Reading", "booked": "08:43", "expected": "08:49" }
  ]
}
```
:::

## Next Steps

- Upgrade from polling to 1 Hz gzip WebSocket streams in [Stream Live Trains](/docs/guides/stream-live-trains).
- Query TD berth schematics and signal aspects in [Read Signal Schematics](/docs/guides/read-signal-schematics).
- Wire your own Rail Data Marketplace and Network Rail credentials in [Connect National Rail](/docs/guides/connect-national-rail).
