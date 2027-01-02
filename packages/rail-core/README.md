# `@open-gbr/rail-core`

Pure UK rail domain code: no I/O, no clock, no randomness, money only as integer pence (`Pence`). It is built on [Hera](https://docs.sibylline.group/hera/) core (Effect v4 LTS) and checked by [Pragma 2.0](https://docs.sibylline.group/pragma/).

## Policy grounding (`src/policy/`)

`evaluatePolicy(query, context)` answers a passenger question with citations, or abstains with a `HumanEscalationPacket`. Clause summaries paraphrase the [National Rail Conditions of Travel](https://www.nationalrail.co.uk/nrcot/) (30 July 2026 edition); Delay Repay bands and Railcard terms are cited as operator and Railcard terms, not as Conditions. It is built on [Hera](https://docs.sibylline.group/hera/) and checked by [Pragma 2.0](https://docs.sibylline.group/pragma/).

## Feed files

`buildRailDataset(feeds)` takes whole feed files as text and returns a `RailDataset`. `planJourneys`, `findFares`, `searchStations`, `tripsOn`, and `optimizeJourneySplit` read from it.

| Feed | Files read | Specification |
|---|---|---|
| Timetable | `.MCA` (CIF schedules & `AA` join/divide associations), `.MSN` (station names), `.ALF` (additional fixed links) | RSPS5046 P-04-02 |
| Fares | `.FFL` `.NFO` (non-derivable fare overrides) `.LOC` `.FSC` `.TTY` `.RTE` `.RST` `.RLC` `.RCM` `.DIS` | RSPS5045 P-02-04 |
| Routeing Guide | `.RGS` `.RGL` `.RGR` `.RGF` | RSPS5047 P-02-04 |

The specifications are on the [RSP public documentation page](https://www.rspaccreditation.org/publicDocumentation.php). The files come from the Rail Data Marketplace.

A record that does not match its layout fails with a `FeedParseError` naming the file, line and field. Files must be full refreshes: update records, and files shorter than their declared record count, are refused.

## Evaluators

All evaluators are pure zero-I/O Effect v4 `Hera.fn` operations using exact integer pence (`Pence`) with zero floating-point currency arithmetic:

- **2-character restriction codes (`evaluateRestriction`):** Evaluates RSPS5045 `.RST` (`RD`/`RH`/`HD`/`TR`/`TD`) outward/return time windows, departure/arrival/via station targeting and station exceptions, year-wrapping date bands, weekend & UK bank-holiday lifting, and `minimumFareOnly` rules; fails closed on unknown or unverified codes.
- **Railcard discounts & minimum fares (`evaluateRailcardDiscount`):** Evaluates 16-25 (`YNG`), 26-30 (`TSU`), Two Together (`2TR`), Network (`NEW`), Senior (`SRN`), and Family & Friends (`FAM`) using RSPS7001 exact integer 5p-floor math, including the £12.00 morning minimum before 10:00 Mon–Fri with July/August exemption on 16-25 (and non-exemption on 26-30), weekend/bank-holiday/Advance exemptions, and `.RLC`/`.RCM`/`.DIS`/`.RST RR` feed overrides.
- **National Routeing Guide (`evaluatePermittedRoute`):** Checks direct trains, shortest route + 3.00 miles (`300` integer hundredths of a mile), `.RGS`/`.RGR`/`.RGL` ordered map chains without doubleback, London (`LO` / `G01`) split chains + Maltese Cross (`+`) cross-London transfer validation, and `.RGF` positive/negative easements.
- **NRCoT Condition 14 split-ticket optimizer (`findCheapestCondition14Split`, `optimizeJourneySplit`):** Splits only at scheduled public calling points (strictly excluding non-stop pass-through and pick-up/set-down-only stations), validates restrictions, Railcards, and permitted routes per segment, and returns exact `throughPence`, `splitPence`, `savingsPence`, and `bookingFeePence: 0` in `Pence`.

## Barcodes & Fulfilment (`RSPS3001` v03-00 & `RSPS3030` v05-02)

Pure zero-Node ES2023 + WebCrypto implementations verified against the FOIA-public `RSPS3001` v03-00 (26-Jun-2026) and `RSPS3030` v05-02 specifications:

- **Type 06 bit-packer, codecs & encoder/decoder (`rsps3001.ts`, `rsps3001-vectors.ts`):** Exact 108-byte MSB-first Type 06 bitfield packing + 8-byte MSB SHA-256 seal (`116` bytes cleartext -> `128`-byte RSA-1024 PKCS#1 v1.5 block), Appendix C 42-bit Base-30 UTN calculator, Appendix D little-endian Base26 codec (`218` uppercase chars + `15`-char header = `233`-char barcode), Appendix E DEC 6-bit codec, header-to-payload UTN/checksum/version binding check, and FOIA Appendix F.2 + Open GBR positive/negative golden vectors.
- **Pluggable `RspSigningPort` & `RspTestSigner`:** Pure `BigInt` RSA-1024 CRT signing and verification behind `RspSigningPort` (deterministic reference test keypair plus `RspTestSigner.createEphemeral()` via WebCrypto). `RspTestSigner` enforces `IssuingSystemID = "ZZ"` and rejects all live TOC issuer IDs.
- **ISO/IEC 24778 Full Aztec & SVG (`aztec.ts`):** Full-range Aztec 2D barcode encoder (`encodeAztecMatrix`, 7-layer 45×45 / 8-layer 49×49 with >=23% Reed-Solomon GF(256) error correction + GF(16) mode message), pixel-level syndrome verifier (`verifyAztecSymbolIntegrity`), and watermarked vector SVG renderer (`renderRsps3001AztecSvg`).
- **`RSPS3030` display model (`buildRsps3030DisplayModel`):** One pure function turns a ticket into the fields, literals and Appendix B colours of format `D01` (walk-up), `D10` (Advance, one reserved leg) or `D11` (Advance, two or more). The web ticket, the PDF, the `.pkpass` and the Google Wallet pass are all drawn from it.
- **`RSPS3030` PDF 1.4 & Apple Wallet `.pkpass` (`rsps3030.ts`):** Pure zero-dependency PDF 1.4 vector generator (`renderRsps3030Pdf`) with the 60 mm RSPS3030 §6 Header/Itinerary/Ticket Details/Contact Information blocks and working links, Appendix B non-live pink/magenta styling, `SPECIMEN` header overlay clear of the barcode, and `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL` watermark; plus Apple Wallet `.pkpass` ZIP archive builder & verifier (`buildRsps3030Pkpass`, `inspectRsps3030Pkpass`) with `PKBarcodeFormatAztec`, deterministic PNG assets, and WebCrypto SHA-1 `manifest.json`.
- **`RSPS3030` §5 Google Wallet pass (`buildRsps3030GoogleWalletPass`, `signGoogleWalletSaveJwt`):** Builds the `transitClass` and `transitObject` for formats `D01`, `D10` and `D11`, with itinerary methods A, B and C of §5.2. The signer makes an RS256 "Add to Google Wallet" link with WebCrypto, and refuses a pass that has no issuer id.

## Partitioned RDM Snapshots & Worker-Safe Loader

Full national `RSPS5045`/`RSPS5046` refreshes (~100 MB `.FFL` + ~50 MB `.NFO` + ~150 MB `.MCA`) do not fit monolithically inside a single 128 MiB Cloudflare Worker isolate. `packages/rail-core/src/snapshot.ts` builds and lazily queries deterministic JSON shards using pure zero-Node Effect v4 (`@sibylline-labs/hera/core`):

- **Builder (`buildPartitionedSnapshot`, `writeSnapshotToStore`):** Parses feeds through the exact same `RSPS5045`/`RSPS5046`/`RSPS5047` parsers, strips non-public CIF passing timing points, prunes non-composite `.NFO` duplicates (`COMPOSITE_INDICATOR = N`), indexes reversible `.FFL` flows into both origin and destination buckets, and writes `core.json`, `tt/<YYYY-MM>-d<0..6>.json` (+ `tt/open-d<0..6>.json`), and `fares/b-<000..NNN>.json` before atomically publishing `manifest.json` last.
- **Worker-safe lazy loader (`createSnapshotLoader`):** Zero I/O on construction, validates `manifest.json` with `effect/Schema`, verifies per-shard FNV-1a 64-bit checksums fail-closed (`SnapshotLoadError`, HTTP `503`), and maintains a bounded LRU shard cache (`maxCacheBytes = 24 MiB` default). Station search loads only `core.json`; `/v1/fares` loads only the 1–4 origin fare shards for `from`; `/v1/journeys/search` loads only `date`/`date - 1` timetable shards plus fare shards for planned calling stations.
- **Storage adapters (`r2SnapshotStore`, `kvSnapshotStore`, `memorySnapshotStore`):** Structural zero-Node adapters compatible with Cloudflare `R2Bucket` and `KVNamespace`. In `apps/journey`, binding `RDM_SNAPSHOT_R2` or `RDM_SNAPSHOT_KV` (with optional `RDM_SNAPSHOT_PREFIX`) activates live partitioned snapshots while keeping the zero-key seed pack as the default when unbound; a bound store with a missing or corrupt manifest fails closed (`503 application/problem+json`).

Example `apps/journey/cloudflare.config.ts` binding (configured via `cf`):

```ts
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-journey",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      RDM_SNAPSHOT_R2: bindings.r2({ name: "open-gbr-rdm-snapshots", jurisdiction: "us" }),
    },
  },
});
```

### Observed Snapshot Benchmark (`packages/rail-core/test/snapshot.test.ts`)

Measured on `Bun 1.5.0 (darwin/arm64)` over a synthetic 4.45 MB multi-corridor refresh (273 stations, 1,672 schedules × 12 passing points + 5 public stops, 12,025 `.FFL` flows, 36,101 fares, 6,000 raw `.NFO` rows → 3,000 composite kept, 128 origin fare shards):

| Metric | Observed | Cloudflare Worker Ceiling |
|---|---|---|
| `core.json` size | 52.0 KB | 25 MiB (KV) / 128 MiB isolate |
| Max timetable shard (`tt/*.json`) | 270.2 KB | 25 MiB (KV) |
| Max fare shard (`fares/b-*.json`) | 40.0 KB | 25 MiB (KV) |
| Shards loaded for 2-station journey + fares query | 2 timetable + 2 fare (of 164 total) | — |
| Cold query (`loadJourneyDataset` + `findFares` + `planJourneys`) | 56.3 ms | — |
| Warm cached query (`loadJourneyDataset` + `findFares` + `planJourneys`) | 8.7 ms | < 50 ms CPU target |
| Isolate LRU cache bytes after query | 648.7 KB | 128 MiB isolate memory |

## Seed pack

`seedFeeds()` returns a small set of feed files for three corridors, so everything runs with no Rail Data Marketplace account. It goes through the same parsers as a live feed.

## Great Britain Station Directory & Nationwide Multi-Hop Planner

To support searching **any** UK origin–destination pair cleanly without a Rail Data Marketplace subscription while preserving strict live-data precedence when configured, `packages/rail-core` ships two pure zero-I/O modules layered beneath live RDM snapshots and the exact 3-corridor timetable pack:

- **OGL v3.0 GB Station Directory (`packages/rail-core/src/stations/`):** Compact directory of all **2,632** active Great Britain National Rail CRS stations sourced from official UK Department for Transport NaPTAN (ATCO 910) & NPTG under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) (`crs`, `name`, `tiploc`, `lat`, `lon`, `region`, `regionName`, `tocCodes`, `isHub`, `londonGroup`, `aliases`, `changeMinutes`), with lazy-indexed `<5ms` CRS/prefix/hub/alias autocomplete (`searchGbStations`, `getGbStation`, `getTopUkHubs`, `lookupGbStation`, `autocompleteGbStations`).
- **Nationwide Multi-Hop UK Network Planner (`packages/rail-core/src/network/`):** Pure deterministic Dijkstra & corridor-coalescing planner over ~150+ UK hubs across ECML, WCML, GWML, MML, CrossCountry, Southern/Thameslink/Southeastern/SWR, Greater Anglia, c2c, Chiltern, ScotRail, Transport for Wales, TransPennine Express, Northern, and Merseyrail, plus cross-London Tube/walk fixed links (`+` Maltese Cross) and same-region-biased local access connectors. Computes distance-calibrated integer-pence (`Pence`) Standard & First Class × Advance/Off-Peak/Anytime/Return fare matrices, real `evaluateRailcardDiscount` (£12.00 morning minimum + July/August 16-25 exemption + 5p floor), multi-passenger totals (`adults`, `children`, `railcards`), and NRCoT Condition 14 split-ticket discovery (`bookingFeePence: 0`).
- **Honest `dataSource` provenance:** `apps/journey` badges every `/v1/stations`, `/v1/fares`, and `/v1/journeys/search` response with `"rdm-live-snapshot" | "exact-corridor-timetable" | "national-network-model"` so live RDM snapshots always win when bound (and still fail closed `503` if corrupt/missing), exact 3-corridor timetables win on seeded weekday corridors, and modelled nationwide routes are transparently labelled.

**Do not use it to plan a real journey.** It holds 18 weekday trains, trimmed to the corridor, walk-up fares (including intermediate corridor legs for Condition 14 split-ticketing), RSPS5045 restriction time bands and Railcard tables, and RSPS5047 corridor routeing maps and mileage links.

| Values | Source |
|---|---|
| Train times, operators, change times | National Rail Timetable tables 020, 065, 125 and 133, 13 December 2026 to 15 May 2027 |
| The Bristol departure of the 11:38 from Bath | GWR timetable CL, same period |
| Station TIPLOC and grid reference | [NaPTAN](https://naptan.api.dft.gov.uk/), Open Government Licence v3.0 |
| NLC codes, fares, ticket and restriction codes | Walk-up fares manuals for London and Cardiff, and the restrictions list, compiled by [railwaydata.co.uk](https://www.railwaydata.co.uk/fares/gbr/) and valid from spring 2025. Rail Settlement Plan is the original source of the fares data |

What is not from a published source:

- **Train UIDs** (`S00001` onwards), **flow IDs** and **route codes `999xx`** are made up. The sources do not give the real ones. `00000` is the real code for "any permitted".
- Where a timetable prints one time for a call, the seed uses it for both arrival and departure.
- Working times are set equal to public times.
- No trains run in the seed on 24 December to 3 January, 26 to 29 March, or 3 May, because the weekday timetable does not apply then.
- Seed restriction time bands (`TR`/`TD`), Railcard tables, corridor Routeing Guide map links, and intermediate split-leg fares are synthetic fixtures derived from published UK rail rules.
