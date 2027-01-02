---
title: Refund or Change a Ticket
description: Quote a UK rail refund or a move to another train in integer pence, then settle it exactly once with a passkey Mandate scoped to one ticket.
pillar: Fares & Ticketing
tier: guide
---

A refund pays money out and a change swaps one barcode for another, so both are easy to abuse: claim the full fare after Delay Repay, blame a train that ran on time, or send the same request twice. Open GBR lets the caller name a ticket and a train, and works out the rest itself.

1. **No price, delay or reason from the caller.** The fare paid, the passengers and their Railcard come from the ledger, a new fare from the journey planner, and lateness from Darwin. Any extra field is a `400` (`-32602` over MCP).
2. **A Mandate for one ticket.** A refund needs `rail:ticket_refund` (`ticket_utn`, `max_pence`). A change needs `rail:ticket_change` (`ticket_utn`, `crs_route`, `max_pence`).
3. **Paid once.** Delay Repay plus a refund never passes the fare, and one Mandate moves money once however often it is sent.

## What It Costs

| | The passenger changed their mind | Their train was cancelled, or 15 or more minutes late |
|---|---|---|
| **Refund** | Fare less a £5.00 fee. Ask before the first day the ticket is valid. Not for Advance tickets | Full fare, Advance tickets too |
| **Change** | Fare difference plus a £5.00 fee. Ask before the booked train leaves | Fare difference and no fee |

A cheaper new ticket does not pay the difference back. For a return whose outward half was used, send `outwardUsed: true`: the price of a single for that trip comes off first, at the dearest single of the same type. Delay Repay already paid comes off every refund, and a ticket that has had any cannot be changed.

Passengers do all of this from [`/tickets`](/tickets), under **Refund this ticket** and **Change this ticket**.

:::steps
#### Step 1: Ask what it would pay

```bash
curl -s -X POST https://opengbr.sibylline.group/api/tickets/refund/quote \
  -H "content-type: application/json" \
  -d '{ "barcode233": "<233-character-rsps3001-barcode>" }'
```

```json title="Example output"
{
  "data": {
    "utn": "ZZ000000001",
    "circumstance": "passenger_choice",
    "farePence": 6020,
    "alreadyPaidPence": 0,
    "usedOutwardPence": 0,
    "grossPence": 6020,
    "adminFeePence": 500,
    "netPence": 5520,
    "netDisplay": "£55.20",
    "maxPence": 5520
  }
}
```

Nothing has moved. If a train let the passenger down, add its `serviceId` from today's departure board. When trains were diverted to a linked terminal (such as `EUS` for a ticket sold from `PAD`), also pass `boardAt` and/or `alightAt`; an unlinked station fails closed with `400 station_not_linked` before Darwin or TIS is called. The gateway reads that train from Darwin and waives the fee only if the board agrees.

#### Step 2: Sign for `maxPence` and send it

Sign `rail:ticket_refund?max_pence=5520&ticket_utn=ZZ000000001` with the passenger's passkey, then send the same body with the proof:

```bash
curl -s -X POST https://opengbr.sibylline.group/api/tickets/refund \
  -H "content-type: application/json" \
  -d '{ "barcode233": "<the same barcode>", "mandate": { "...": "passkey-signed proof" } }'
```

The reply has `status: "refunded"`, `netRefundPence: 5520` and `duplicate: false`. The barcode stops verifying at once.

#### Step 3: Move to another train instead

`POST /api/tickets/change/quote` takes the barcode with the new `date`, `departs` and `ticketCode`, and answers with `totalDuePence` and `maxPence`. Sign `rail:ticket_change` for the ticket, its route and that amount, then `POST /api/tickets/change`. The old ticket stays good until the new seat is held and the new barcode is signed.

#### Step 4: Send it again if the reply was lost [agent]

Repeat the request with the **same** Mandate. It brings back the same receipt with `duplicate: true` and moves nothing more. For a change, that receipt holds the new ticket, so do not sign a new Mandate until you have read it.
:::

## Next Steps

- Use `rail_quote_refund`, `rail_refund_ticket`, `rail_quote_change` and `rail_change_ticket` from an agent: see [MCP Tools & Resources](/docs/agents/reference/mcp-reference).
- Read how scopes cap an agent in [Cap Agent Rail Spend](/docs/guides/cap-agent-rail-spend).
- Claim for a late train and keep the ticket in [Claim Delay Repay](/docs/guides/claim-delay-repay).
