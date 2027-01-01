---
title: Connect National Rail
description: Switch Open GBR from labelled replays and fixtures to live National Rail Darwin departure boards and live Network Rail Train Describer and TRUST streams in minutes.
pillar: Live Rail & Signals
tier: guide
---

Open GBR boots locally with zero credentials using clearly labelled fixtures and a 3-main-line replay. When you deploy to Cloudflare, plugging in free Open Government Licence (`OGL v3.0`) feeds switches both departure boards (`open-gbr-darwin-ingest`) and the live train map (`open-gbr-live-ingest`) to live national data with zero code changes.

:::steps
#### Step 1: Plug in `RDM_DARWIN_API_KEY` for live station departure boards (2 minutes)

Without `RDM_DARWIN_API_KEY`, `open-gbr-darwin-ingest` serves scheduled departures from the published timetable in `TIMETABLE_R2` with live delays laid over them from `open-gbr-live-ingest` (or a sample board marked `source: "fixture"` when neither is bound). `RDM_DARWIN_API_KEY` takes precedence automatically:

1. Create a free developer account at [Rail Data Marketplace (`raildata.org.uk`)](https://raildata.org.uk/).
2. Subscribe to **Live Departure Board (`LDBWS` JSON)** and copy your consumer API key (`x-apikey`).
3. For local `cf dev`, place it in the gitignored `apps/darwin-ingest/.dev.vars`:
   ```dotenv
   RDM_DARWIN_API_KEY=your-rdm-darwin-api-key
   ```
4. For a deployed Worker, save the key to a temporary file outside git and upload via `cf`:
   ```bash
   bunx cf workers secrets update RDM_DARWIN_API_KEY \
     --worker open-gbr-darwin-ingest \
     --text:file ./rdm-darwin-key.txt
   rm ./rdm-darwin-key.txt
   ```

Verify `GET /healthz` on `open-gbr-darwin-ingest` (or `GET https://opengbr.sibylline.group/healthz` for the web BFF) and confirm live departures on `/api/stations/PAD/departures`:

```bash
# On open-gbr-darwin-ingest (returns { ok: true, service: "open-gbr-darwin-ingest", darwinConfigured: true })
curl -s "http://localhost:8789/healthz"

# On the deployed web host (returns { ok: true, service: "open-gbr-web", archetype: "Bff", gatewayBound: true })
curl -s "https://opengbr.sibylline.group/healthz"

# Confirm live Darwin board source
curl -s "https://opengbr.sibylline.group/api/stations/PAD/departures?rows=2"
```

```json title="Example output"
{
  "darwinHealthz": { "ok": true, "service": "open-gbr-darwin-ingest", "darwinConfigured": true },
  "webHealthz": { "ok": true, "service": "open-gbr-web", "archetype": "Bff", "gatewayBound": true },
  "board": {
    "data": {
      "source": "live",
      "crs": "PAD",
      "stationName": "London Paddington",
      "services": [
        { "serviceId": "srv_live_01", "scheduledDeparture": "08:18", "expectedDeparture": "On time" }
      ]
    }
  }
}
```

#### Step 2: Connect live feeds to `open-gbr-live-ingest`

Each live feed secret on `open-gbr-live-ingest` holds JSON credentials. Setting **any** one of them switches the engine out of simulated replay into real-feed mode:

- **Preferred (TLS Kafka via Rail Data Marketplace):** `RDM_KAFKA_DARWIN`, `RDM_KAFKA_TD`, `RDM_KAFKA_TRUST`:
  ```json
  {
    "brokers": ["<bootstrap-server>:9092"],
    "topic": "<topic>",
    "groupId": "<consumer-group>",
    "username": "<consumer-username>",
    "password": "<consumer-password>"
  }
  ```
- **Network Rail Open Data STOMP & Reference Files (`NROD_STOMP`):**
  ```json
  {
    "username": "<email>",
    "password": "<password>"
  }
  ```

Subscribe your Network Rail account to **Train Describer (all areas)**, **Train Movements (all operators)**, **VSTP**, and **All Reference Data** (CORPUS and SMART). Upload each secret to `open-gbr-live-ingest` (or export them in your environment when running `bun run deploy`):

```bash
bunx cf workers secrets update NROD_STOMP \
  --worker open-gbr-live-ingest \
  --text:file ./nrod-stomp.json
rm ./nrod-stomp.json
```

#### Step 3: Verify feed health and structured startup logs [agent]

Check `GET /v1/live/health` (or MCP resource `open-gbr://live/health`). `feed.health` becomes `"fresh"` once messages arrive from every connected Darwin and Train Describer feed.

```json title="Example output"
{
  "at": 1798711210000,
  "feed": {
    "mode": "live",
    "health": "fresh"
  }
}
```

In Worker logs, watch for:
- `live.reference_loaded` — count of CORPUS places and SMART berths loaded.
- `live.timetable_loaded` — daily timetable train count, load duration, and memory footprint.
- `live.start_failed` — malformed secret JSON (names the offending secret and stops cleanly).

#### Step 4: Use the kill switch when pausing live feeds

To stop the container and close all upstream feeds within one minute, set `LIVE_INGEST_ENABLED` to `"false"` in `apps/live-ingest/cloudflare.config.ts` (or the Cloudflare dashboard) and redeploy. Every `/v1/live/*` read then returns `503 live_ingest_disabled` while `/v1/live/health` continues returning HTTP `200`.
:::

## Next Steps

- See every secret schema and engine limit in [Feed Secrets & Engine](/docs/live-rail/reference/feed-secrets).
- Understand how CORPUS, SMART, and R2 timetables combine in [Provenance & Feeds](/docs/live-rail/concepts/provenance-and-feeds).
