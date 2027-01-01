# Defect classes: live-and-feeds

What to check on a change to the `live-and-feeds` surface in `.claude/surfaces.yml`. Each class
traces to [`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#live-train-engine-appslive-ingest),
`rules/no-persistence-in-live-ingest.yml`, and the live-rail / snapshot test suites.

## L1: Live ingest kill switch fails open

**Shape:** `LIVE_INGEST_ENABLED` is treated as truthy on values other than exact `"true"`, or the
engine continues reading/serving live feeds when disabled.

**Why it kills:** operators lose the single emergency brake to halt high-volume Kafka/STOMP feed
consumption and container billing.

**Fingerprint:** `apps/live-ingest/src/host.ts` or `index.ts` checking `Boolean(env.LIVE_INGEST_ENABLED)`
or defaulting enabled when unset instead of requiring `=== "true"`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/live-ingest/test/` and `tests/e2e/live.e2e.test.ts`.

## L2: History persistence or credential leakage in live-ingest

**Shape:** `apps/live-ingest` writes feed frames to Durable Object SQLite, KV, or R2, drops viewer
connection caps (2,000 global / 10 per IP), or passes R2 bucket bindings/credentials into the
container instead of the read-only `timetable/` outbound intercept.

**Why it kills:** ~150M monthly messages cause runaway storage billing, unbounded viewer sockets
exhaust the single engine container, or container compromise exposes bucket write credentials.

**Fingerprint:** SQLite/KV/R2 write APIs in `apps/live-ingest`, removed `429` +
`X-Live-Fallback: poll` guards, or writable/broad prefix matching in `timetable-gateway.ts`.

**Typical severity:** high.

**Check mode:** deterministic. `rules/no-persistence-in-live-ingest.yml` and `apps/live-ingest/test/`.

## L3: Live RDM snapshot fails open to seed pack or skips integrity check

**Shape:** when `RDM_SNAPSHOT_R2` or `RDM_SNAPSHOT_KV` is bound on `open-gbr-journey`, a missing or
corrupt `manifest.json` or shard falls back to the bundled seed pack instead of returning HTTP 503,
or skips 64-bit FNV-1a verification.

**Why it kills:** passengers silently receive stale 3-corridor seed fares and timetables while
believing they are reading live National Rail `RSPS5045`/`RSPS5046` data.

**Fingerprint:** `apps/journey/src/dataset.ts` or `packages/rail-core/src/snapshot.ts` catching
snapshot errors into seed fallback, changing R2-over-KV precedence, or bypassing FNV-1a checksums.

**Typical severity:** high.

**Check mode:** deterministic. `apps/journey/test/` and `packages/rail-core/test/`.

## L4: Cancelled or unestimated train marked zero-delay / ineligible

**Shape:** `apps/darwin-ingest` coerces a cancelled service or missing delay estimate to `0`
minutes or `eligible: false` instead of `delay: null` and `delayRepay: null`.

**Why it kills:** passengers with genuine Delay Repay entitlements are falsely told they are owed
nothing.

**Fingerprint:** `apps/darwin-ingest/src/board.ts` or `service.ts` defaulting `null` delay to `0`
or computing `delayRepay` when arrival and departure estimates are absent/cancelled.

**Typical severity:** medium.

**Check mode:** deterministic. `apps/darwin-ingest/test/`.

## L5: Duplicate or non-band-keyed Delay Repay queue events, or dishonest provenance

**Shape:** `darwin.delay` events drop the `<source>/<departureDate>/<crs>/<serviceId>/<bandMinutes>`
`eventId` format, or fixture/simulated feeds emit `live` provenance instead of explicit fixture or
simulated markers.

**Why it kills:** repeated Darwin polls flood `rail-events` with duplicate claims, or simulated
trains are presented to passengers as live National Rail data.

**Fingerprint:** `apps/darwin-ingest/src/events.ts`, `source.ts`, or `fixture.ts` omitting band-keyed
`eventId` formatting or labelling fixture boards as live.

**Typical severity:** medium.

**Check mode:** deterministic. `apps/darwin-ingest/test/` and `apps/web/test/live-map.test.ts`.
