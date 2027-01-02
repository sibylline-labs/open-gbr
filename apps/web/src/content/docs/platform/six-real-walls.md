---
title: Six Real Walls
description: Examine the honest scope of DFTO 069/25, why Open GBR test tickets do not open station barriers today, and the exact accreditation milestones to go live.
pillar: Platform & Evaluation
tier: security-platform
---

Open GBR is an independent, MIT-licensed reference implementation published by Sibylline Labs. It is **not** affiliated with the Department for Transport (DfT), DfT Operator Limited (DFTO), Great British Railways (GBR), National Rail, or Rail Delivery Group (RDG) / Rail Settlement Plan (RSP).

Every `RSPS3001` Type 06 Aztec barcode issued by Open GBR is signed with ephemeral or deterministic test keys (`IssuingSystemID = "ZZ"`) and watermarked **`TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`**. These tickets will **not** open station barriers.

## What `DFTO 069/25` Actually Procures

Public tender **`DFTO 069/25`** (Find a Tender notices `115137-2026` and `120045-2026`, maximum estimated value **£670m ex-VAT / £804m inc-VAT** across 5–10 years) bundles three elements: passenger channels, a cloud API gateway, and an accredited rail ticketing engine.

To be fair: a substantial slice of £804m covers 10 years of PCI card acquiring across billions in rail GMV, 24/7 passenger contact centres, and Passenger Assist operations. See our line-by-line primary-source breakdown on [`/cost-of-ownership`](/cost-of-ownership). Even after subtracting acquiring and call centres, hundreds of millions remain budgeted for software and middleware that open edge software can deliver for a tiny fraction of the price.

## The Six Real Walls to Monday-Morning Go-Live

Three walls are **commercial and accreditation gates**; three are **genuine UK rail engineering problems** that Open GBR models openly:

| # | Wall | Nature | How Open GBR Handles It |
|---|---|---|---|
| **1** | **RDG TIS Accreditation & `RSPS3001` Signing Keys** | Commercial / regulatory gate | Station barriers (`CUBIC` / `Scheidt & Bachmann`) validate Type 06 barcodes against RSP production keys tied to an accredited 2-char `IssuingSystemID`. Open GBR ships the exact FOIA-public `RSPS3001` v03-00 & `RSPS3030` v05-02 codecs behind a pluggable `RspSigningPort`, enforcing `ZZ` and rejecting live TOC IDs fail-closed. |
| **2** | **`RARS2` Seat Quotas, `RCS` & `ToD` (`CTR`)** | Accredited industry API gate | Public Rail Data Marketplace feeds cover timetables, permanent fares, permitted routes, and Darwin — not live Advance seat quotas (`RARS2`), retailer permissions (`RCS`), or station TVM collection codes (`ToD`). `apps/tis/pragma.ts` declares strict external ports backed by fault-injected Rail Twins (`packages/rail-twins`) proven oversell-free across 1,000 DST seeds. |
| **3** | **`LENNON` Settlement & PCI Card Acquiring** | Clearing & financial compliance | Revenue clears across 14+ TOCs, devolved operators, and open-access operators via nightly `LENNON` files alongside PCI-DSS acquiring. `TisLedger` enforces integer `Pence`, Mandate spend caps, and balanced double-entry `LENNON` journals proven penny-exact across 1,000 crash/retry seeds. |
| **4** | **UK Fares & Routeing Guide (`RSPS5045`/`5047`)** | Genuine domain complexity | Map chains, shortest-route + 3 miles, easements, Maltese Cross London transfers, restriction codes, Railcard 5p-floor & £12.00 morning minimum rules, and Condition 14 splits live as pure, auditable zero-I/O Effect v4 functions in `packages/rail-core`. |
| **5** | **National Disruption Peak Scale** | Operational engineering | During a major West Coast Main Line failure, hundreds of thousands of passengers poll boards and claim Delay Repay simultaneously. Immutable R2 timetable snapshots, 30 s per-isolate Darwin caching, 3 s edge-cached live snapshots, queued `rail-events`, and sharded Durable Objects keep UK edge latency under 50 ms. |
| **6** | **GDS Standard, WCAG 2.2 AA, Welsh & Tunnels** | Craft & legal obligations | `apps/web` ships an offline PWA Service Worker (`sw.js`), Apple Wallet `.pkpass` for zero-signal barriers, automated WCAG 2.2 AA (`axe-core` 0 violations across all 3 skins and 3 viewports in CI), and bilingual `en-GB`/`cy-GB` support. |

## Milestones to Open Euston's Barriers

| Milestone | Path | Typical Time & Cost |
|---|---|---|
| **Live UK train data** | Free OGL v3.0 consumer key from [Rail Data Marketplace](https://raildata.org.uk/) | **2 minutes · £0** |
| **Barrier-opening tickets via partner** | Connect `apps/tis` ports to an already-accredited TIS API partner | **Weeks · £0 accreditation** |
| **Full direct RDG + RSP accreditation** | Independent TIS accreditation, live `RARS2` / `RSP` / `LENNON` access | **~£75k–£85k** (0.01% of £804m) · earns **4.5%** statutory rail commission |

## Take Action: Write to Your MP & Sign the Open Letter

Want Parliament and the Department for Transport to unbundle `DFTO 069/25`, mandate open-source public rail software, and modernise RDG/RSP accreditation? Use [`/open-letter`](/open-letter) to look up your sitting UK MP by postcode, send a constituent letter citing these receipts, and add your verified name to the public open letter.
