---
title: RSPS3001 & RSPS3030
description: Technical specification of Open GBR's zero-dependency RSPS3001 v03-00 Type 06 Aztec barcode codec and RSPS3030 v05-02 multi-format fulfilment across SVG, PDF 1.4, Apple Wallet, and Google Wallet.
pillar: Fares & Ticketing
tier: reference
---

All barcode encoding, decoding, cryptographic verification, and multi-format ticket rendering live in pure zero-Node ES2023 + WebCrypto modules under `packages/rail-core/src/{rsps3001,aztec,rsps3030}.ts` and are exposed via `open-gbr-tis` (`TisEntrypoint.fulfilEticket` and `TisEntrypoint.verifyEticket`).

## `RSPS3001` v03-00 Type 06 Binary Layout

Every sealed barcode is an exact **233-character** uppercase alphanumeric string:

| Segment | Length | Encoding & Contents |
|---|---|---|
| **Header** | `15` chars | Format identifier (`06`), 2-character `IssuingSystemID` (strictly `ZZ` in Open GBR), 11-character Appendix C 42-bit Base-30 Unique Ticket Number (`ZZ` + 9-char Base-30 sequence), and version marker. |
| **Signed payload** | `218` chars | Base26-encoded 128-byte RSA-1024 PKCS#1 v1.5 signature block wrapping a 108-byte MSB-first bitfield (origin/destination NLC, travel date, real `Europe/London` purchase date/time, fare in integer pence, class, `adult`/`child` passenger type, `single`/`outward`/`return`/`season` coupon type, ticket code, restriction, Appendix E DEC 6-bit text fields) plus an 8-byte SHA-256 integrity seal. |

### Per-Passenger & Open-Return Coupons (RSPS3001 §2.6.4 & RSPS3030 §3.8)

- Each passenger in a multi-passenger purchase receives their own individual `ADULT` or `CHILD` eTicket with a distinct UTN (`passengerIndex` disambiguates same-fare passengers issued under one Mandate).
- Open returns (`couponType: "return"`) sign two Type 06 barcodes sharing one UTN: an outward coupon (`couponType: "outward"`, UBI `UTN+O`, `OUT: FROM – TO`) and a return coupon (`couponType: "return"`, UBI `UTN+R`, `RET: TO – FROM` with swapped origin and destination). Delay Repay, refunds, exchanges, and LENNON settlement still key on the shared UTN so each journey is paid at most once.

### `RspSigningPort` & Fail-Closed Issuer Enforcement

- Production signing is abstracted behind `RspSigningPort` (`apps/tis/pragma.ts` client `rspSigning -> srn:res:rsp/service/signing`).
- The built-in `RspTestSigner` binds exclusively to `IssuingSystemID = "ZZ"`.
- Passing any live train-operator 2-character issuer ID fails closed at both sign and verify time.

## `RSPS3030` v05-02 Fulfilment Formats

`buildRsps3030DisplayModel()` selects layout format **`D01`** (single/walk-up), **`D10`** (Advance/itinerary), or **`D11`** (split/multi-leg) and feeds identical fields and specimen colours to all five outputs from one sealed 233-character barcode:

| Output Surface | Implementation Details |
|---|---|
| **ISO/IEC 24778 Aztec SVG** | Pure TypeScript full Aztec symbol generator with exact quiet zone and error-correction codeword layout. |
| **Web Wallet (`/tickets`, `/proofs`)** | Offline-cached PWA display with Service Worker (`sw.js`) and local browser/vault sync. |
| **PDF 1.4 Document** | Pure zero-dependency PDF 1.4 byte writer featuring Appendix B non-live pink/magenta styling and `SPECIMEN` banner. |
| **Apple Wallet `.pkpass`** | Pure ZIP archive with `PKBarcodeFormatAztec`, `pass.json`, and WebCrypto SHA-1 `manifest.json`. |
| **Google Wallet Pass** | `buildRsps3030GoogleWalletPass()` emits `transitClass` and `transitObject` implementing RSPS3030 §5 and choosing among the three §5.2 itinerary methods; optionally signed into `https://pay.google.com/gp/v/save/<jwt>` when `GOOGLE_WALLET_ISSUER_ID` and `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY` are configured on `open-gbr-gateway`. |

Every generated test artefact embeds the mandatory banner:

```text
TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL
```
