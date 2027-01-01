# Reviewing Open GBR

Check every change against these bars. [`.claude/surfaces.yml`](./.claude/surfaces.yml) and [`docs/dev/surfaces/`](./docs/dev/surfaces/) hold the tier-1 surface invariants and defect taxonomies; [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) holds the topology and boundary rationale.

## Architecture & Pragma 2.0 Boundaries

- Every Worker boundary, domain object, key, door, and client is declared in `pragma.ts` using `@sibylline-labs/pragma`, `@sibylline-labs/pragma/arch`, and `@sibylline-labs/pragma/finance` (`bunx pragma lint . --strict`). Never add `eris.yaml`, `pragma.yaml`, `wrangler.*`, or home-rolled Pragma shims.
- The seven internal Workers are built with `Hera.createWorker(service, handlers, { clients })` on Effect v4 LTS (`effect@4.2+`) — zero Effect v3 idioms (`Context.Tag`, `catchAll`, `fork`, `@effect/platform`).
- Public and webhook Pragma doors (`srn:door:open-gbr-gateway/api`, `srn:door:open-gbr-web/app`) stay claimed in `.claude/surfaces.yml` with a matching `docs/dev/surfaces/<surface>.md` taxonomy.
- Pure packages (`packages/rail-core`, `packages/live-rail`, `packages/rail-twins/src`, `packages/threat-sim/src`) stay zero-I/O (no `node:*`, `cloudflare:*`, `bun:*`, `fetch`, `Date.now`, `new Date()`, or `Math.random`; enforced by `rules/no-io-in-pure-packages.yml`).

## Money, Ticketing & Rail Core

- Integer pence (`Pence`) only for every fare, Railcard discount, split saving, settlement entry, and Delay Repay payout — built via `pence()`, `mintPence`, or `addPence` in `packages/rail-core/src/money.ts` (`rules/no-float-currency-literal.yml`, `rules/no-raw-pence-cast.yml`).
- Ticket issuance and Delay Repay verify a cryptographic Mandate (`verifyMandate`, plus `checkCeremonyProof` on third-party checkout) and sign the gateway HMAC attestation fail-closed (`403` / JSON-RPC `-32003`) before `open-gbr-tis` is ever called.
- `open-gbr-tis` exposes money mutations only on RPC entrypoints (`TisEntrypoint`, `TisDelayRepayEntrypoint`), never HTTP routes; external rail ports (`rars2`, `tod`, `lennonExport`) keep `maxRetries: 0` with double-entry LENNON conservation proven across 1,000 `HeraDst` seeds.
- Delay Repay reads delay strictly from Darwin and verifies the claimed route against the stored ticket leg; cancelled or unestimated services return `delay: null` and `delayRepay: null`, never `0` or ineligible.
- Unaccredited `RSPS3001` Type 06 barcodes enforce `IssuingSystemID = "ZZ"`, reject live TOC issuer IDs fail-closed, and force the `TEST / UNACCREDITED ISSUER` watermark across Aztec SVG, RSPS3030 PDF 1.4, and `.pkpass`.

## Identity, Auth, CORS & Secrets

- `open-gbr-gateway` isolates `InternalGatewayEntrypoint` (web BFF only) from public `fetch()` (registered third-party apps; drops cookies, never exposes `/mcp` or direct ticketing).
- `Access-Control-Allow-Origin` is written solely by Hera's `withCors` (`@sibylline-labs/hera/edge`) from a registry-verified `RegisteredOrigin`, applied last after the edge cache and refusals, never `*` (the CORS rules of Pragma's `EdgeGateway`, run by `pragma lint . --strict`).
- Passenger sessions live exclusively in `__Host-open-gbr-session` (`HttpOnly; Secure; SameSite=Lax; Path=/`), never in response JSON; all mutating BFF routes enforce `Origin === url.origin` and security/framing headers (`frame-ancestors 'none'`, `X-Frame-Options: DENY`).
- Accounts and clients Durable Objects stay in Cloudflare's EU jurisdiction; bearers, OTPs, OAuth codes, and refresh tokens are hashed at rest, checked before spending, and spent atomically; replaying an OAuth code or refresh token revokes the grant.
- `OPERATOR_ADMIN_TOKEN`, `OTP_PEPPER`, `OAUTH_JWT_SIGNING_KEY`, `SESSION_SIGNING_KEY`, and `ACCOUNTS_ALLOW_DEV_OTP` fail closed; no credential, OTP, email address, or barcode reaches logs, error bodies, or the edge cache.

## Live Feeds & Provenance

- `LIVE_INGEST_ENABLED` must equal `"true"` to run the live engine; `apps/live-ingest` persists zero history (`rules/no-persistence-in-live-ingest.yml`), enforces viewer caps (`429` + `X-Live-Fallback: poll`), and exposes `timetable/` read-only via outbound intercept without bucket credentials.
- When `RDM_SNAPSHOT_R2` or `RDM_SNAPSHOT_KV` is bound, `open-gbr-journey` verifies FNV-1a hashes and fails closed (`503`) without falling back to the seed pack.
- Provenance labels (`dataSource`, `FeedStatus`) stay honest: simulated or fixture feeds are never presented as live National Rail data.

