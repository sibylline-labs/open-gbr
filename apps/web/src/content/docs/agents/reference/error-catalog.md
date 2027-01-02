---
title: Error Catalog & Codes
description: Closed catalog of Open GBR's RFC 7807 problem+json codes, OAuth 2.1 RFC 6749 token errors, and MCP JSON-RPC error codes with concrete recovery steps.
pillar: Agents & Verification
tier: reference
---

Open GBR never returns HTTP `200` with a hidden domain error on HTTP routes. Every HTTP failure uses **RFC 7807 `application/problem+json`** with a stable machine-readable `code` (except `POST /oauth/token`, which uses standard **RFC 6749** `{ error, error_description }`, and `/mcp`, which uses **JSON-RPC 2.0** error objects).

## Gateway, Ticketing & Mandate Codes

| HTTP | `code` | Surface | Cause & Recovery |
|---|---|---|---|
| `400` | `invalid_query` / `invalid_params` / `invalid_request` | Journey, Live, Web BFF | Malformed CRS code, date, `bbox`, or `returnDate < date`. Fix parameters to match schema. |
| `400` | `station_not_linked` | `/v1/tickets/{delay-repay,refund,change}`, `/v1/tickets/{refund,change}/quote`, `/v1/checkout/intents`, MCP | `boardAt` or `alightAt` is not joined to the ticket's sold `from`/`to` terminal by a fixed transfer link, or collapses both ends to the same station. Omit them on ordinary tickets or pass the diverted linked terminal from the journey's legs. |
| `403` | `forbidden` | `/v1/tickets/{issue,delay-repay,refund,change}`, MCP | Mandate verification failed (`missing_proof`, `not_covered`, `expired`, `replayed`, `rp_mismatch`). Re-approve with a passkey covering the exact route/UTN and integer pence cap. |
| `404` | `not_found` | All surfaces | Unknown station CRS, unobserved TD signalling area, or unmapped path. |
| `405` | `method_not_allowed` | Web BFF, `/mcp` | Wrong HTTP verb; check `Allow` response header. |
| `409` | `conflict` | `/v1/tickets/delay-repay` | `DelayUnknownError` (no confirmed delay yet) or `WrongTravelDayError` (ticket date does not match today's service). |
| `409` | `ticket_void` | `/v1/tickets/{refund,change}` | The ticket was already refunded or changed. |
| `409` | `advance_not_refundable`, `ticket_already_valid`, `nothing_to_refund`, `not_a_return`, `used_fare_unknown` | `/v1/tickets/refund` | The ticket cannot be refunded as asked. See [Refund or Change a Ticket](/docs/guides/refund-change-ticket). |
| `409` | `already_departed`, `new_train_departed`, `ticket_has_payouts` | `/v1/tickets/change` | The booked or the new train has left, or money was already paid back on the ticket. |
| `409` | `train_not_disrupted`, `other_train` | `/v1/tickets/{refund,change}` | The `serviceId` was on time, or is not the train the ticket was for. |
| `409` | `sale_record_incomplete` | `/v1/tickets/{refund,change}` | The sale did not record the train or the passengers, as with tickets sold before this was kept. Claim Delay Repay for a late train instead. |
| `404` | `no_such_fare` | `/v1/tickets/{issue,change}`, MCP | No train at that time sells that fare to that party. Nothing was sold and the Mandate was not used. Search again with the same `adults`, `children` and `railcard`, and send the `farePence` it returns. After a lost reply, ask for the order's status first. |
| `409` | `conflict` | `/v1/tickets/{issue,change}`, MCP | This order was placed with another signature. Send the Mandate it was first placed with, not one signed again. |
| `409` | `order_reconciling` | `/v1/tickets/{issue,change}`, MCP | The railway has not confirmed the ticket yet. Do not pay again: read `GET /v1/orders/{reconcileKey}/status` or call `rail_check_order_status`. Sending the same order again gives the same answer and never a second ticket. |
| `409` | `order_refunded` | `/v1/tickets/{issue,change}`, MCP | This order was refunded and will never have a ticket. Start a new order to buy again. |
| `404` | `order_not_found` | `/v1/orders/{reconcileKey}/status`, `/v1/orders/pickup`, MCP | No order has this key, or the `pickupSecret` is not the order's. |
| `404` | `assist_ticket_unknown` / `assist_not_found` | `/v1/assist*`, MCP | The ticket was not sold here or is not in this passenger's account, or it has no such request. |
| `409` | `assist_exists` / `assist_closed` / `assist_departed` / `assist_limit` | `/v1/assist*`, MCP | The leg already has a live request (change or cancel it), the request went unanswered or was cancelled (cancel it and ask again), the train has left, or the ticket has had its 20 requests. |
| `422` | `assist_wrong_journey` / `assist_nothing_needed` | `/v1/assist*`, MCP | `date` and `trains` must be the ticket's own journey, and at least one need or a note must be given. |
| `413` | `payload_too_large` | `/mcp`, write routes | Request body exceeded `64 KiB` (`16 KiB` on `/oauth/token`). |
| `503` | `gateway_unbound` | Web BFF local dev | Local `apps/web` running without `GATEWAY` binding; boot with `cf` / workerd topology for writes and live feeds. |
| `503` | `google_wallet_unavailable` | `/v1/tickets/google-wallet` | `GOOGLE_WALLET_ISSUER_ID` or `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY` is malformed. |

## Live Rail Engine Codes (`apps/live-ingest`)

| HTTP | `code` | Cause & Recovery |
|---|---|---|
| `429` | `live_stream_full` | Viewer cap (`2,000` global / `10` per IP) reached. Response sets `X-Live-Fallback: poll` — poll `GET /v1/live/snapshot` every 3 seconds. |
| `503` | `live_ingest_disabled` | `LIVE_INGEST_ENABLED` is not `"true"`. |
| `503` | `live_ingest_starting` | Container is booting; retry after `Retry-After`. |
| `503` | `live_ingest_unavailable` | Live engine unreachable (`Retry-After: 5`). |

## Public API Door & OAuth 2.1 Codes

| HTTP | `code` / `error` | Surface | Cause & Recovery |
|---|---|---|---|
| `401` | `unauthenticated` / `invalid_client` | `api.opengbr.sibylline.group` | Missing, expired, or invalid ES256 Bearer token (check `WWW-Authenticate` RFC 9728 metadata) or deleted/retired `client_id`. |
| `403` | `insufficient_scope` | Public API | Token lacks the route's required scope (`rail:read`, `live:read`, `account:read`, `tickets:read`) or a `bff` token called a passenger route. |
| `403` | `origin_not_allowed` / `origin_not_registered` | Public API / `OPTIONS` | `Origin` header does not exactly match an active app's registered `https://` origin. |
| `403` | `contact_unverified` / `client_suspended` | Public API | Verify the app's 6-digit contact code at `/developers` or contact the operator if suspended. |
| `400` / `401` | `invalid_request` / `invalid_client` / `invalid_grant` / `invalid_scope` | `POST /oauth/token` | RFC 6749 token exchange failure (expired/replayed code or refresh token, PKCE mismatch, bad `client_assertion` `jti`/`aud`/`exp`). |
| `429` | `slow_down` / `rate_limited` | `/oauth/token`, Public API | Edge rate limit exceeded; back off using `Retry-After`. |
| `503` | `sign_in_unset` / `temporarily_unavailable` | OAuth / Discovery | `OAUTH_ISSUER`, `API_ORIGIN`, or `OAUTH_JWT_SIGNING_KEY` is not configured on this deployment. |

## Accounts & Developer Portal Codes

- **Auth & Vault (`apps/accounts`):** `passenger_required` (`400` — a write on the site in a passenger's session does not name them), `unauthenticated` (`401`), `sign_in_refused` (`401`), `reauth_required` (`403` — sign in again within 15 minutes), `cross_site_request` (`403`), `passkey_not_found` (`404`), `passenger_changed` (`409` — the browser is signed in as someone else than the page showed; read `/api/account` again), `already_linked` (`409`), `last_way_in` (`409` — add another passkey first), `consent_required` (`409` — grant `assist_profile` consent first), `too_many_commutes` (`409`), `too_many_tickets` (`409`), `commute_refused` (`422`), `ticket_refused` (`422`).
- **Developer Registry (`apps/clients`):** `github_required` (`403`), `builder_closed` (`403`), `app_not_found` (`404`), `github_off` (`404`), `too_many_apps` (`409`), `mode_fixed` (`409`), `app_not_active` (`409`), `contact_confirmed` (`409`), `github_in_use` (`409`), `key_refused` (`422` — never include private `d` field), `loopback_refused` (`422`), `contact_refused` (`422`), `github_refused` (`422`).
- **Concierge (`apps/chat`):** `chat_budget_exhausted` (`429` — a conversation, account or daily limit is spent; wait for `Retry-After`), `chat_model_unconfigured` (`503` — no model is set up), `chat_unavailable` (`503`). A failure after the stream has begun arrives as its last frame: `{"error":{"code","message"}}`.

## MCP JSON-RPC 2.0 Codes (`POST /mcp`)

| JSON-RPC Code | HTTP Status | Meaning |
|---|---|---|
| `-32700` | `400` | Malformed JSON body. |
| `-32600` | `400` | Invalid JSON-RPC 2.0 envelope. |
| `-32601` | `200` | Unknown JSON-RPC method. |
| `-32602` | `200` | Unknown tool or invalid/extra tool arguments (Effect `Schema` failure). |
| `-32002` | `200` | Unknown MCP resource URI on `resources/read`. |
| `-32003` | `403` | Cryptographic Mandate verification failed closed before touching `open-gbr-tis`. |
| `-32603` | `200` | Upstream resource read failed. |
