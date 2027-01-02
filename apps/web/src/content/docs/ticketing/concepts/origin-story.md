---
title: Origin Story
description: Why Britain's 1990s rail fares, split-ticketing, and eTicket fulfilment belong in pure, auditable integer-pence code instead of opaque £804m vendor middleware.
pillar: Fares & Ticketing
tier: origin-story
---

When DfT Operator Limited published tender `DFTO 069/25` with an estimated maximum ceiling of £670m ex-VAT (£804m inc-VAT) to replace 14 train-operator websites with one retail stack, the instinctive industry defence was predictable: *"UK rail fares are uniquely hard — Routeing Guide easements, Railcard morning minimums, Condition 14 split-ticketing, RSPS3001 barcodes, and LENNON settlement justify enterprise-scale bespoke software."*

Britain's rail fares genuinely **are** baroque. Privatisation in the 1990s left a combinatorial web of `RSPS5045` fare clusters, `RSPS5047` map chains (`M1+M2`), negative and positive easements, London `+` Maltese Cross transfers, 2-character restriction codes, Railcard 5p-floor rounding, and the famous 16-25 Railcard £12.00 morning minimum that vanishes in July and August.

## Why Traditional Workarounds Fail

The conventional industry response embeds those rules inside proprietary, closed-source middleware sold per-operator under decade-long managed contracts. That creates three structural failures:

1. **Floating-point and rounding opacity** — When fare calculations and settlement splits are scattered across mutable service layers using floating-point pounds, fractional pennies silently leak across millions of tickets.
2. **Perverse split-ticket incentives** — Passengers overpay on through-fares or pay third-party retailers a cut of their own NRCoT Condition 14 savings because the official channel refuses to run a split search.
3. **Unverifiable financial boundaries** — When web frontends, fare search, and ticketing settlement share a monolith or database, a single bug in search or an AI checkout flow can oversell seats or double-pay Delay Repay.

## The Structural Design Choice

Open GBR pulls every domain rule into **pure, zero-I/O Effect v4 functions** (`packages/rail-core`) backed by branded integer minor units (`Pence`), then isolates money settlement inside one `FinancialWorker` (`open-gbr-tis`) guarded by Pragma 2.0 and passkey-signed Mandates:

- **Fares and splits are pure math:** `findFares`, `evaluateRailcardDiscount`, and `optimizeJourneySplit` take immutable `RSPS5045`/`5046`/`5047` data and return deterministic `Pence` values with explicit exclusion reasons. The exact same code runs in `open-gbr-journey`, unit tests, and the browser proof labs.
- **Barcodes are pure codecs:** Because `RSPS3001` v03-00 and `RSPS3030` v05-02 are public under FOIA, the 233-character binary encoder, ISO/IEC 24778 Aztec SVG generator, PDF 1.4 writer, Apple Wallet `.pkpass` packager, and Google Wallet builder have zero Node or vendor dependencies.
- **Money moves through one audited door:** `open-gbr-journey` can never touch `TisLedger`, and `open-gbr-tis` refuses every ticket issue or Delay Repay payout without a verified Mandate and idempotent reconcile key.

This design does not pretend accreditation disappears — see [Six Real Walls](/docs/platform/six-real-walls) for the honest commercial path to station barriers. It proves the software itself is clean, small, auditable, and MIT-licensed.