## Public Repo, UI & Supply-Chain Hygiene

- No private tracker keys, `thoughts/` directories, internal URLs, or secrets in code, docs, comments, or commit messages (`bun scripts/ci.ts --only public-scrub`).
- External fork PRs never run on self-hosted `sib-*` runners, and all GitHub Actions stay SHA-pinned.
- `.npmrc` (`ignore-scripts=true`, `minimum-release-age`, `audit-level`) and `bunfig.toml` are never weakened.
- `apps/web` uses `@sibylline-labs/ui` tokens across all three skins (`sibylline`, `gbr`, `govuk`) with zero pill controls (`rules/no-pill-controls.yml`), fresh `docs/openapi.json` (`openapi-fresh`), and fresh `apps/web/src/lib/docs/corpus.gen.ts` (`audit-docs`).
- `bun run ci` passes cleanly with zero dirty files left behind.

<!-- socrates-review:begin -->
## Review criteria from Socrates

Generated by `eris socrates export-review --public`. Edits between these markers are overwritten.
Flag a change that contradicts a rule below, and name the rule.

### Load-bearing decisions

- **Partitioned RDM snapshot store publishes `manifest.json` last with FNV-1a hashes**
  - Live RSPS5045/RSPS5046/RSPS5047 snapshots store `core.json`, `tt/<YYYY-MM>-d<0..6>.json` (plus `tt/open-d<0..6>.json`, passing points stripped), and origin-NLC-bucketed `fares/b-<NNN>.json` (reversible flows in both directions, non-composite `.NFO` pruned), with every shard carrying a 64-bit FNV-1a checksum and `manifest.json` (`schemaVersion: 1`) written last so concurrent Worker readers never observe a partial snapshot.
- **`open-gbr-journey` live RDM snapshot bindings fail closed without seed fallback**
  - When `RDM_SNAPSHOT_R2` or `RDM_SNAPSHOT_KV` (with optional `RDM_SNAPSHOT_PREFIX`) is bound on `open-gbr-journey`, takes precedence over KV and any missing or corrupt manifest or shard returns HTTP 503 without falling back to the seed pack; unbound environments serve the zero-key seed pack.
- **Expose only `open-gbr-web` publicly and proxy `/mcp` through `GATEWAY`**
  - All four backend Workers (`open-gbr-gateway`, `open-gbr-journey`, `open-gbr-darwin-ingest`, `open-gbr-tis`) disable `workersDev` and `previewUrls` with no custom domain and are reachable only via Service Bindings; `open-gbr-web` owns the sole public origin (`opengbr.sibylline.group`) and proxies `POST` and `DELETE` `/mcp` through its `GATEWAY` binding with an explicit header allow-list (`mcp-session-id`, `mcp-protocol-version`, Mandate headers), a 65,536-byte body cap, `405` on unsupported methods, and fail-closed `503` when unbound.
- **Emit 3-tier `dataSource` provenance with strict live-RDM precedence**
  - Every `/v1/stations`, `/v1/fares`, and `/v1/journeys/search` response emits `dataSource` as `rdm-live-snapshot`, `exact-corridor-timetable`, or `national-network-model`; live RDM snapshot bindings always take precedence and fail closed with 503 when missing or corrupt rather than degrading to the national network model, seeded weekday corridor timetables and fares win over modelled routes when present, and unknown CRS codes fail closed with 404.
- **`POST /v1/tickets/delay-repay` reads delays from Darwin, never from the caller**
  - Passenger Delay Repay claims require a rail:delay_repay Mandate scoped to ticket_utn and max_pence, read the delay exclusively from Darwin rather than the request body, verify the travel date on live boards, and refuse routes at the ticketing ledger that do not match the ticket's stored leg.
- **Offline Darwin serves marked sample boards for every GB station**
  - When RDM_DARWIN_API_KEY is unset, darwin-ingest serves a fixed Paddington fixture or a deterministic network-model sample board marked source fixture for any valid GB station (returning 404 only for unknown CRS codes), and gateway skips the travel-date check on fixture boards so test tickets can exercise claims.
- **`darwin.delay` v1 queue contract, band-keyed `eventId`, single consumer**
  - Events published to `rail-events` carry `type: "darwin.delay"`, `version: 1`, `source: "live" | "fixture"`, and an `eventId` formatted as `<source>/<departureDate>/<crs>/<serviceId>/<bandMinutes>` anchored to the service departure date so repeated polls dedupe within a Delay Repay band and escalate on band change; because Cloudflare Queues allow one push consumer, any claim-filing Worker must take over `rail-events` or bind its own queue.
- **Unknown or cancelled trains return null delay, not ineligible**
  - On `/v1/stations/:crs/departures` and `/v1/stations/:crs/delay-repay`, delay is measured on arrival at the requested `to` station (or the through train final stop) and falls back to departure delay marked `basis: "departure"` when no arrival estimate exists; cancelled services and unestimated delays return `delay: null` and `delayRepay: null` rather than zero or ineligible so passengers are never told they are owed nothing.
