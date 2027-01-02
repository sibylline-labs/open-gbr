---
title: Fares & Ticketing
description: Price journeys across all 2,632 GB stations with £0-fee Condition 14 split-ticketing, issue RSPS3001/RSPS3030 test eTickets, and settle verified Delay Repay claims in exact integer pence.
pillar: Fares & Ticketing
tier: overview
---

Open GBR separates UK rail pricing from settlement across two dedicated Workers: `open-gbr-journey` computes timetables, `RSPS5045` fares, Railcard discounts, and NRCoT Condition 14 splits with zero ledger access, while `open-gbr-tis` owns integer-pence `TisLedger` settlement, `RSPS3001`/`RSPS3030` barcode fulfilment, and idempotent Delay Repay payouts.

- **Exact integer pence (`Pence`)** — Branded minor-unit integer arithmetic enforced statically by `ast-grep` and `@sibylline-labs/pragma/finance`; zero floating-point rounding drift across fares, discounts, or settlements.
- **£0-fee Condition 14 split-ticketing** — Evaluates permitted routes (`RSPS5047`), 2-character restriction codes, and Railcard minimum-fare rules across every calling point without charging a booking fee or split commission.
- **FOIA-spec `RSPS3001` & `RSPS3030` fulfilment** — Encodes one sealed 233-character Type 06 Aztec barcode identically across SVG, zero-dependency PDF 1.4, Apple Wallet `.pkpass`, and Google Wallet passes, watermarked `ZZ` (`NOT VALID FOR TRAVEL`).
- **Darwin-verified Delay Repay** — Calculates DR15 and DR30 payouts from live arrival delays rather than caller-supplied minutes, guarded by passkey-signed Mandates and single-payout ledger keys.

```mermaid
flowchart LR
  Query["Station / Journey Query"] --> Journey["open-gbr-journey (RSPS5045/46/47)"]
  Journey --> Split["£0-Fee Condition 14 Split + Railcards"]
  Split --> Mandate["Passkey Mandate (rail:ticket_issue)"]
  Mandate --> Tis["open-gbr-tis (TisLedger + RSPS3001/3030)"]
  Tis --> Wallet["Aztec SVG · PDF 1.4 · .pkpass · Google Wallet"]
```

## Where to Start

:::cards
- [Ticketing Quickstart](/docs/ticketing/quickstart) — Boot `open-gbr-journey` locally and price a Paddington to Cardiff split ticket with a 16-25 Railcard in 60 seconds.
- [Origin Story](/docs/ticketing/concepts/origin-story) — Why Britain's 1990s fare rules belong in pure, auditable zero-I/O code rather than opaque vendor middleware.
- [Split-Ticket Pricing Guide](/docs/guides/split-ticket-pricing) — Query multi-passenger journeys, inspect restriction codes, and interpret Railcard exclusions.
- [Journey & Fares API Reference](/docs/ticketing/reference/journey-fares-api) — Complete endpoint paths, query parameters, response fields, and Delay Repay contracts.
:::
