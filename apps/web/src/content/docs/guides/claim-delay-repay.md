---
title: Claim Delay Repay
description: Preview UK DR15 and DR30 compensation in integer pence against live Darwin departures and settle verified, idempotent Delay Repay claims scoped by a passkey Mandate.
pillar: Fares & Ticketing
tier: guide
---

Delay Repay is a high-value fraud and race-condition target: a naive implementation trusts client-submitted delay minutes or pays twice when duplicate webhook/queue events arrive. Open GBR enforces three hard invariants on every claim:

1. **Zero caller-supplied delay minutes** — The gateway reads the actual delay from `open-gbr-darwin-ingest` and rejects any stray `delayMinutes` field (`-32602` / `400`).
2. **Passkey Mandate bound to the ticket** — Every settlement requires a verified `rail:delay_repay` Mandate scoped to the exact 11-character `ticket_utn` and capped at `max_pence`.
3. **Single-payout ledger idempotency** — `TisLedger` keys each leg settlement deterministically so duplicate claims or escalating delay updates never exceed 100% of the leg fare.

## Compensation Bands (Integer Pence)

| Delay at Destination | DR15 Scheme | DR30 Scheme |
|---|---|---|
| `15–29` minutes | `25%` of single fare (`12.5%` of return) | `0%` |
| `30–59` minutes | `50%` of single fare (`25%` of return) | `50%` of single fare (`25%` of return) |
| `60–119` minutes | `100%` of single fare (`50%` of return) | `100%` of single fare (`50%` of return) |
| `120+` minutes | `100%` of single or return fare | `100%` of single or return fare |

:::steps
#### Step 1: Preview live Delay Repay eligibility for a station

Query `GET /v1/stations/:crs/delay-repay` (or `/api/stations/:crs/delay-repay` on the web host) with the integer-pence fare:

```bash
curl -s \
  "https://opengbr.sibylline.group/api/stations/PAD/delay-repay?fare_pence=4101&to=CDF&scheme=dr30&ticket=single&rows=5"
```

```json title="Example output"
{
  "data": {
    "source": "live",
    "crs": "PAD",
    "stationName": "London Paddington",
    "ticket": { "singleLegPence": 4101, "isReturnTicket": false, "scheme": "dr30" },
    "services": [
      {
        "serviceId": "srv_pad_cdf_0818",
        "scheduledDeparture": "08:18",
        "delay": { "minutes": 34, "basis": "arrival" },
        "delayRepay": {
          "band": "30-59",
          "percent": 50,
          "refundPence": 2051,
          "refundDisplay": "£20.51"
        }
      }
    ]
  }
}
```

#### Step 2: Settle a Delay Repay claim (`POST /v1/tickets/delay-repay`)

Submit the ticket's sealed 233-character `barcode233`, the sold leg (`from`, `to`, `leg`), optional `boardAt` and `alightAt` CRS codes when trains were diverted to a linked terminal (such as `EUS` for a ticket sold from `PAD`), the Darwin `serviceId`, and a `rail:delay_repay` Mandate scoped to `ticket_utn` and `max_pence`:

```bash
curl -s -X POST https://opengbr.sibylline.group/api/tickets/delay-repay \
  -H "content-type: application/json" \
  -d '{
    "barcode233": "<233-character-rsps3001-barcode>",
    "from": "PAD",
    "to": "CDF",
    "leg": "outward",
    "serviceId": "srv_pad_cdf_0818",
    "mandate": { "...": "passkey-signed rail:delay_repay proof" }
  }'
```

The gateway checks that any supplied `boardAt` / `alightAt` is linked to `from` / `to` (`400 station_not_linked` before touching Darwin or the ledger), verifies the barcode with `open-gbr-tis`, verifies the Mandate (`403` fail-closed before ledger access), reads the live delay for `serviceId` from `open-gbr-darwin-ingest` on `(boardAt ?? from, alightAt ?? to)`, and posts the claim against the sold `(from, to)` route to `TisDelayRepayEntrypoint`.

```json title="Example output"
{
  "status": "settled",
  "utn": "ZZ000000001",
  "leg": "outward",
  "delayMinutes": 34,
  "refundPence": 2051,
  "refundDisplay": "£20.51"
}
```

#### Step 3: Verify duplicate-claim idempotency [agent]

Replaying the same claim over HTTP or via the `rail_claim_delay_repay` MCP tool returns `duplicate` and transfers `0p` additional refund. If the train has no confirmed delay yet, the endpoint returns `409 conflict` (`DelayUnknownError`); if the ticket's travel date does not match today's running service, it returns `409 conflict` (`WrongTravelDayError`).
:::

## Automated Queue Ingestion

Separately from manual claims, `open-gbr-darwin-ingest` polls key stations (`PAD`, `KGX`, `EUS`, `WAT`, `EDB`) every 5 minutes (`*/5 * * * *`) and publishes `DarwinDelayEvent` messages onto Cloudflare Queue `rail-events` (with `rail-events-dlq` dead-letter queue), where the consumer dispatches idempotent Delay Repay settlements to `TisDelayRepayEntrypoint`.

## Next Steps

- Test the double-Delay-Repay drain attack interactively on [`/proofs`](/proofs).
- Inspect `rail_check_delay_repay` and `rail_claim_delay_repay` schemas in [MCP Tools & Resources](/docs/agents/reference/mcp-reference).
