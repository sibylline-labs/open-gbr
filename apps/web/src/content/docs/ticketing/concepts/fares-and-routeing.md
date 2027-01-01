---
title: Fares & Routeing
description: How Open GBR models RSPS5045 fares, RSPS5047 Routeing Guide map chains, 2-character restriction codes, Railcard rules, and integer-pence settlement conservation.
pillar: Fares & Ticketing
tier: concept
---

All UK fare and routeing evaluation in Open GBR lives inside `packages/rail-core` as pure, zero-I/O TypeScript functions operating strictly on branded integer `Pence`.

## Branded Integer `Pence` Invariant

Floating-point pounds (`0.1 + 0.2 !== 0.3`) are forbidden across fares, Railcard discounts, split savings, Delay Repay refunds, and `LENNON` clearing lines:

- Every monetary quantity enters via `mintPence(n)` or `pence(n)` and is carried as a branded `Pence` integer.
- `ast-grep` rules (`rules/`) and `@sibylline-labs/pragma/finance` reject unguarded floating-point money arithmetic in CI.
- Threat-sim scenario `S5` (`Penny-rounding salami drift`) proves that a floating-point GBP mutant leaks £13.75 (`1,375p`) across 1,000 settlements while the hardened `Pence` ledger conserves every penny (`debit === credit`).

## NRCoT Condition 19 Split-Ticket Solver

Under Condition 19 of the National Rail Conditions of Travel, a passenger may combine two or more tickets for one journey provided the train calls at every station where tickets change (with specific Season/Zonal exceptions).

`optimizeJourneySplit()` evaluates each planned itinerary in three steps:

1. **Calling-point graph:** Extracts every scheduled calling station on the journey's legs.
2. **Routeing & restriction check:** Verifies each candidate leg against `RSPS5047` permitted routes (including `matchedMaps`, `crossLondonTransfer`, and `malteseCrossRequired`) and evaluates the ticket's 2-character restriction code against the actual departure time (`validForDeparture`).
3. **Minimum-cost dynamic programming:** Finds the lowest-cost valid combination in `Pence` after applying any presented Railcards, compares it against the cheapest valid through-fare, and reports `savingsPence` with `bookingFeePence: 0`.

## Railcard Discount & Exclusion Receipts

Rather than silently dropping an ineligible Railcard, every priced option returns:

- `undiscountedPartyTotalPence` — the exact total for the same party without a Railcard (rendered struck-through in the UI when discounted).
- `railcardApplied` — boolean indicating whether the Railcard reduced the fare.
- `railcardExclusion` — plain-English explanation when a presented Railcard took nothing off (for example, `2TR` before `09:30` on a weekday, or `TSU` on a walk-up First Class fare), else `null`.

Discount calculation applies the statutory UK rail 5p-floor rounding rule and evaluates morning minimum fares (`£12.00` for `YNG`/`TSU`, `£13.00` for `NEW`) alongside the July–August exemption for `YNG`.

## Related Reference

- Full HTTP routes and query parameters: [Journey & Fares API](/docs/ticketing/reference/journey-fares-api).
- Barcode encoding and wallet fulfilment: [RSPS3001 & RSPS3030](/docs/ticketing/reference/rsps-barcodes).
