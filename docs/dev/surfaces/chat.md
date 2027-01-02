# Defect classes: chat

What to check on a change to the `chat` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#concierge-appschat) and the concierge suites
(`apps/chat/test/`, `apps/gateway/test/chat.test.ts`, `tests/e2e/chat.e2e.test.ts`).

## H1: Spend before reservation, or a limit that fails open

**Shape:** a model round or tool batch runs before `reserve` answers, one of the three limits is read
outside the transaction that counts, a failed or unsettled round is given back in full, or a
blank, malformed or zero `CHAT_DAILY_BUDGET_PENCE` lets a turn through (unset is 500).

**Why it kills:** anyone on the internet can run up the operator's model bill without an account.

**Fingerprint:** `apps/chat/src/budget-do.ts`, `turn.ts` or `env.ts` calling the model outside
`reserve`, splitting the check from the count, or defaulting a setting that does not parse.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/chat/test/budget.test.ts` and `apps/chat/test/turn.test.ts`.

## H2: Concierge reaches money or a mutating tool

**Shape:** a client, binding or RPC to `open-gbr-tis`, a money door on the chat Worker, or a tenth
tool, or a tool that changes something, in `ReadOnlyToolName`.

**Why it kills:** text written by a stranger, or returned by a tool, could then spend a passenger's
money with no signature.

**Fingerprint:** `apps/chat/pragma.ts`, `apps/chat/cloudflare.config.ts` or
`packages/rail-tools/src/catalog.ts` gaining a binding or tool, or a widened dispatcher type.

**Typical severity:** critical.

**Check mode:** deterministic. `bunx pragma lint . --strict` and `bun run typecheck`.

## H3: Offer taken from model text

**Shape:** a `MandateActionProposal` whose route, price, ticket or cap comes from the model's words or
arguments and not from a tool result or the passenger's own ticket, or a price that is not whole pence.

**Why it kills:** a prompt injection becomes a believable request to sign for the wrong train or sum.

**Fingerprint:** `apps/chat/src/proposal.ts` or `turn.ts` reading message text or tool arguments into
`maxPence`, `scope`, `ticketUtn` or an estimated refund, or dividing money.

**Typical severity:** high.

**Check mode:** deterministic. `apps/chat/test/turn.test.ts`.

## H4: Passenger named by the request body

**Shape:** a user id, account key, Railcard, ticket or assist flag accepted from the page, a session
not read again for this request, or an accounts outage treated as a guest.

**Why it kills:** one passenger reads another's tickets through the concierge, or escapes their own
daily limit.

**Fingerprint:** `apps/gateway/src/chat.ts` or `apps/web/src/server/chat.ts` spreading the body, or
catching an accounts error other than `unauthenticated`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/gateway/test/chat.test.ts` and `apps/web/test/server.test.ts`.

## H5: Conversation or personal data leaks to a log or the model

**Shape:** message text, a ticket number, a model's words or a key in a log line or error; a barcode,
ticket number or accessibility need in the model's prompt.

**Why it kills:** travel and health data leaves the site for a log store or a model vendor.

**Fingerprint:** `apps/chat/src/log.ts`, `prompt.ts`, `model.ts` or `turn.ts` logging a cause or
input, or adding a vault field to the prompt.

**Typical severity:** high.

**Check mode:** deterministic. `apps/chat/test/turn.test.ts` and `tests/e2e/chat.e2e.test.ts`.

## H6: Missing model setting answered anyway

**Shape:** an unset or malformed key, address, price or mode that falls back to another model, to the
deterministic mode or to a free turn.

**Why it kills:** hides a broken deployment, and with a wrong price makes the daily limit meaningless.

**Fingerprint:** `apps/chat/src/model.ts` or `env.ts` supplying a default where the setting is blank.

**Typical severity:** medium.

**Check mode:** deterministic. `apps/chat/test/turn.test.ts`.

## H7: Concierge tool set grows past its closed list

**Shape:** a name in `CHAT_TOOLS` (`apps/chat/src/tool-names.ts`) beyond the nine rail tools and
`rail_lookup_policy`, or a tool there that changes something. This is H2 for the concierge's own list.

**Why it kills:** text written by a stranger, or returned by a tool, could then spend a passenger's
money with no signature.

**Fingerprint:** `apps/chat/src/tool-names.ts` gaining a name, or `ChatToolName` widened.

**Typical severity:** critical.

**Check mode:** deterministic. `bun run typecheck` and `bun run threat-sim` (`S8`).

## H8: Aftercare lookup leaks notes, pickup secrets, or trusts untrusted quotes

**Shape:** an Aftercare read-only lookup (`rail_get_assist_status`, `rail_check_order_status`,
`rail_quote_refund`, `rail_quote_change`) opens a direct `open-gbr-tis` binding from `apps/chat`,
accepts `aftercare` from `ChatRequest`, forwards Passenger Assist `notes`/`needs` or an order's
`pickupSecret` to `apps/chat` or the model, or emits a `rail:ticket_refund` / `rail:ticket_change`
`MandateActionProposal` whose cap is not read from the gateway-verified integer-pence quote.

**Why it kills:** prompt injection or a forged request body could leak health notes, steal an order's
ticket pickup secret, or trick a passenger into signing an inflated change/refund cap.

**Fingerprint:** `apps/chat/pragma.ts` or `apps/chat/cloudflare.config.ts` gaining a `TIS` binding,
`ChatRequest` adding `aftercare`, `ChatAssistItem` adding `notes`/`needs`, `PRIVATE` in
`apps/chat/src/tools.ts` dropping `requestId`/`reconcileKey`/`notes`/`needs`, or `proposal.ts` /
`OfferCard.tsx` trusting model arguments or `offer.scope`.

**Typical severity:** critical.

**Check mode:** deterministic. `bunx pragma lint . --strict`, `bun run threat-sim` (`S8`),
`apps/chat/test/turn.test.ts`, and `tests/e2e/chat.e2e.test.ts`.
