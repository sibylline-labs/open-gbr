---
title: Stream Live Trains
description: Subscribe to Open GBR's 1 Hz WebSocket stream with gzip binary deltas, apply incremental state updates with applyDelta, and fall back cleanly to 3-second snapshot polling.
pillar: Live Rail & Signals
tier: guide
---

Polling Great Britain's entire rail network every second wastes bandwidth and hammers upstream servers. Open GBR gathers upstream feed changes for one second inside `open-gbr-live-ingest`, trims each update to what a subscriber's view actually displays, compresses frames with gzip (`~5x` smaller), and falls back automatically to a 3-second edge-cached snapshot when socket capacity is full.

```mermaid
flowchart LR
  Open["WS /v1/live/stream?bbox=...&frames=gzip"] --> Snap["Frame 1: LiveSnapshot"]
  Snap --> Delta["Every 1 s: LiveDelta (gzip binary)"]
  Delta --> Apply["applyDelta(state, delta)"]
  Apply -->|"null (missed seq)"| Resync["GET /v1/live/snapshot"]
  Open -->|"429 X-Live-Fallback: poll"| Poll["Poll snapshot every 3 s"]
```

:::steps
#### Step 1: Choose one scope query parameter

`WS /v1/live/stream` and `GET /v1/live/snapshot` accept **at most one** of `bbox`, `area`, or `train` (sending more than one returns `400 bad_request`):

| Query | What Is Streamed |
|---|---|
| *(none)* | All of Great Britain, trains only. |
| `bbox=west,south,east,north` | Trains inside the snapped half-degree map box; re-sent only when map display changes. |
| `area=D1` | One 2-character signalling area with every berth step, signal aspect, and set route. |
| `train=<id>` | One specific train with every berth movement and update. |

#### Step 2: Open the WebSocket with `frames=gzip` and fold deltas with `applyDelta`

Because Cloudflare Workers do not negotiate permessage-deflate across Worker hops, pass `frames=gzip` so each WebSocket message arrives as a binary gzip payload containing JSON. Use `applyDelta` from `@open-gbr/live-rail`:

```ts
import { applyDelta, type LiveDelta, type LiveSnapshot } from "@open-gbr/live-rail";

async function decodeFrame(data: string | ArrayBuffer | Blob): Promise<LiveSnapshot | LiveDelta> {
  if (typeof data === "string") return JSON.parse(data);
  const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"));
  return (await new Response(stream).json()) as LiveSnapshot | LiveDelta;
}

const ws = new WebSocket(
  "wss://opengbr.sibylline.group/api/live/stream?bbox=-2.7,51.2,0.1,51.7&frames=gzip",
);
ws.binaryType = "arraybuffer";

let state: LiveSnapshot | null = null;

ws.onmessage = async (event) => {
  const frame = await decodeFrame(event.data);
  if (state === null || "trains" in frame) {
    state = frame as LiveSnapshot;
    return;
  }
  const next = applyDelta(state, frame as LiveDelta);
  if (next === null) {
    // Sequence gap detected: re-read the edge-cached snapshot.
    const res = await fetch("https://opengbr.sibylline.group/api/live/snapshot?bbox=-2.7,51.2,0.1,51.7");
    state = (await res.json()) as LiveSnapshot;
  } else {
    state = next;
  }
};
```

#### Step 3: Handle `429 live_stream_full` and browser socket closures gracefully

`open-gbr-live-ingest` caps concurrent WebSockets at **2,000 viewers globally** and **10 per IP address** (plus 256 MB total unread frame buffer). Beyond any cap, the upgrade refuses with HTTP `429`, error code `live_stream_full`, and header `X-Live-Fallback: poll`.

Because browser `WebSocket` APIs hide HTTP upgrade status codes, treat any failed or abruptly closed stream identically:

```ts
ws.onerror = () => startSnapshotPolling();
ws.onclose = () => startSnapshotPolling();

function startSnapshotPolling() {
  // Edge caches snapshots for 3 s (`Cache-Control: public, s-maxage=3`).
  setInterval(async () => {
    const res = await fetch("https://opengbr.sibylline.group/api/live/snapshot?bbox=-2.7,51.2,0.1,51.7");
    if (res.ok) state = (await res.json()) as LiveSnapshot;
  }, 3_000);
}
```

#### Step 4: Verify bandwidth and `FeedHealth` display [agent]

Use `frames=gzip-compact` (with `createWireDecoder()` from `@open-gbr/live-rail`) to deduplicate places and station names once per stream and omit default fields while keeping the 1 Hz cadence. Plain JSON (no `frames`) and `frames=gzip` (`LiveEnvelope`) remain unchanged for API callers. Always render `state.feed.mode` (`live` vs `simulated`) and `state.feed.health` (`fresh`, `stale`, `unavailable`) visibly to users.
:::

## Next Steps

- Inspect individual signalling areas in [Read Signal Schematics](/docs/guides/read-signal-schematics).
- Review all refusal codes and capacity limits in [Live Rail API](/docs/live-rail/reference/live-api).
