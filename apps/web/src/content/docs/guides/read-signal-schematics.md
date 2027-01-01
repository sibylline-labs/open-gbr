---
title: Read Signal Schematics
description: Query Traksy-style signalling area berth grids, red signals, set routes, and queuing trains over HTTP or MCP without copying proprietary track diagrams.
pillar: Live Rail & Signals
tier: guide
---

Open GBR computes signalling berth schematics directly from observed Network Rail Train Describer (`TD`) step messages (`CA`/`CB`/`CC` berth steps and `S`-class signalling bits). No third-party track diagram is copied, and every berth plus every fringe exit to an adjacent signalling area gets a deterministic coordinate on a grid.

:::steps
#### Step 1: Fetch a signalling area schematic (`GET /v1/live/areas/:areaId`)

Pass a 2-character uppercase alphanumeric TD area ID (for example `R1` or `D1`):

```bash
curl -s "https://opengbr.sibylline.group/api/live/areas/R1"
```

```json title="Example output"
{
  "at": 1798711205000,
  "feed": { "mode": "live", "health": "fresh" },
  "schematic": {
    "areaId": "R1",
    "cols": 24,
    "rows": 8,
    "berths": [
      { "id": "0142", "x": 6, "y": 2, "headcode": "1B12", "aspect": "green" },
      { "id": "0144", "x": 8, "y": 2, "headcode": "2P34", "aspect": "red" }
    ],
    "exits": [
      { "toArea": "D1", "x": 23, "y": 2 }
    ]
  }
}
```

If no train has yet been observed inside an area since engine start, the endpoint returns HTTP `404` rather than fabricating empty track.

#### Step 2: Stream live berth updates for one signalling area

Map views (`bbox` or full-GB) skip intermediate berth hops that do not change a train's map marker. When rendering a signal box view, subscribe with `area=R1` to receive every berth step, signal aspect change, and set route once per second:

```bash
# HTTP snapshot for one signalling area
curl -s "https://opengbr.sibylline.group/api/live/snapshot?area=R1"
```

```json title="Example output"
{
  "at": 1798711206000,
  "feed": { "mode": "live", "health": "fresh" },
  "scope": { "kind": "area", "area": "R1" },
  "berths": {
    "0142": { "headcode": "1B12", "updatedAt": 1798711205000 },
    "0144": { "headcode": "2P34", "updatedAt": 1798711204000 }
  }
}
```

#### Step 3: Query signals and train detail from an AI agent via MCP [agent]

AI assistants connected to `POST /mcp` can inspect signalling schematics and individual train queues using `rail_live_signals` and `rail_live_train_detail`:

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 7,
    "method": "tools/call",
    "params": {
      "name": "rail_live_signals",
      "arguments": { "areaId": "R1" }
    }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "isError": false,
    "structuredContent": {
      "at": 1798711207000,
      "feed": { "mode": "live", "health": "fresh" },
      "schematic": { "areaId": "R1", "berths": [{ "id": "0142", "headcode": "1B12" }] }
    }
  }
}
```

Pair `rail_live_signals` with `rail_live_train_detail` (`{ "train": "<id>" }`) to read why a train is held at a red signal, which train is in front, and whether the delay qualifies for Delay Repay.
:::

## Next Steps

- Explore the live schematic UI on [`/live?view=signals`](/live?view=signals).
- Connect live Network Rail Train Describer feeds in [Connect National Rail](/docs/guides/connect-national-rail).
