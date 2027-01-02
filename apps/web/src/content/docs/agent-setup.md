---
title: Agent & MCP Setup
description: Connect Claude Code, OpenCode, Cursor, VS Code, or Codex to Open GBR's live Streamable HTTP MCP server with zero local installation and full schema validation.
pillar: Start Here
tier: quickstart
---

Open GBR exposes a Streamable HTTP MCP server (protocol version `2025-03-26`) at `https://opengbr.sibylline.group/mcp` with **18 UK rail tools** and **3 JSON resources**. Read-only tools require zero sign-in; booking (`rail_book_with_mandate`) and Delay Repay settlement (`rail_claim_delay_repay`) fail closed with HTTP `403` / JSON-RPC `-32003` unless the caller supplies a valid passkey-signed `@sibylline-labs/mandate` proof. Passenger Assist (`rail_request_assist`, `rail_get_assist_status`) moves no money and needs the ticket's signed barcode.

**End state:** Your coding agent or AI assistant can query stations, fares, £0-fee split-tickets, live GB trains, TD signal schematics, and Delay Repay estimates directly from Open GBR.

:::steps
#### Step 1: Add the Streamable HTTP MCP server to your client

**Claude Code:**

```bash
claude mcp add --transport http open-gbr https://opengbr.sibylline.group/mcp
```

**OpenCode:**

```bash
opencode mcp add open-gbr --url https://opengbr.sibylline.group/mcp --global
```

**Cursor (`.cursor/mcp.json`):**

```json
{
  "mcpServers": {
    "open-gbr": {
      "type": "http",
      "url": "https://opengbr.sibylline.group/mcp"
    }
  }
}
```

**VS Code (`.vscode/mcp.json`):**

```json
{
  "servers": {
    "open-gbr": {
      "type": "http",
      "url": "https://opengbr.sibylline.group/mcp"
    }
  }
}
```

**Codex (`~/.codex/config.toml`):**

```toml
[mcp_servers.open-gbr]
url = "https://opengbr.sibylline.group/mcp"
```

#### Step 2: Verify the connection with `initialize` and `tools/list` [agent]

You can also verify the endpoint directly over HTTP with `curl`:

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-03-26",
      "capabilities": {},
      "clientInfo": { "name": "smoke", "version": "1.0.0" }
    }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-03-26",
    "capabilities": {
      "tools": { "listChanged": false },
      "resources": { "listChanged": false, "subscribe": false }
    },
    "serverInfo": { "name": "open-gbr-gateway", "version": "0.1.0" }
  }
}
```

#### Step 3: Call a read-only rail tool and read a resource [agent]

Call `rail_search_split_tickets` to check the cheapest NRCoT Condition 19 split on London Paddington (`PAD`) to Cardiff Central (`CDF`):

```bash
curl -s -X POST https://opengbr.sibylline.group/mcp \
  -H "content-type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "rail_search_split_tickets",
      "arguments": {
        "from": "PAD",
        "to": "CDF",
        "date": "2027-01-12",
        "departAfter": "08:00",
        "limit": 1
      }
    }
  }'
```

```json title="Example output"
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "isError": false,
    "structuredContent": {
      "source": "open-gbr-journey",
      "from": "PAD",
      "to": "CDF",
      "throughPence": 14950,
      "totalPence": 12910,
      "savingsPence": 2040,
      "bookingFeePence": 0
    }
  }
}
```

Read `open-gbr://capabilities` via `resources/read` to inspect which backend Workers (`journey`, `darwin`, `tis`, `liveIngest`) are bound on the target deployment.
:::

:::tip[Single-fetch documentation for agents]
When orienting an agent on Open GBR's architecture or API, point it to `/llms-overview.txt` first (one ~20 KB fetch) or `/llms.txt` for the complete `.md` page index. See [Agent Discovery](/docs/platform/agent-discovery).
:::

## Next Steps

- See every tool input schema and resource URI in [MCP Tools & Resources](/docs/agents/reference/mcp-reference).
- Learn how passkey spend caps protect `rail_book_with_mandate` in [Cap Agent Rail Spend](/docs/guides/cap-agent-rail-spend).
