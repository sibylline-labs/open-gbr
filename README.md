# Open GBR

**An open-source, taxpayer-built reference implementation of UK national rail retail (`DFTO 069/25`) — built in public on Cloudflare Workers, [Hera](https://docs.sibylline.group/hera/), [Pragma 2.0](https://docs.sibylline.group/pragma/), and [Mandate](https://docs.sibylline.group/mandate/).**

> In December 2026, DfT Operator Limited published tender **`DFTO 069/25`** (*Great British Railways Online Retail Procurement*, UK Find a Tender [`115137-2026`](https://www.find-tender.service.gov.uk/Notice/115137-2026) / [`120045-2026`](https://www.find-tender.service.gov.uk/Notice/120045-2026)) with an estimated maximum value of **£670m ex-VAT (£804m inc-VAT)** over 5–10 years to replace 14 train-operator websites with one website, app, API gateway, and ticketing engine. Requests to participate close **1 February 2027**.
>
> Read **[`NOTICE.md`](NOTICE.md)** first for the ruthless, honest breakdown of what that £804m ceiling actually bundles (acquiring, 24/7 contact centres, 10-year opex) **and** the exact 3 rail-industry gates that keep an unaccredited repo from opening Euston's ticket barriers on Monday morning. Everything else is software — so we're building it in public under MIT.

---

## What Open GBR Builds (on Real UK Rail Data)

| Layer | Real UK Rail Spec / Open Feed | What Ships Here |
|---|---|---|
| **Timetables** | [Rail Data Marketplace](https://raildata.org.uk/) `RSPS5046` ([OGL v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) NWR Schedule) | Edge-cached GB timetable & calling-point graph + authentic 3-corridor seed pack (`packages/rail-core`) for zero-key local dev |
| **Fares & Routeing** | RDM `RSPS5045` Fares + `RSPS5047` Routeing Guide ([RSP public specs](https://www.rspaccreditation.org/publicDocumentation.php)) | Pure zero-I/O Effect v4 fare evaluator, 2-char restriction codes, Railcard 5p-floor & £12.00 morning minimum rules, and **automatic £0-fee NRCoT Condition 19 split-ticketing** |
| **Live Trains & Delay Repay** | RDM **Darwin [`LDBWS` JSON API](https://realtime.nationalrail.co.uk/LDBWS/static/ldbws.json)** ([OGL v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)) | Real-time departures, 30 s per-isolate caching, 5-minute cron ingestion onto Cloudflare Queue `rail-events`, and exact integer-pence **Delay Repay 15 / 30** eligibility calculation |
| **Barcode eTickets & Fulfilment** | FOIA-public **`RSPS3001` v03-00** Type 06 Aztec + **`RSPS3030` v05-02** layout | Byte-accurate 233-char Type 06 Aztec encoder/decoder (108-byte bitfield + 8-byte SHA-256 seal + 128-byte RSA-1024 PKCS#1 v1.5), 11-char UTN (`ZZ` + 9-char Base-30 sequence), ISO/IEC 24778 Aztec SVG, zero-dependency PDF 1.4, and Apple Wallet `.pkpass` signed via pluggable `RspSigningPort` (**watermarked `TEST / UNACCREDITED ISSUER`**) |
| **TIS & Settlement** | `RARS2` seat quotas, `RCS` (`RSPS2001`), `ToD` (`CTR`), and `LENNON` settlement | `TisLedger` SQLite Durable Object (`apps/tis`) with typed Pragma 2.0 external doors backed by deterministic, fault-injected Rail Twins (`packages/rail-twins`) + balanced double-entry `LENNON` exporter |
| **Deterministic Proofs & Threat Sim** | [`@sibylline-labs/hera/testing/dst`](https://docs.sibylline.group/hera/testing/) + `packages/threat-sim` | 1,000-seed simulation proving zero seat oversell, zero double Delay Repay payouts, and exact integer-pence conservation — plus a 7-vector adversarial suite proving **7/7 attacks blocked & 7/7 negative mutants killed** |
| **Agent-Native Checkout** | [`@sibylline-labs/mandate`](https://docs.sibylline.group/mandate/) + Streamable HTTP `/mcp` | WebAuthn ES256 passkey-signed spend mandates (`crs_route` + `max_pence`) + `/mcp` server exposing 5 UK rail tools so an AI agent can find the cheapest split-ticket, book within a hard cap, and check Delay Repay with £0 booking fees |
| **Passenger Web App** | TanStack Start + Tailwind v4 (`apps/web`) | Live £299 CDF↔PAD split-ticket showcase, Darwin board + Delay Repay, interactive RSPS3001 Aztec inspector, zero-Node browser Attack-This-Repo & DST Seed Lab, live Pragma 2.0 graph with mutation toggles, WCAG 2.2 AA (`axe-core` 0 violations), `en-GB` / `cy-GB` Welsh toggle, and offline PWA ticket wallet |

---

## Architecture (Enforced Statically by Pragma 2.0 + Hera)

Every bounded context is a Cloudflare Worker configured with the GA **`cf` CLI** (`cloudflare.config.ts`, zero `wrangler`), built on **Effect v4 LTS + [`@sibylline-labs/hera`](https://docs.sibylline.group/hera/)**, and checked statically by **[`@sibylline-labs/pragma`](https://docs.sibylline.group/pragma/) (`pragma.ts`)** — zero YAML manifests, zero hand-drawn diagrams that rot.

```text
open-gbr/
├── pragma.ts                   # Estate root: domain objects, ArchPropertyPack & FinancePropertyPack
├── apps/
│   ├── gateway/                # EdgeGateway — public HTTP routes, Mandate verifier & Streamable HTTP /mcp
│   ├── journey/                # DomainWorker — RSPS5045/5046/5047 fares, Routeing Guide & split-ticketing
│   ├── tis/                    # FinancialWorker — TisLedger DO, Minted<Pence>, RARS2/RCS/ToD/RSP & LENNON
│   ├── darwin-ingest/          # IngestWorker — live National Rail Darwin LDBWS -> rail-events Delay Repay queue
│   └── web/                    # Bff — TanStack Start passenger UI, Aztec inspector, DST lab & live Pragma graph
└── packages/
    ├── rail-core/              # Pure zero-I/O UK rail domain, split-ticket solver, RSPS3001/RSPS3030 codecs
    ├── rail-twins/             # Browser-safe fault-injected RARS2, RCS, ToD, RSP signer & LENNON twins + DST
    └── threat-sim/             # Zero-Node 7-vector adversarial threat simulator (runs in Bun CI & apps/web)
```

### Live Architecture Graph (`bun run graph`)

Generated directly from `pragma.ts` via `bunx pragma graph . --format mermaid` — never hand-drawn:

```mermaid
flowchart LR
  classDef door fill:#3f2a12,stroke:#fb923c,color:#ffedd5
  classDef svc fill:#1e3a5f,stroke:#60a5fa,color:#f8fafc
  classDef res fill:#1f3d2b,stroke:#4ade80,color:#f8fafc
  classDef secret fill:#423117,stroke:#fbbf24,color:#fef3c7
  classDef config fill:#27272a,stroke:#a1a1aa,color:#f4f4f5
  classDef other fill:#3b2754,stroke:#c084fc,color:#f8fafc
  subgraph doors["door"]
    srn_door_open_gbr_darwin_ingest_board[/"open-gbr-darwin-ingest/board (binding · open)"/]:::door
    srn_door_open_gbr_darwin_ingest_delays[/"open-gbr-darwin-ingest/delays (queue)"/]:::door
    srn_door_open_gbr_darwin_ingest_poll[/"open-gbr-darwin-ingest/poll (cron)"/]:::door
    srn_door_open_gbr_gateway_api[/"open-gbr-gateway/api (public · open)"/]:::door
    srn_door_open_gbr_journey_search[/"open-gbr-journey/search (public · open)"/]:::door
    srn_door_open_gbr_tis_delay_repay[/"open-gbr-tis/delay-repay (binding)"/]:::door
    srn_door_open_gbr_tis_issue[/"open-gbr-tis/issue (binding)"/]:::door
    srn_door_open_gbr_web_app[/"open-gbr-web/app (public · open)"/]:::door
  end
  subgraph svcs["svc"]
    srn_svc_open_gbr_darwin_ingest["open-gbr-darwin-ingest"]:::svc
    srn_svc_open_gbr_gateway["open-gbr-gateway"]:::svc
    srn_svc_open_gbr_journey["open-gbr-journey"]:::svc
    srn_svc_open_gbr_tis["open-gbr-tis"]:::svc
    srn_svc_open_gbr_web["open-gbr-web"]:::svc
    srn_svc_rail_core["rail-core"]:::svc
    srn_svc_rail_twins["rail-twins"]:::svc
    srn_svc_root["root"]:::svc
    srn_svc_threat_sim["threat-sim"]:::svc
  end
  subgraph ress["res"]
    srn_res_cloudflare_cron_darwin_poll[("cloudflare/cron/darwin-poll")]:::res
    srn_res_cloudflare_queue_rail_events[("cloudflare/queue/rail-events")]:::res
    srn_res_national_rail_service_darwin[("national-rail/service/darwin")]:::res
    srn_res_rdg_service_rars2[("rdg/service/rars2")]:::res
    srn_res_rdg_service_rcs[("rdg/service/rcs")]:::res
    srn_res_rdg_service_tod[("rdg/service/tod")]:::res
    srn_res_rsp_service_lennon[("rsp/service/lennon")]:::res
    srn_res_rsp_service_signing[("rsp/service/signing")]:::res
  end
  srn_res_cloudflare_cron_darwin_poll -->|"cron: event#raw -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_door_open_gbr_darwin_ingest_poll
  srn_res_cloudflare_queue_rail_events ==>|"queue:pull: event#recorded -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_door_open_gbr_darwin_ingest_delays
  srn_svc_open_gbr_darwin_ingest ==>|"queue:push: event#recorded -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_res_cloudflare_queue_rail_events
  srn_svc_open_gbr_darwin_ingest -->|"https: ∅ -> void"| srn_res_national_rail_service_darwin
  srn_svc_open_gbr_gateway -->|"binding: board-query#raw -> void"| srn_door_open_gbr_darwin_ingest_board
  srn_svc_open_gbr_gateway -->|"binding: query#raw -> void"| srn_door_open_gbr_journey_search
  srn_svc_open_gbr_gateway -->|"binding: mandate#verified -> void · trust:secret:open-gbr-gateway/SESSION_SIGNING_KEY"| srn_door_open_gbr_tis_issue
  srn_svc_open_gbr_tis -->|"https: settlement#reserved -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rdg_service_rars2
  srn_svc_open_gbr_tis -->|"https: ticket#quoted -> void · trust:secret:open-gbr-gateway/SESSION_SIGNING_KEY"| srn_res_rdg_service_rcs
  srn_svc_open_gbr_tis -->|"https: ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rdg_service_tod
  srn_svc_open_gbr_tis -->|"https: settlement#reserved, ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rsp_service_lennon
  srn_svc_open_gbr_tis -->|"https: ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rsp_service_signing
  srn_svc_open_gbr_web -->|"binding: query#raw -> query#raw"| srn_door_open_gbr_gateway_api
```

### Live Pragma 2.0 Inspection (`bunx pragma inspect`)

Inspect any service (`open-gbr-tis`, `open-gbr-gateway`, `open-gbr-journey`, `open-gbr-darwin-ingest`, `open-gbr-web`) in <= 10 lines:

```text
$ bunx pragma inspect open-gbr-tis
service open-gbr-tis (apps/tis/pragma.ts:19)
archetype FinancialWorker · tenant OrgTenant
owns objects=[RailTicket, TisSettlement] dos=[TisLedger:us]
keys [TIS_ATTESTATION_KEY:signing] · vendors [none]
doors issue(binding callers=open-gbr-gateway money), delayRepay(binding callers=open-gbr-gateway, open-gbr-darwin-ingest money)
clients rars2->srn:res:rdg/service/rars2[https], rcs->srn:res:rdg/service/rcs[https], tod->srn:res:rdg/service/tod[https], rspSigning->srn:res:rsp/service/signing[https], lennonExport->srn:res:rsp/service/lennon[https]
```

### Live Adversarial Threat Simulation (`bun run threat-sim`)

Every scenario proves **both** that the hardened defence blocks the red-team attack **and** that a deliberate buggy mutant is caught and shrunk (zero security theater):

```text
$ bun run threat-sim
Open GBR Adversarial Threat Simulation Scorecard
================================================
ID                           | Attack  | Mutant | DST Seeds | Layer
-----------------------------+---------+--------+-----------+----------------------------------------
S1-rsps3001-barcode-tamper   | BLOCKED | KILLED |         - | WebCrypto ECDSA P-256 + RSPS3001
S2-rars2-seat-oversell       | BLOCKED | KILLED |     1,000 | Hera DST (1,000 seeds)
S3-delay-repay-double-drain  | BLOCKED | KILLED |     1,000 | Hera DST (1,000 seeds)
S4-mandate-spend-cap-escape  | BLOCKED | KILLED |         - | Mandate WebCrypto + Pragma 2.0
S5-float-salami-penny-drift  | BLOCKED | KILLED |         - | ast-grep + LENNON Zero-Sum
S6-pragma-boundary-erosion   | BLOCKED | KILLED |         - | Pragma 2.0 (/arch + /finance)
S7-scorecard-integrity-gate  | BLOCKED | KILLED |         - | Browser-Safe Core + Scorecard Gate
-----------------------------+---------+--------+-----------+----------------------------------------
RESULT: 7/7 attacks blocked · 7/7 negative mutants killed · 1,000 DST seeds [cli-live]
```

Pass `--json` for machine-readable output (`bun run threat-sim --json`), or run the standalone 1,000-seed `HeraDst` suite directly (`bun test packages/rail-twins/test/rars2-twin.test.ts`).

---

## Quick Start & CLI Guide

Requires [Bun](https://bun.sh) (`>= 1.4`) and [`ast-grep`](https://ast-grep.github.io) (for `bun run ci`). Zero Cloudflare account and zero Rail Data Marketplace keys are required to run locally.

```bash
bun install --frozen-lockfile
bun run ci                    # scrub, tsc, oxlint, ast-grep, pragma lint --strict, 90 unit/DST tests, 7/7 threat-sim
bun run dev                   # starts apps/journey locally on http://localhost:8788 (seed pack, zero keys)
bun run --cwd apps/web dev    # starts apps/web (TanStack Start + Tailwind v4 passenger UI & browser DST lab)
bun run graph                 # renders live Mermaid architecture graph from pragma.ts
bunx pragma inspect open-gbr-tis
bun run threat-sim            # runs 7/7 adversarial scenarios + 7/7 negative mutants + 1,000 DST seeds
```

### Try the Local Journey & Split-Ticket API (`bun run dev`)

With `bun run dev` listening on `http://localhost:8788`:

```bash
# 1. Station search by name or CRS code
curl "http://localhost:8788/v1/stations?q=Cardiff"

# 2. RSPS5045 fares + exact 5p-floor Railcard discount (e.g. 16-25 Railcard YNG)
curl "http://localhost:8788/v1/fares?from=PAD&to=CDF&date=2027-01-12&railcard=YNG&departAt=09:00"
# -> Super Off-Peak Single discounted from £60.20 (6020p) to £40.05 (4005p), £12.00 morning floor checked

# 3. Journey search + Routeing Guide + £0-fee NRCoT Condition 19 split-ticketing
curl "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=2"
# -> 08:18 PAD -> 10:12 CDF: through £149.50 vs split at SWI £129.10 (saves £20.40, £0.00 booking fee)

curl "http://localhost:8788/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&limit=1"
# -> 08:30 KGX -> 11:11 DHM: through £199.90 vs split at YRK £193.90 (saves £6.00, £0.00 booking fee)
```

---

## HTTP Routes, MCP Server & eTicket Fulfilment

### Public Gateway & Worker Routes

`open-gbr-gateway` (`apps/gateway`) routes every external call through Hera typed schemas and service bindings (`JOURNEY`, `DARWIN`, `TIS`) with zero direct vendor credentials or owned state:

| Method & Path | Upstream Binding | Purpose |
|---|---|---|
| `GET /healthz` | Self (`gateway`, `journey`, `darwin-ingest`, `tis`) | Service & binding health status |
| `GET /v1/stations?q=<text>[&limit=1-20]` | `open-gbr-journey` (`JourneyEntrypoint`) | Station search by CRS code, name, or alias |
| `GET /v1/fares?from=<CRS>&to=<CRS>&date=<YYYY-MM-DD>[&railcard=YNG\|TSU\|2TR\|NEW\|SRN\|FAM&departAt=HH:MM]` | `open-gbr-journey` | RSPS5045 fares + Railcard discount & £12.00 morning minimum evaluation |
| `GET /v1/journeys/search?from=<CRS>&to=<CRS>&date=<YYYY-MM-DD>[&departAfter=HH:MM&limit=1-20&railcard=...]` | `open-gbr-journey` | Timetable planner, 2-char restrictions, Routeing Guide, and £0-fee Condition 19 split-ticketing |
| `GET /v1/stations/:crs/departures[?to=<CRS>&rows=1-20]` | `open-gbr-darwin-ingest` (`DarwinEntrypoint`) | Live National Rail Darwin `LDBWS` board (or offline `PAD` fixture when `RDM_DARWIN_API_KEY` is unset) |
| `GET /v1/stations/:crs/delay-repay?fare_pence=<int>[&to=<CRS>&rows=1-20&ticket=single\|return&scheme=dr15\|dr30]` | `open-gbr-darwin-ingest` | Exact integer-pence DR15 / DR30 compensation preview against live delays |
| `POST /v1/tickets/issue` | `verifyMandate` → `open-gbr-tis` (`TisEntrypoint`) | Cryptographic `@sibylline-labs/mandate` checkout (`rail:ticket_issue` scope with `crs_route` & `max_pence`); fails closed `403` before touching `TIS`, then emits a watermarked `ZZ` RSPS3001 eTicket + Delay Repay status |
| `POST /mcp` & `DELETE /mcp` | `JOURNEY`, `DARWIN`, `TIS` | Streamable HTTP MCP server (`2025-03-26`) for AI agents |

### Streamable HTTP MCP Server (`/mcp` — 5 Tools + Mandate)

Connect any Streamable HTTP MCP client to `POST /mcp` (protocol version `2025-03-26`). All five tools enforce Effect `Schema` validation and exact integer pence:

| MCP Tool | Inputs | Behaviour |
|---|---|---|
| `rail_search_split_tickets` | `from`, `to`, `throughOnly?` | Finds the cheapest NRCoT Condition 19 £0-fee split-ticket itinerary |
| `rail_live_departures` | `crs`, `to?`, `rows?` (`1–20`) | Queries live or fixture Darwin departures via the `DARWIN` service binding |
| `rail_book_with_mandate` | `from`, `to`, `farePence?`, `couponType?`, `scheme?`, `mandate` | Verifies a WebAuthn ES256 `@sibylline-labs/mandate` proof (`crs_route` + `max_pence`, offline `mandate-proof@1` or HTTP Edge PoP headers); fails closed `403` before `open-gbr-tis` on invalid, expired, wrong-route, or over-budget proofs |
| `rail_inspect_eticket` | `utn` (11-char), `payload?` | Decodes and reports `IssuingSystemID` and `TEST / UNACCREDITED ISSUER` watermark status |
| `rail_check_delay_repay` | `crs`, `farePence`, `to?`, `rows?`, `ticket?`, `scheme?` | Evaluates DR15 / DR30 refunds in exact integer pence against live departures |

### Barcode eTickets & Multi-Format Fulfilment (`RSPS3001` & `RSPS3030`)

Implemented as pure zero-Node ES2023 + WebCrypto modules in `packages/rail-core/src/{rsps3001,aztec,rsps3030}.ts` and exposed through `apps/tis` (`TisEntrypoint.fulfilEticket` / `verifyEticket`):

* **`RSPS3001` v03-00 Type 06:** 15-char header + 218-char Base26-encoded 128-byte RSA-1024 PKCS#1 v1.5 signature over a 108-byte MSB-first bitfield and 8-byte SHA-256 seal (`233` chars total), Appendix C 42-bit Base-30 UTN, and Appendix E DEC 6-bit codec.
* **Pluggable `RspSigningPort`:** Backed by `RspTestSigner` (`IssuingSystemID = "ZZ"`). Any live TOC issuer ID fails closed at both sign and verify time.
* **`RSPS3030` v05-02 Fulfilment:** One sealed 233-char barcode rendered identically across ISO/IEC 24778 full Aztec SVG, pure zero-dependency PDF 1.4 (Appendix B non-live pink/magenta styling + `SPECIMEN` banner), and Apple Wallet `.pkpass` ZIP archive (`PKBarcodeFormatAztec` + WebCrypto SHA-1 `manifest.json`). Every test artefact carries `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`.

### Passenger Web App (`apps/web`)

Run `bun run --cwd apps/web dev` to explore the TanStack Start + Tailwind v4 frontend (`open-gbr-web`, `Bff` archetype):

* **Split-ticket search** across 5 UK corridors (including the £299 Cardiff Central `CDF` ↔ London Paddington `PAD` Anytime Return hero vs £0-fee Condition 19 splits) with Railcard minimum-fare evaluation.
* **Live Darwin departure board** with automatic Delay Repay calculation.
* **Interactive RSPS3001 Aztec Inspector** with live class-escalation & live-TOC forgery tamper toggles.
* **Zero-Node Browser Threat Sim & DST Seed Lab** executing real `HeraDst.run` and `@sibylline-labs/pragma/browser` client-side.
* **Live Pragma 2.0 Architecture Graph** with interactive boundary-breaking mutation toggles.
* **WCAG 2.2 AA & Cymraeg (`cy-GB`)** bilingual toggle (`axe-core` 0 violations) and offline PWA ticket wallet (`sw.js`, `manifest.webmanifest`, `offline.html`).

---

## Plug In Live National Rail Data in 2 Minutes (`RDM_DARWIN_API_KEY`)

Without any API key, `open-gbr-darwin-ingest` serves an offline fixture board for London Paddington (`PAD`) covering on-time, 15/30/60/120-minute Delay Repay bands, unestimated delays, and cancellations (and returns `404` for other stations). To switch to **live GB departures** across every station:

1. Create a free [OGL v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) developer account at **[Rail Data Marketplace (`raildata.org.uk`)](https://raildata.org.uk/)**.
2. Subscribe to **Live Departure Board (`LDBWS` JSON)** (National Rail Darwin Open Data) and copy your consumer API key (`x-apikey`).
3. **Local Cloudflare Worker dev (`cf dev`):** create a gitignored `apps/darwin-ingest/.dev.vars` file:
   ```dotenv
   RDM_DARWIN_API_KEY=your-rdm-darwin-api-key
   ```
4. **Deployed Cloudflare Worker (GA `cf` CLI, zero `wrangler`):** save the key in a local non-tracked file and upload it as a Worker secret:
   ```bash
   bunx cf workers secrets update RDM_DARWIN_API_KEY \
     --worker open-gbr-darwin-ingest \
     --text:file ./rdm-darwin-key.txt
   ```
5. Check `GET /healthz` on `open-gbr-darwin-ingest` (`"darwinConfigured": true`). Live boards cache per isolate for 30 seconds, and the 5-minute cron trigger (`*/5 * * * *`) polls `PAD`, `KGX`, `EUS`, `WAT`, and `EDB`, publishing `srn:obj:darwin/event#recorded` onto Cloudflare Queue `rail-events` (`rail-events-dlq` dead-letter queue).

---

## Core Platform Documentation

New to the stack? Start here before opening your first PR:

* **Hera SDK (Effect v4 LTS runtime for Workers, DOs & DST):** [Overview](https://docs.sibylline.group/hera/) · [Quickstart](https://docs.sibylline.group/hera/quickstart/) · [Workers, Routes & RPC](https://docs.sibylline.group/hera/workers-routes-and-rpc/) · [SQLite DOs & Outbox](https://docs.sibylline.group/hera/durable-objects-and-outbox/) · [Deterministic Testing (DST)](https://docs.sibylline.group/hera/testing/) · [Errors & Logging](https://docs.sibylline.group/hera/errors-and-logging/) · [GitHub (`sibylline-labs/hera`)](https://github.com/sibylline-labs/hera)
* **Pragma 2.0 (typed `pragma.ts` architecture & financial gates):** [Overview](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Authoring Reference](https://docs.sibylline.group/pragma/pragmas/) · [Gates, Posture & Pins](https://docs.sibylline.group/pragma/boundaries/) · [Graph & Dash](https://docs.sibylline.group/pragma/graph-and-dash/) · [CLI & Errors](https://docs.sibylline.group/pragma/cli-and-errors/) · [GitHub (`sibylline-labs/pragma`)](https://github.com/sibylline-labs/pragma)
* **Mandate (passkey-signed cryptographic spend authority):** [Overview](https://docs.sibylline.group/mandate/) · [Quickstart & CLI](https://docs.sibylline.group/mandate/quickstart/) · [Passkey & Edge PoP Playground](https://docs.sibylline.group/mandate/playground/) · [Executor & MCP Middleware](https://docs.sibylline.group/mandate/executor-and-mcp/) · [HTTP Edge PoP](https://docs.sibylline.group/mandate/http-edge/) · [Scopes & `narrows()` Lattice](https://docs.sibylline.group/mandate/narrows-lattice/) · [GitHub (`sibylline-labs/mandate`)](https://github.com/sibylline-labs/mandate)

---

## Join the Disgruntled Taxpayers

Rail engineers, fares nerds, OpenRailData veterans, accessibility advocates, Welsh translators, and curious builders are all welcome.

* Read **[`NOTICE.md`](NOTICE.md)** for the honest scope of `DFTO 069/25` and the Six Real Walls.
* Read **[`CONTRIBUTING.md`](CONTRIBUTING.md)** for the full Hera & Pragma 2.0 onboarding walkthrough, 2-minute RDM setup, and **Good First Issues**.
* Browse or open an issue at **[github.com/sibylline-labs/open-gbr/issues](https://github.com/sibylline-labs/open-gbr/issues)**.

## License

MIT — see [`LICENSE`](LICENSE).
