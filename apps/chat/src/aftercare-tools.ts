/**
 * Four read-only Aftercare lookup tools backed by gateway-verified facts (`AftercareSnapshot`).
 *
 * Invariants:
 *  - `open-gbr-chat` holds zero `open-gbr-tis` bindings and zero money doors.
 *  - Every status, amount and cap returned here comes strictly from `open-gbr-gateway`'s verified TIS reads, never from model text.
 */
import { formatGbp, pence, type Pence } from "@open-gbr/rail-core";
import type { ToolDefinition } from "@open-gbr/rail-tools";
import { Effect, Option, Schema } from "effect";
import type { AftercareSnapshot, ChatAssistItem, ChatChangeLeg, ChatOrderLookup } from "./contract.ts";

export const AFTERCARE_TOOL_NAMES = [
  "rail_get_assist_status",
  "rail_check_order_status",
  "rail_quote_refund",
  "rail_quote_change",
] as const;
export type AftercareToolName = (typeof AFTERCARE_TOOL_NAMES)[number];

export const isAftercareToolName = (name: string): name is AftercareToolName =>
  (AFTERCARE_TOOL_NAMES as readonly string[]).includes(name);

export const AFTERCARE_TOOLS: ReadonlyArray<ToolDefinition<AftercareToolName>> = [
  {
    name: "rail_get_assist_status",
    description:
      "Read-only status of the signed-in passenger's Passenger Assist requests (submitted, confirmed, amended, pending_timeout with turn-up-and-go rights, or cancelled). Cannot book, amend or cancel assistance.",
    inputSchema: {
      type: "object",
      properties: {
        utn: { type: "string", pattern: "^[A-Z0-9]{11}$", description: "Optional 11-character ticket UTN" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_check_order_status",
    description:
      "Read-only Slide 11 reconciliation status for an indeterminate or pending ticket order (pending, reconciling, issued, needs_review, resolved_retry, resolved_refund, refused, or unknown). Never returns a ticket, barcode or pickup secret.",
    inputSchema: {
      type: "object",
      properties: {
        reconcileKey: {
          type: "string",
          pattern: "^[A-Za-z0-9:_-]{16,256}$",
          description: "Optional order reconcileKey when the passenger provided one",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_quote_refund",
    description:
      "Read-only integer-pence refund quote for the signed-in passenger's live ticket from the ticketing ledger. Moves nothing and never executes a refund; the page shows a Mandate card for the passenger to sign.",
    inputSchema: {
      type: "object",
      properties: {
        utn: { type: "string", pattern: "^[A-Z0-9]{11}$", description: "Optional 11-character ticket UTN" },
        outwardUsed: { type: "boolean", description: "True when the outward half of a return ticket was travelled" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_quote_change",
    description:
      "Read-only integer-pence booking change quote for moving the signed-in passenger's live ticket to another train on the same route. Moves nothing and holds no seat; the page shows a Mandate card for the passenger to sign.",
    inputSchema: {
      type: "object",
      properties: {
        utn: { type: "string", pattern: "^[A-Z0-9]{11}$", description: "Optional 11-character ticket UTN" },
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Optional replacement travel date (YYYY-MM-DD)" },
        departs: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Optional replacement departure time (HH:MM)" },
        ticketCode: { type: "string", pattern: "^[A-Z0-9]{3}$", description: "Optional 3-character replacement ticket code" },
      },
      additionalProperties: false,
    },
  },
];

export interface AssistStatusResult {
  readonly utn: string;
  readonly requests: readonly ChatAssistItem[];
}

export interface OrderStatusResult {
  readonly reconcileKey: string;
  readonly status: Extract<ChatOrderLookup, { readonly ok: true }>["status"];
  readonly updatedAt?: string;
}

export interface RefundQuoteResult {
  readonly utn: string;
  readonly from: string;
  readonly to: string;
  readonly boardAt?: string;
  readonly alightAt?: string;
  readonly circumstance: "passenger_choice" | "disruption" | "abandoned_journey";
  readonly outwardUsed: boolean;
  readonly serviceId: string | null;
  readonly farePence: Pence;
  readonly alreadyPaidPence: Pence;
  readonly usedOutwardPence: Pence;
  readonly grossPence: Pence;
  readonly adminFeePence: Pence;
  readonly netPence: Pence;
  readonly netDisplay: string;
  readonly maxPence: Pence;
}

export interface ChangeQuoteResult {
  readonly utn: string;
  readonly from: string;
  readonly to: string;
  readonly boardAt?: string;
  readonly alightAt?: string;
  readonly crsRoute: string;
  readonly date: string;
  readonly departs: string;
  readonly arrives: string;
  readonly ticketCode: string;
  readonly ticketName: string;
  readonly travelClass: "standard" | "first";
  readonly restrictionCode?: string;
  readonly legs?: readonly ChatChangeLeg[];
  readonly circumstance: "passenger_choice" | "disruption" | "abandoned_journey";
  readonly serviceId: string | null;
  readonly oldFarePence: Pence;
  readonly newFarePence: Pence;
  readonly fareDifferencePence: Pence;
  readonly adminFeePence: Pence;
  readonly totalDuePence: Pence;
  readonly totalDueDisplay: string;
  readonly maxPence: Pence;
}

export interface AftercareToolResults {
  readonly rail_get_assist_status: AssistStatusResult;
  readonly rail_check_order_status: OrderStatusResult;
  readonly rail_quote_refund: RefundQuoteResult;
  readonly rail_quote_change: ChangeQuoteResult;
}

export type AftercareAnswer<N extends AftercareToolName = AftercareToolName> =
  | { readonly ok: true; readonly tool: N; readonly data: AftercareToolResults[N]; readonly provenance: "live" }
  | { readonly ok: false; readonly tool: N; readonly code: string; readonly message: string };

const UtnArg = Schema.Struct({ utn: Schema.optionalKey(Schema.String) });
const OrderArg = Schema.Struct({ reconcileKey: Schema.optionalKey(Schema.String) });
const RefundArg = Schema.Struct({
  utn: Schema.optionalKey(Schema.String),
  outwardUsed: Schema.optionalKey(Schema.Boolean),
});
const ChangeArg = Schema.Struct({
  utn: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
  departs: Schema.optionalKey(Schema.String),
  ticketCode: Schema.optionalKey(Schema.String),
});

const decode = <S extends Schema.Decoder<unknown>>(schema: S, args: unknown): S["Type"] | null =>
  Option.getOrNull(Schema.decodeUnknownOption(schema)(args === undefined || args === null ? {} : args));

const invalidArgs = <N extends AftercareToolName>(tool: N): AftercareAnswer<N> => ({
  ok: false,
  tool,
  code: "invalid_arguments",
  message: "Those lookup parameters were not valid",
});

type RowErr = { readonly ok: false; readonly code: string; readonly message: string };
type Row = { readonly ok: true } | RowErr;
type UtnRow = { readonly ok: true; readonly utn: string } | (RowErr & { readonly utn: string });
type OkOf<R> = Extract<R, { readonly ok: true }>;
type Fail<N extends AftercareToolName> = Extract<AftercareAnswer<N>, { readonly ok: false }>;

function pickEntry<N extends AftercareToolName, R extends Row>(
  tool: N,
  rows: readonly R[] | undefined,
  key: string | undefined,
  keyOf: (item: R) => string | undefined,
  code: string,
  message: string,
): OkOf<R> | Fail<N> {
  const list = rows ?? [];
  const entry = key === undefined ? (list.length === 1 ? list[0] : undefined) : list.find((item) => keyOf(item) === key);
  if (entry === undefined) return { ok: false, tool, code, message };
  return entry.ok ? (entry as OkOf<R>) : { ok: false, tool, code: entry.code, message: entry.message };
}

function pickScopedQuote<N extends AftercareToolName, R extends UtnRow>(
  tool: N,
  rows: readonly R[] | undefined,
  utn: string | undefined,
  match: (okRows: readonly OkOf<R>[]) => OkOf<R> | undefined,
  code: string,
  message: string,
): OkOf<R> | Fail<N> {
  const list = rows ?? [];
  const scoped = utn !== undefined ? list.filter((item) => item.utn === utn) : new Set(list.map((item) => item.utn)).size === 1 ? list : [];
  const okRows = scoped.filter((item): item is OkOf<R> => item.ok);
  const matched = match(okRows);
  if (matched !== undefined) return matched;
  const failed = okRows.length === 0 ? scoped.find((item) => !item.ok) : undefined;
  return failed !== undefined && !failed.ok ? { ok: false, tool, code: failed.code, message: failed.message } : { ok: false, tool, code, message };
}

function assistStatus(args: unknown, aftercare: AftercareSnapshot | undefined): AftercareAnswer<"rail_get_assist_status"> {
  const asked = decode(UtnArg, args);
  if (asked === null) return invalidArgs("rail_get_assist_status");
  const entry = pickEntry("rail_get_assist_status", aftercare?.assist, asked.utn, (item) => item.utn,
    "assist_unavailable", "Sign in and save your ticket to your wallet, or check Passenger Assist on My Tickets");
  if (!entry.ok) return entry;
  return { ok: true, tool: "rail_get_assist_status", provenance: "live", data: { utn: entry.utn, requests: entry.requests } };
}

function orderStatusTool(args: unknown, aftercare: AftercareSnapshot | undefined): AftercareAnswer<"rail_check_order_status"> {
  const asked = decode(OrderArg, args);
  if (asked === null) return invalidArgs("rail_check_order_status");
  const entry = pickEntry("rail_check_order_status", aftercare?.orders, asked.reconcileKey, (item) => item.reconcileKey,
    "order_not_found", "No pending order reference was found. Open My Tickets or send your order reference");
  if (!entry.ok) return entry;
  return {
    ok: true,
    tool: "rail_check_order_status",
    provenance: "live",
    data: {
      reconcileKey: entry.reconcileKey,
      status: entry.status,
      ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
    },
  };
}

function refundQuoteTool(args: unknown, aftercare: AftercareSnapshot | undefined): AftercareAnswer<"rail_quote_refund"> {
  const asked = decode(RefundArg, args);
  if (asked === null) return invalidArgs("rail_quote_refund");
  const matched = pickScopedQuote("rail_quote_refund", aftercare?.refundQuotes, asked.utn,
    (okRows) => okRows.find((item) => asked.outwardUsed === undefined || item.outwardUsed === asked.outwardUsed),
    "refund_quote_unavailable", "Sign in and save your ticket to your wallet, or check Refund on My Tickets");
  if (!matched.ok) return matched;
  const netPence = pence(matched.netPence);
  return {
    ok: true,
    tool: "rail_quote_refund",
    provenance: "live",
    data: {
      utn: matched.utn,
      from: matched.from,
      to: matched.to,
      ...(matched.boardAt === undefined ? {} : { boardAt: matched.boardAt }),
      ...(matched.alightAt === undefined ? {} : { alightAt: matched.alightAt }),
      circumstance: matched.circumstance,
      outwardUsed: matched.outwardUsed,
      serviceId: matched.serviceId,
      farePence: pence(matched.farePence),
      alreadyPaidPence: pence(matched.alreadyPaidPence),
      usedOutwardPence: pence(matched.usedOutwardPence),
      grossPence: pence(matched.grossPence),
      adminFeePence: pence(matched.adminFeePence),
      netPence,
      netDisplay: formatGbp(netPence),
      maxPence: pence(matched.maxPence),
    },
  };
}

function changeQuoteTool(args: unknown, aftercare: AftercareSnapshot | undefined): AftercareAnswer<"rail_quote_change"> {
  const asked = decode(ChangeArg, args);
  if (asked === null) return invalidArgs("rail_quote_change");
  const matched = pickScopedQuote("rail_quote_change", aftercare?.changeQuotes, asked.utn, (okRows) => {
    const matching = okRows.filter(
      (item) => (asked.date === undefined || item.date === asked.date) && (asked.ticketCode === undefined || item.ticketCode === asked.ticketCode),
    );
    const askedDeparts = asked.departs;
    return askedDeparts === undefined
      ? matching[0]
      : matching.find((item) => item.departs === askedDeparts) ?? matching.find((item) => item.departs >= askedDeparts);
  }, "change_quote_unavailable", "No verified change quote matched that ticket, date, time or fare. Ask for the train you want, or check Change on My Tickets");
  if (!matched.ok) return matched;
  const totalDuePence = pence(matched.totalDuePence);
  return {
    ok: true,
    tool: "rail_quote_change",
    provenance: "live",
    data: {
      utn: matched.utn,
      from: matched.from,
      to: matched.to,
      ...(matched.boardAt === undefined ? {} : { boardAt: matched.boardAt }),
      ...(matched.alightAt === undefined ? {} : { alightAt: matched.alightAt }),
      crsRoute: matched.crsRoute,
      date: matched.date,
      departs: matched.departs,
      arrives: matched.arrives,
      ticketCode: matched.ticketCode,
      ticketName: matched.ticketName,
      travelClass: matched.travelClass,
      ...(matched.restrictionCode === undefined ? {} : { restrictionCode: matched.restrictionCode }),
      ...(matched.legs === undefined ? {} : { legs: matched.legs }),
      circumstance: matched.circumstance,
      serviceId: matched.serviceId,
      oldFarePence: pence(matched.oldFarePence),
      newFarePence: pence(matched.newFarePence),
      fareDifferencePence: pence(matched.fareDifferencePence),
      adminFeePence: pence(matched.adminFeePence),
      totalDuePence,
      totalDueDisplay: formatGbp(totalDuePence),
      maxPence: pence(matched.maxPence),
    },
  };
}

/** Runs one read-only Aftercare lookup strictly against the gateway-verified snapshot. */
export const runAftercareTool = (
  tool: AftercareToolName,
  args: unknown,
  aftercare: AftercareSnapshot | undefined,
): Effect.Effect<AftercareAnswer> => {
  switch (tool) {
    case "rail_get_assist_status":
      return Effect.succeed(assistStatus(args, aftercare));
    case "rail_check_order_status":
      return Effect.succeed(orderStatusTool(args, aftercare));
    case "rail_quote_refund":
      return Effect.succeed(refundQuoteTool(args, aftercare));
    case "rail_quote_change":
      return Effect.succeed(changeQuoteTool(args, aftercare));
  }
};
