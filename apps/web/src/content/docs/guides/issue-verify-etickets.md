---
title: Issue & Verify eTickets
description: Mint watermarked RSPS3001 Type 06 Aztec test eTickets behind a passkey Mandate, verify cryptographic seals fail-closed, and render PDF 1.4, Apple Wallet .pkpass, and Google Wallet passes.
pillar: Fares & Ticketing
tier: guide
---

Open GBR implements the FOIA-public **`RSPS3001` v03-00 (Type 06)** barcode specification and **`RSPS3030` v05-02** fulfilment standard in pure, zero-Node ES2023 + WebCrypto modules (`packages/rail-core`). One sealed 233-character barcode renders identically across web, SVG, PDF 1.4, Apple Wallet `.pkpass`, and Google Wallet passes, while refusing live operator impersonation fail-closed.

:::caution[Watermarked test artefacts — never valid for travel]
Every barcode signed by `RspTestSigner` enforces `IssuingSystemID = "ZZ"` and embeds `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`. Any attempt to sign or verify a live train-operator issuer ID fails closed immediately.
:::

:::steps
#### Step 1: Issue a test eTicket via `POST /v1/tickets/issue` (or `/api/tickets/issue`)

Ticket issuance is a money door on `open-gbr-tis`. The gateway verifies a WebAuthn passkey `@sibylline-labs/mandate` scoped to `rail:ticket_issue` (`crs_route` + `max_pence`) before touching `open-gbr-tis`:

```bash
curl -s -X POST https://opengbr.sibylline.group/api/tickets/issue \
  -H "content-type: application/json" \
  -H "accept: application/problem+json" \
  -d '{
    "from": "PAD",
    "to": "CDF",
    "date": "2027-01-12",
    "farePence": 12910,
    "couponType": "single",
    "scheme": "dr15"
  }'
```

Without a valid Mandate, the gateway fails closed with HTTP `403`:

```json title="Example output"
{
  "type": "https://opengbr.sibylline.group/errors/forbidden",
  "title": "Forbidden",
  "status": 403,
  "code": "forbidden",
  "detail": "Missing or invalid rail:ticket_issue Mandate proof"
}
```

With a valid Mandate (via `/checkout` passkey approval or `mandate` proof bundle), `open-gbr-tis` reserves capacity through `Rars2Port`, seals a 233-character `RSPS3001` Type 06 barcode (`ZZ` + 9-char Base-30 UTN), records a balanced `LENNON` double-entry journal in `TisLedger`, and returns the barcode alongside SVG, PDF 1.4, and Apple Wallet `.pkpass` artefacts.

#### Step 2: Verify and decode a 233-character barcode [agent]

Call `rail_inspect_eticket` over MCP (or tamper bits interactively on [`/proofs`](/proofs)) to verify the RSA-1024 PKCS#1 v1.5 signature, SHA-256 seal, UTN match, and `ZZ` issuer guard:

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 4,
    "method": "tools/call",
    "params": {
      "name": "rail_inspect_eticket",
      "arguments": {
        "utn": "ZZ000000001",
        "barcode": "<233-character-rsps3001-barcode>"
      }
    }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "isError": false,
    "structuredContent": {
      "valid": true,
      "issuingSystemId": "ZZ",
      "utn": "ZZ000000001",
      "watermark": "TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL"
    }
  }
}
```

#### Step 3: Build a native Google Wallet pass (`POST /v1/tickets/google-wallet`)

`open-gbr-web` proxies `/api/*` directly to `open-gbr-gateway`'s `/v1/*` routes over `InternalGatewayEntrypoint`. Send the verified 233-character barcode and journey display labels; `open-gbr-tis` verifies the barcode first, picks `RSPS3030` layout **`D01`** (single/walk-up), **`D10`** (Advance/itinerary), or **`D11`** (split/multi-leg), and extracts fare, travel date, class, and passenger directly from the sealed payload:

```bash
curl -s -X POST https://opengbr.sibylline.group/api/tickets/google-wallet \
  -H "content-type: application/json" \
  -d '{
    "barcode233": "<233-character-rsps3001-barcode>",
    "from": "PAD",
    "to": "CDF",
    "fromName": "London Paddington",
    "toName": "Cardiff Central",
    "ticketName": "Anytime Day Single",
    "routeDescription": "Any Permitted",
    "couponType": "single",
    "purchaseDate": "2027-01-12"
  }'
```

```json title="Example output"
{
  "configured": false,
  "saveUrl": null,
  "transitClass": { "id": "UNCONFIGURED.open_gbr_rail_d01", "issuerName": "Open GBR (Test)" },
  "transitObject": {
    "barcode": { "type": "AZTEC", "alternateText": "ZZ000000001" }
  }
}
```

#### Step 4: Enable signed Google Wallet save links (optional)

Obtain an issuer ID from the Google Wallet console and grant a Google Cloud service account access, then store both secrets on `open-gbr-gateway`:

```bash
bunx cf workers secrets update GOOGLE_WALLET_ISSUER_ID \
  --worker open-gbr-gateway \
  --text:file ./issuer-id.txt

bunx cf workers secrets update GOOGLE_WALLET_SERVICE_ACCOUNT_KEY \
  --worker open-gbr-gateway \
  --text:file ./service-account.json
```

When both secrets are present, `configured` becomes `true` and `saveUrl` returns a signed `https://pay.google.com/gp/v/save/<jwt>` URL. If either secret is malformed, the route fails closed with `503 google_wallet_unavailable`.
:::

## Next Steps

- Read the bit-level specification in [RSPS3001 & RSPS3030 Reference](/docs/ticketing/reference/rsps-barcodes).
- Try flipping barcode bits or impersonating a live TOC issuer on [`/proofs`](/proofs).
