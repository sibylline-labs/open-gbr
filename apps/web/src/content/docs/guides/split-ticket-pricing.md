---
title: Split-Ticket Pricing
description: Search journeys across all 2,632 GB stations, evaluate multi-passenger Railcard discounts with full exclusion receipts, and compute £0-fee NRCoT Condition 14 split-tickets.
pillar: Fares & Ticketing
tier: guide
---

Commercial rail retailers routinely charge a percentage of split-ticket savings plus booking fees, while hiding why a Railcard failed to discount a specific fare. Open GBR computes NRCoT Condition 14 splits with **£0.00 booking fee**, preserves exact integer pence (`Pence`), and returns explicit receipts for every restriction code and Railcard exclusion.

```mermaid
flowchart LR
  Req["GET /v1/journeys/search"] --> Plan["Plan Timetable Legs (2,632 stations)"]
  Plan --> Route["Check RSPS5047 Routeing + Restrictions"]
  Route --> Opt["Evaluate Calling-Point Splits (Cond. 14)"]
  Opt --> Rc["Apply Railcard Rules (5p Floor + £12 Min)"]
  Rc --> Reply["Through vs Split + Group Pricing + Exclusions"]
```

:::steps
#### Step 1: Query a multi-passenger return journey with Railcards

Pass `adults` (`1–9`), `children` (`0–9`), `railcards` (comma-separated, up to 9 codes), `ticketType` (`single`, `return`, or `open_return`), and optional `returnDate` / `returnTime`:

```bash
curl -s \
  "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&time=08:00&adults=2&children=1&railcards=2TR&ticketType=return&returnDate=2027-01-12&returnTime=16:00&limit=1"
```

```json title="Example output"
{
  "from": { "crs": "PAD", "name": "London Paddington" },
  "to": { "crs": "CDF", "name": "Cardiff Central" },
  "dataSource": "published",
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
      },
      "ticketOptions": [
        {
          "ticketCode": "SOS",
          "validForDeparture": true,
          "undiscountedPartyTotalPence": 37375,
          "railcardApplied": false,
          "railcardExclusion": "Two Together Railcard is not valid before 09:30 on weekdays"
        }
      ]
    }
  ]
}
```

#### Step 2: Inspect the seven supported Railcards and exact rules

Every Railcard evaluator runs in pure integer pence inside `packages/rail-core` with standard National Rail 5p-floor rounding (`floor(discounted / 5) * 5`):

| Code | Name | Key Statutory / Time Rules |
|---|---|---|
| `YNG` | 16-25 Railcard | 34% off; £12.00 (`1200p`) minimum fare Mon–Fri `04:30–09:59`, **exempt in July and August**. |
| `TSU` | 26-30 Railcard | 34% off; £12.00 (`1200p`) minimum fare Mon–Fri `04:30–09:59`, no summer exemption; walk-up First Class excluded. |
| `2TR` | Two Together Railcard | 34% off for 2 named adults travelling together; invalid before `09:30` Mon–Fri. |
| `NEW` | Network Railcard | 34% off in the Network Railcard area; £13.00 (`1300p`) weekday minimum, invalid before `10:00` Mon–Fri. |
| `SRN` | Senior Railcard | 34% off; no morning minimum outside specific London/South East peak restrictions. |
| `FAM` | Family & Friends Railcard | 34% off adults, 60% off children (min 1 adult + 1 child). |
| `DIS` | Disabled Persons Railcard | 34% off cardholder plus 1 adult companion; no morning minimum fare. |

#### Step 3: Compare winter morning minimum vs July exemption [agent]

Call `GET /v1/fares` or the `rail_get_fares` MCP tool on a short fare (`<= £15.00`) in January vs July to confirm the statutory summer exemption:

```bash
curl -s "http://localhost:8788/v1/fares?from=PAD&to=RDG&date=2027-01-12&railcard=YNG&departAt=08:30"
curl -s "http://localhost:8788/v1/fares?from=PAD&to=RDG&date=2027-07-14&railcard=YNG&departAt=08:30"
```

```json title="Example output"
{
  "winterMinimumApplied": { "originalPence": 1500, "discountedPence": 1200, "minimumFareApplied": true, "julyAugustExempt": false },
  "summerExempt":         { "originalPence": 1500, "discountedPence": 995,  "minimumFareApplied": false, "julyAugustExempt": true }
}
```

#### Step 4: Inspect data provenance (`dataSource`)

Always inspect `dataSource` (and `returnDataSource` when return legs differ) in `GET /v1/journeys/search` responses:
- `published` — times come from the real published National Rail timetable in R2 (`RSPS5046`).
- `modelled` — fallback schedule generated when a corridor has no published snapshot bound in local development.
:::

## How to Confirm It Is Working

Run the unit suite covering Railcard rounding, the £12.00 morning floor, July/August exemption, and Paddington–Cardiff split savings:

```bash
bun test apps/web/test/accessibility-i18n.test.ts packages/rail-core
```

## Next Steps

- See every query parameter and schema field in [Journey & Fares API](/docs/ticketing/reference/journey-fares-api).
- Issue a real-format test eTicket for a priced split journey in [Issue & Verify eTickets](/docs/guides/issue-verify-etickets).
