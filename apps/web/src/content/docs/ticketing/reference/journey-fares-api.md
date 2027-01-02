---
title: Journey & Fares API
description: Complete HTTP reference for station search, RSPS5045 fares, multi-passenger split-ticket journey planning, departure boards, ticket issuance, Delay Repay, and Google Wallet passes.
pillar: Fares & Ticketing
tier: reference
---

Every route below is served on `open-gbr-gateway` under `/v1/*` (and mirrored on `https://opengbr.sibylline.group/api/*` for the passenger web app). Read-only endpoints marked **Public API** are also reachable on `https://api.opengbr.sibylline.group` with an OAuth 2.1 `rail:read` access token.

## Endpoints Overview

| Method & Path | Upstream Worker | Public API Scope | Purpose |
|---|---|---|---|
| `GET /v1/stations` | `open-gbr-journey` | `rail:read` | Autocomplete and look up GB stations across all 2,632 stations by CRS code, name, or alias, and 15 cities with several stations. |
| `GET /v1/fares` | `open-gbr-journey` | `rail:read` | `RSPS5045` fare table for one origin–destination pair with Railcard discounts and exclusion reasons. |
| `GET /v1/journeys/search` | `open-gbr-journey` | `rail:read` | Journey planner with £0-fee Condition 14 split-tickets, party pricing, restriction validity, and `dataSource`. |
| `GET /v1/stations/:crs/departures` | `open-gbr-darwin-ingest` | `rail:read` | Live Darwin `LDBWS` board (`source: "live"`), R2 published timetable + live overlay, or labelled fixture. |
| `GET /v1/stations/:crs/delay-repay` | `open-gbr-darwin-ingest` | Internal / BFF | Exact integer-pence DR15 / DR30 compensation preview against live delays. |
| `POST /v1/tickets/issue` | `open-gbr-tis` | Internal / BFF | Passkey Mandate-verified (`rail:ticket_issue`) ticket issuance and `RSPS3001`/`RSPS3030` fulfilment. |
| `POST /v1/tickets/delay-repay` | `open-gbr-tis` + `darwin` | Internal / BFF | Passkey Mandate-verified (`rail:delay_repay`) claim settled against Darwin delay data. |
| `POST /v1/tickets/google-wallet` | `open-gbr-tis` | Internal / BFF | Verifies a 233-char barcode and builds a `RSPS3030` §5 Google Wallet `transitClass` + `transitObject`. |

## Query Parameters

### `GET /v1/stations`

| Parameter | Format | Default | Description |
|---|---|---|---|
| `q` | string (`2–40` chars) | required | Station name fragment, alias, or 3-letter CRS code. |
| `limit` | integer (`1–50`) | `15` | Maximum number of matching stations returned. |

A city such as London comes before its stations in the results. Its entry has `kind: "group"`, its id in `crs`, its stations in `memberCrs`, their names in `description` and its Welsh name in `nameCy`.

### `GET /v1/fares`

| Parameter | Format | Default | Description |
|---|---|---|---|
| `from`, `to` | `^[A-Z]{3}$` or a city id | required | Origin and destination 3-letter CRS codes, or cities such as `GRP:LONDON`. |
| `date` | `YYYY-MM-DD` | required | Travel date used for calendar and July/August Railcard exemptions. |
| `departAt` | `HH:MM` (24h) | `10:00` | Departure time used for morning minimum fare and peak restriction checks. |
| `railcard` / `railcards` | `YNG\|TSU\|2TR\|NEW\|SRN\|FAM\|DIS` | none | Single code (`railcard`) or comma-separated list up to 9 (`railcards`). |
| `adults`, `children` | `1–9`, `0–9` | `1`, `0` | Party size for group pricing. |
| `ticketType` | `single\|return\|open_return` | `single` | Ticket type filter. |

### `GET /v1/journeys/search`

Accepts all `GET /v1/fares` parameters plus:

| Parameter | Format | Default | Description |
|---|---|---|---|
| `time` / `departAfter` | `HH:MM` (24h) | `00:00` | Earliest outward departure time. |
| `limit` | integer (`1–20`) | `5` | Maximum itineraries evaluated. |
| `returnDate` | `YYYY-MM-DD` | none | Return travel date (must be on or after `date`, else `400 invalid_request`). |
| `returnTime` | `HH:MM` (24h) | none | Earliest return departure time. |

## Searching by City

Send a city id as `from`, `to` or both when any of the city's stations will do. The planner searches the quickest pairs of stations, at most four, and keeps each journey that no other beats on time, changes and price. A slower train from London Marylebone stays beside a faster, dearer one from London Euston.

The reply holds the city in `from` and `to`. The real stations are in each journey's `legs[0].from` and `legs.at(-1).to`, and on each entry of `fares`. Buy a ticket between those. Ticket, Mandate and departure board routes take station codes only, and refuse a city id.

### `GET /v1/stations/:crs/departures` & `/delay-repay`

| Parameter | Format | Default | Description |
|---|---|---|---|
| `:crs` | `^[A-Z]{3}$` | required | Departure station 3-letter CRS code. |
| `to` | `^[A-Z]{3}$` | none | Optional calling-station filter; arrival delay is measured at `to` when supplied. |
| `rows` | integer (`1–20`) | `10` | Maximum departure rows returned. |
| `fare_pence` | integer `>= 0` | required on `/delay-repay` | Single-leg fare in integer pence. |
| `ticket` | `single\|return` | `single` | Ticket kind on `/delay-repay`. |
| `scheme` | `dr15\|dr30` | `dr15` | Operator Delay Repay scheme on `/delay-repay`. |

## Write Payloads

### `POST /v1/tickets/issue`

```json
{
  "from": "PAD",
  "to": "CDF",
  "date": "2027-01-12",
  "departAfter": "08:00",
  "adults": 1,
  "children": 0,
  "farePence": 12910,
  "couponType": "single",
  "scheme": "dr15",
  "ticketCode": "SDS",
  "travelClass": "standard",
  "mandate": { "...": "mandate-proof@1 bundle or HTTP PoP headers" }
}
```

`farePence` is the total for the ticket being issued, as the journey search priced it: a `partyTotalPence` (or `childUnitPence * children` when issuing a child-only ticket with `adults: 0, children: 1`) with `validForDeparture`, or `groupPricing.totalPence` (or `groupPricing.childUnitPence * children`) for the split. Pass an optional `passengerIndex` (`0–17`) when issuing multiple individual passenger tickets under one Mandate. On open returns (`couponType: "return"`), the response includes both `eticket` (`OUT:`) and `returnEticket` (`RET:`, origin and destination swapped, sharing one UTN). An amount that train does not sell that party is refused with `404` `no_such_fare` before the Mandate is used. Leave `farePence` out for the cheapest standard single.

### `POST /v1/tickets/delay-repay`

```json
{
  "barcode233": "<233-character uppercase alphanumeric RSPS3001 barcode>",
  "from": "PAD",
  "to": "CDF",
  "leg": "outward",
  "serviceId": "<Darwin serviceId from departure board>",
  "mandate": { "...": "mandate-proof@1 bundle scoped to rail:delay_repay" }
}
```

Pass optional `boardAt` and/or `alightAt` 3-letter CRS codes when the train was diverted to a linked terminal (for example `from: "PAD", to: "BGN", boardAt: "EUS"`). Unlinked stations fail closed with `400 station_not_linked` before Darwin or `open-gbr-tis` is called, while `TisLedger` continues verifying the sold `from` and `to` route.

### `POST /v1/tickets/google-wallet`

Required fields: `barcode233`, `from`, `to`, `fromName`, `toName`, `ticketName`, `routeDescription`, `couponType`, `purchaseDate`. Optional fields: `departureTime`, `restrictionCode`, `railcard`, `legs`. Returns `{ configured, saveUrl, transitClass, transitObject }`.