- **Ticket-issuance Mandate verb is `rail:issue` with `max_pence` and `crs_route`**
  - Open GBR registers the custom Mandate ticket-issuance verb as two-segment `rail:issue` (required integer `max_pence` in 0..100000000 and required enum `crs_route`, `role_eligible: false`, server enforcement, defaults exp 900s / depth 1 / uses 1) rather than three-segment `rail:ticket:issue`.
- **`open-gbr-journey` uses HTTP-over-RPC binding contract**
  - The `open-gbr-journey` Worker exposes `JourneyEntrypoint.handle` using Hera HTTP-over-RPC forwarding for `GET /v1/stations`, `/v1/fares`, and `/v1/journeys/search`, paired with `Hera.httpRpcClient` at the gateway service binding, rather than typed per-operation RPC methods.
- **Restricted fares keep their code even without header text**
  - When a fare carries a restriction code whose header text is missing or not current, fare lookup and HTTP responses still return a non-null `restriction` object with that code and empty text rather than `null`, so a restricted fare never appears unrestricted.
- **`open-gbr-web` calls `open-gbr-gateway` at `GET /api/journeys`**
  - `open-gbr-web` calls `open-gbr-gateway` over the `GATEWAY` Service Binding at `GET https://open-gbr-gateway/api/journeys?<queryString>` (validated params: `corridor`, `band`, `railcard`), wrapping 2xx JSON as `{ source: "gateway-live", gatewayBound: true, data }` and degrading to HTTP 200 `{ source: "seeded-reference",... }` when `GATEWAY` is unbound, non-ok, or throws.
- **`open-gbr-gateway` calls `open-gbr-tis` `POST /v1/issue` with HMAC header**
  - After verifying a Mandate, `open-gbr-gateway` forwards ticket issuance over the `TIS` service binding to `POST /v1/issue` with headers `x-mandate-verified-digest` (the chain digest) and `x-gateway-mandate-attestation` (lowercase hex HMAC-SHA256 of `chainDigest:crsRoute:farePence:maxPence:exp` keyed with `SESSION_SIGNING_KEY`) and JSON body `{ mandate, from, to, crsRoute, farePence, couponType, legs }`.
- **Streamable HTTP `/mcp` returns HTTP 403 and JSON-RPC `-32003` on Mandate refusal**
  - `open-gbr-gateway` serves Streamable HTTP MCP (protocol `2025-03-26`) at `/mcp` (`POST` JSON-RPC 2.0 or `text/event-stream`, `GET` 405, `DELETE` 204, `Mcp-Session-Id`) with five tools; `rail_book_with_mandate` returns HTTP 403 with JSON-RPC error `-32003` (`data: { status: 403, code: "forbidden", reason, check? }`) on Mandate refusal before calling `open-gbr-tis`, while domain and lookup errors return HTTP 200 with MCP `isError: true`.
- **Journey Worker search and fares expose `splitTicket` and optional `railcard`**
  - GET `/v1/journeys/search` attaches `splitTicket` (integer-pence `throughPence`, `splitPence`, `savingsPence`, `bookingFeePence: 0`, `isSplit`, `splitStations`, `railcard`, `routeing`, `legs`) to each journey and accepts optional `railcard` (RSP code or alias); GET `/v1/fares` accepts optional `railcard` and `departAt` (`HH:MM`) and adds `originalPence`, `discountPence`, and `railcard` metadata when supplied, rejecting unknown or invalid codes with HTTP 400 problem+json.
- **`open-gbr-tis` uses `TisEntrypoint` RPC, not HTTP money routes**
  - `open-gbr-tis` serves `issue`, `delayRepay`, and `exportNightlyLennon` exclusively as service-binding RPC methods on `TisEntrypoint` keyed by verified `orgId`, with no HTTP money routes (`fetch` serves only `/healthz` and discovery JSON).
- **RSPS3001 signing uses `ZZ` issuer, raw 116B, and forced watermarks**
  - `decodeRsps3001Type06` fails closed on non-`ZZ` `IssuingSystemID` values (distinguishing live TOC codes) unless `allowNonTestIssuer: true` is passed, `RspSigningPort` exchanges raw 116-byte cleartext and 128-byte PKCS#1 v1.5 blocks, and all unaccredited Aztec SVG, RSPS3030 PDF 1.4, and `.pkpass` outputs force the `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermark.
- **`open-gbr-tis` adds stateless `fulfilEticket` and `verifyEticket` RPCs**
  - `TisEntrypoint` exposes stateless `fulfilEticket(request)` and `verifyEticket(barcode233)` service-binding RPCs without `orgId`, and `issue` and `exportNightlyLennon` use `makeTestSignerTisPortsLayer` so issued tickets carry 233-char `ZZ`-signed RSPS3001 v03-00 Type 06 barcodes fulfilled identically across Aztec SVG, RSPS3030 PDF 1.4, and `.pkpass`.

<!-- socrates-review:end -->
