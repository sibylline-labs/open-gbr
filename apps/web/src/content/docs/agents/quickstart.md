---
title: Agents Quickstart
description: Connect to Open GBR's Streamable HTTP /mcp endpoint, inspect server capabilities, search split tickets, and verify fail-closed Mandate refusal in under two minutes.
pillar: Agents & Verification
tier: quickstart
---

Works immediately against `https://opengbr.sibylline.group/mcp` using `curl` or any MCP client (see [Agent & MCP Setup](/docs/agent-setup) for Claude Code, OpenCode, Cursor, VS Code, and Codex config snippets).

**End state:** You have initialized a Streamable HTTP MCP session, read `open-gbr://capabilities`, searched a split ticket, and proved that an unmandated booking fails closed with HTTP `403` and JSON-RPC `-32003`.

:::steps
#### Step 1: Initialize an MCP session and capture `mcp-session-id` [agent]

```bash
curl -s -i -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "quickstart", "version": "1.0.0" }
    }
  }'
```

```text title="Example output"
HTTP/2 200
content-type: application/json; charset=utf-8
mcp-session-id: mcp_01JGBR...

{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":false},"resources":{"listChanged":false,"subscribe":false}},"serverInfo":{"name":"open-gbr-gateway","version":"0.1.0"}}}
```

#### Step 2: Read `open-gbr://capabilities` and `open-gbr://railcards` [agent]

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -H "mcp-session-id: $MCP_SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "resources/read",
    "params": { "uri": "open-gbr://capabilities" }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "contents": [
      {
        "uri": "open-gbr://capabilities",
        "mimeType": "application/json",
        "text": "{\"protocolVersion\":\"2025-03-26\",\"tools\":[\"rail_search_split_tickets\",\"rail_live_departures\",\"rail_book_with_mandate\",\"rail_inspect_eticket\",\"rail_check_delay_repay\",\"rail_search_stations\",\"rail_get_fares\",\"rail_live_trains\",\"rail_live_train_detail\",\"rail_live_signals\",\"rail_check_order_status\",\"rail_claim_delay_repay\",\"rail_quote_refund\",\"rail_refund_ticket\",\"rail_quote_change\",\"rail_change_ticket\",\"rail_request_assist\",\"rail_get_assist_status\"],\"resources\":[\"open-gbr://live/health\",\"open-gbr://railcards\",\"open-gbr://capabilities\"],\"backends\":{\"journey\":true,\"darwin\":true,\"tis\":true,\"liveIngest\":true},\"mandateTools\":[\"rail_book_with_mandate\",\"rail_claim_delay_repay\",\"rail_refund_ticket\",\"rail_change_ticket\"]}"
      }
    ]
  }
}
```

#### Step 3: Verify `rail_book_with_mandate` fails closed without a Mandate [agent]

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -H "mcp-session-id: $MCP_SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "rail_book_with_mandate",
      "arguments": { "from": "PAD", "to": "CDF", "farePence": 12910 }
    }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 3,
  "error": {
    "code": -32003,
    "message": "Missing or invalid rail:ticket_issue Mandate proof",
    "data": { "status": 403, "code": "forbidden", "reason": "missing_proof" }
  }
}
```

#### Step 4: Close the MCP session cleanly (`DELETE /mcp`) [agent]

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X DELETE https://opengbr.sibylline.group/mcp \
  -H "mcp-session-id: $MCP_SESSION_ID"
```

```text title="Example output"
204
```
:::

## Next Steps

- Learn how WebAuthn passkey Mandates bound agent bookings in [Cap Agent Rail Spend](/docs/guides/cap-agent-rail-spend).
- Run the 8-vector adversarial suite locally in [Run Threat Simulation](/docs/guides/run-threat-sim).
