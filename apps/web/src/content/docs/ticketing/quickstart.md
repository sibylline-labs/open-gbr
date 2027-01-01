---
title: Ticketing Quickstart
description: Start the local Open GBR journey engine with zero API keys and run real station autocomplete, Railcard fare math, and £0-fee split-ticket queries.
pillar: Fares & Ticketing
tier: quickstart
---

Requires Bun `>= 1.4` and a cloned `open-gbr` repository (`bun install --frozen-lockfile`). Zero API keys or Cloudflare accounts are needed.

**End state:** You have queried stations, checked the 16-25 Railcard 5p-floor and £12.00 morning minimum rule, and computed a £20.40 Condition 19 split-ticket saving on London Paddington to Cardiff Central with £0.00 booking fee.

:::steps
#### Step 1: Boot the local journey Worker

```bash
bun run dev
```

`apps/journey` listens on `http://localhost:8788` with the built-in `RSPS5045`/`RSPS5046`/`RSPS5047` seed pack (Paddington–Cardiff, King's Cross–Durham/Edinburgh, and Euston–Manchester/Glasgow) plus the full 2,632-station GB directory.

#### Step 2: Autocomplete a station by name or CRS code

```bash
curl -s "http://localhost:8788/v1/stations?q=Cardiff&limit=3"
```

```json title="Example output"
{
  "stations": [
    { "crs": "CDF", "name": "Cardiff Central", "tiploc": "CRDFCEN" },
    { "crs": "CDQ", "name": "Cardiff Queen Street", "tiploc": "CRDFQST" },
    { "crs": "CDB", "name": "Cardiff Bay", "tiploc": "CRDFBAY" }
  ]
}
```

#### Step 3: Evaluate Railcard discounts and the £12.00 morning minimum

Query `GET /v1/fares` with a 16-25 Railcard (`YNG`) departing at `09:00` on a winter weekday (`2027-01-12`):

```bash
curl -s "http://localhost:8788/v1/fares?from=PAD&to=CDF&date=2027-01-12&railcard=YNG&departAt=09:00"
```

```json title="Example output"
{
  "from": { "crs": "PAD", "name": "London Paddington" },
  "to": { "crs": "CDF", "name": "Cardiff Central" },
  "date": "2027-01-12",
  "railcard": "YNG",
  "fares": [
    {
      "amountPence": 4005,
      "display": "£40.05",
      "originalPence": 6020,
      "discountPence": 2015,
      "railcard": {
        "code": "YNG",
        "eligible": true,
        "minimumFarePence": 1200,
        "minimumFareApplied": false,
        "julyAugustExempt": false
      }
    }
  ]
}
```

#### Step 4: Find the cheapest £0-fee Condition 19 split ticket [agent]

```bash
curl -s "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=1"
```

```json title="Example output"
{
  "journeys": [
    {
      "departure": { "time": "08:18", "dayOffset": 0 },
      "arrival": { "time": "10:12", "dayOffset": 0 },
      "splitTicket": {
        "throughPence": 14950,
        "splitPence": 12910,
        "savingsPence": 2040,
        "bookingFeePence": 0,
        "isSplit": true,
        "splitStations": ["SWI"]
      }
    }
  ]
}
```
:::

## Next Steps

- Walk through multi-passenger parties and restriction codes in [Split-Ticket Pricing](/docs/guides/split-ticket-pricing).
- Issue and verify `RSPS3001` barcodes across PDF, Apple Wallet, and Google Wallet in [Issue & Verify eTickets](/docs/guides/issue-verify-etickets).
- Settle verified Delay Repay payouts in [Claim Delay Repay](/docs/guides/claim-delay-repay).
