---
title: MCP Tools & Resources
description: Complete schema reference for all 18 UK rail tools and 3 JSON resources exposed by Open GBR's Streamable HTTP MCP server at https://opengbr.sibylline.group/mcp.
pillar: Agents & Verification
tier: reference
---

Endpoint: **`POST https://opengbr.sibylline.group/mcp`** (and `DELETE` to close a session). Protocol version: **`2025-03-26`**. Responds with `application/json` by default, or `text/event-stream` when `Accept` requests `text/event-stream` exclusively.

Every tool validates inputs with an Effect `Schema` (`additionalProperties: false`; invalid arguments return JSON-RPC `-32602`). Every monetary field is exact integer `Pence`.

## All 18 MCP Tools

| Tool Name | Required Inputs | Optional Inputs | Behaviour & Authority |
|---|---|---|---|
| `rail_search_split_tickets` | `from`, `to` (CRS or city id) | `date`, `departAfter`, `limit` (`1–20`), `railcard`, `throughOnly`, `adults` (`1–9`), `children` (`0–9`), `railcards` (`1–9`), `ticketType` (`single`\|`return`\|`open_return`), `returnDate`, `returnTime` | Computes the cheapest £0-fee NRCoT Condition 14 split-ticket itinerary via `open-gbr-journey`. For a city id such as `GRP:LONDON`, compares its stations and returns the real ones of the cheapest journey in `from`, `to` and `crsRoute`, ready to book. `boardAt` and `alightAt` name the stations the trains use, and `advisories` report a diverted terminal. |
| `rail_search_stations` | *(none)* | `q` (max 60 chars), `limit` (`1–50`, default `15`) | Autocomplete and station lookup across all 2,632 GB stations via `open-gbr-journey`. A city with several stations comes first, with `kind: "group"` and its id in `crs`. |
| `rail_get_fares` | `from`, `to` (CRS or city id) | `date`, `departAt`, `railcards`, `ticketType`, `adults`, `children` | Full `RSPS5045` fare table with Railcard-discounted pence, struck-through original pence, minimum-fare rules, and restriction codes. |
| `rail_live_departures` | `crs` | `to`, `rows` (`1–20`, default `10`) | Live Darwin `LDBWS`, R2 published timetable + live overlay, or labelled fixture board via `open-gbr-darwin-ingest`. |
| `rail_live_trains` | *(none)* | At most one of `area` (`^[A-Z0-9]{2}$`), `bbox` (`w,s,e,n`), `train` (max 80 chars) | Live GB train positions, delays, headcodes, operators, and `FeedHealth` via `open-gbr-live-ingest`. |
| `rail_live_train_detail` | `train` | *(none)* | Calling points, current berth, delay and reason, train ahead, and Delay Repay eligibility for one live train. |
| `rail_live_signals` | `areaId` (`^[A-Z0-9]{2}$`) | *(none)* | Traksy-style signalling area berth schematic: occupied berths, signal aspects, and queuing trains. |
| `rail_book_with_mandate` | `from`, `to` | `date`, `departAfter`, `adults` (`0–9`), `children` (`0–9`), `passengerIndex` (`0–17`), `railcard`, `farePence`, `ticketCode`, `travelClass` (`standard`\|`first`), `couponType` (`single`\|`season`\|`outward`\|`return`), `scheme` (`dr15`\|`dr30`), `mandate` | Sells only at a fare `open-gbr-journey` gives that party on that train, else `no_such_fare` with the Mandate unused. Verifies WebAuthn ES256 `rail:ticket_issue` Mandate (`crs_route` + `max_pence`); fails closed `403` / `-32003` before `open-gbr-tis`, then mints watermarked `ZZ` `RSPS3001`/`RSPS3030` eTicket (and `returnEticket` on open returns). |
| `rail_inspect_eticket` | `barcode` or `payload` (`233–300` chars) | `utn` (`^[A-Za-z0-9]{11}$`) | Cryptographically verifies and decodes a 233-character `RSPS3001` Type 06 barcode via `TisEntrypoint.verifyEticket`. |
| `rail_check_delay_repay` | `crs`, `farePence` (`>= 0`) | `to`, `rows` (`1–20`), `ticket` (`single`\|`return`), `scheme` (`dr15`\|`dr30`) | Evaluates DR15 / DR30 refunds in exact integer pence against live Darwin departures. |
| `rail_check_order_status` | `reconcileKey` (`^[A-Za-z0-9:_-]{16,256}$`) | `pickupSecret` (`^[A-Za-z0-9_-]{43}$`) | Says where a ticket order stands: `pending`, `reconciling`, `issued`, `needs_review`, `resolved_retry`, `resolved_refund` or `refused`. With `pickupSecret` it also gives the ticket once there is one. Use it when `rail_book_with_mandate` answers `order_reconciling`, whose error holds both values. Keep `pickupSecret` private, and do not book again meanwhile. Read-only. |
| `rail_claim_delay_repay` | `barcode233`, `from`, `to`, `leg` (`outward`\|`return`), `serviceId` | `boardAt`, `alightAt`, `mandate` | Verifies linked `boardAt`/`alightAt` (`400 station_not_linked` before Darwin/ledger on unlinked terminals) and `rail:delay_repay` Mandate (`ticket_utn` + `max_pence`), reads delay from Darwin (rejects stray delay keys with `-32602`), and settles idempotently against the sold route in `TisLedger`. |
| `rail_quote_refund` | `barcode233` | `serviceId`, `boardAt`, `alightAt`, `outwardUsed` | What a refund would pay: fare, used half, Delay Repay already paid, fee and net. Moves nothing and needs no Mandate. Pass `boardAt`/`alightAt` when diverted to a linked terminal (`400 station_not_linked` on unlinked stations). |
| `rail_refund_ticket` | `barcode233` | `serviceId`, `boardAt`, `alightAt`, `outwardUsed`, `mandate` | Verifies linked `boardAt`/`alightAt` (`400 station_not_linked` on unlinked stations) and a `rail:ticket_refund` Mandate (`ticket_utn` + `max_pence`), then refunds and ends the ticket. The same Mandate again returns the same receipt. |
| `rail_quote_change` | `barcode233`, `date`, `departs`, `ticketCode` | `travelClass`, `serviceId`, `boardAt`, `alightAt` | What moving to another train on the route would cost. Moves nothing and holds no seat. Pass `boardAt`/`alightAt` when diverted to a linked terminal (`400 station_not_linked` on unlinked stations). |
| `rail_change_ticket` | `barcode233`, `date`, `departs`, `ticketCode` | `travelClass`, `serviceId`, `boardAt`, `alightAt`, `mandate` | Verifies linked `boardAt`/`alightAt` (`400 station_not_linked` on unlinked stations) and a `rail:ticket_change` Mandate (`ticket_utn` + `crs_route` + `max_pence`), then swaps the ticket. The same Mandate again returns the same new ticket. |
| `rail_request_assist` | `leg` (`outward`\|`return`), `date`, `trains` (`1–8` of `from`, `to`, `operator`, `departs`), `needs` (`wheelchair`, `rampNeeded`, `visualAid`, `hearingAid`), `notes` (max 280 chars) | `barcode233`, or `utn` with a passenger's `Authorization: Bearer` (one of the two) | Asks every train company on the leg for help at the station. The same call again returns the same request. Moves no money, so it needs no Mandate. |
| `rail_get_assist_status` | *(none)* | `barcode233` or `utn` (one of the two), `requestId` | The ticket's requests, newest first: `submitted`, `confirmed`, `amended`, `pending_timeout` or `cancelled`. An unanswered one carries `turnUpAndGo`, the passenger's right to help without booking. |

## All 3 MCP Resources (`resources/list`, `resources/read`)

All resources return `mimeType: "application/json"`:

| Resource URI | Name | Contents |
|---|---|---|
| `open-gbr://live/health` | Live feed health | Current `{ at, feed }` provenance from `open-gbr-live-ingest`. |
| `open-gbr://railcards` | Railcards | All 7 supported Railcard codes with adult/child permille discounts, minimum fares, weekday start times, and network-area flags. |
| `open-gbr://capabilities` | Server capabilities | Protocol version, all 18 tool names, all 3 resource URIs, connected backend flags (`journey`, `darwin`, `tis`, `liveIngest`), and `mandateTools`. |

## Supported JSON-RPC Methods

`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`. JSON-RPC notifications (omitting `id`) return HTTP `202 Accepted` with an empty body.
