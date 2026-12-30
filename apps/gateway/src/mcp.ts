import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema, resolveRequestId } from "@sibylline-labs/hera";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import { assessDelayRepay, BoardQuery } from "@open-gbr/darwin-ingest/contract";
import { CrsCode, formatGbp, mintPence, RailcardQuerySchema } from "@open-gbr/rail-core";
import {
  bookTicketWithMandate,
  IssueTicketRequest,
  queryCorridorSplit,
  verifyEticketWithTis,
  type BookingEnv,
  type BookTicketOptions,
} from "./booking.ts";
import { MandateVerificationError } from "./mandate.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;
const MAX_MCP_BODY_BYTES = 65_536;
const DEFAULT_DEPARTURE_ROWS = 10;

const TravelDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));

const SearchSplitArgs = Schema.Struct({
  from: CrsCode,
  to: CrsCode,
  date: Schema.optionalKey(TravelDate),
  departAfter: Schema.optionalKey(ClockTime),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  railcard: Schema.optionalKey(RailcardQuerySchema),
  throughOnly: Schema.optionalKey(Schema.Boolean),
});

const LiveDeparturesArgs = Schema.Struct({
  crs: CrsCode,
  to: Schema.optionalKey(CrsCode),
  rows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});

const InspectEticketArgs = Schema.Struct({
  utn: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{11}$/))),
  barcode: Schema.optionalKey(Schema.String.check(Schema.isMinLength(233), Schema.isMaxLength(300))),
  payload: Schema.optionalKey(Schema.String.check(Schema.isMinLength(233), Schema.isMaxLength(300))),
});

const CheckDelayRepayArgs = Schema.Struct({
  crs: CrsCode,
  farePence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
  to: Schema.optionalKey(CrsCode),
  rows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  ticket: Schema.optionalKey(Schema.Literals(["single", "return"])),
  scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
});

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  {
    name: "rail_search_split_tickets",
    description:
      "Search UK rail corridors via open-gbr-journey (RSPS5045/5046/5047) and compute the cheapest Condition 19 (NRCoT) £0-fee split-ticket itinerary in exact integer pence.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", pattern: "^[A-Z]{3}$", description: "Origin 3-letter CRS code (e.g. PAD, KGX, EUS)" },
        to: { type: "string", pattern: "^[A-Z]{3}$", description: "Destination 3-letter CRS code (e.g. CDF, BRI, EDB)" },
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Optional travel date (YYYY-MM-DD)" },
        departAfter: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Optional earliest departure time (HH:MM)" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "Optional maximum journeys to evaluate (1-20)" },
        railcard: { type: "string", description: "Optional Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM)" },
        throughOnly: { type: "boolean", description: "Restrict search to direct through-tickets only" },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_live_departures",
    description:
      "Query live or fixture National Rail Darwin departure boards via the darwin-ingest service binding.",
    inputSchema: {
      type: "object",
      properties: {
        crs: { type: "string", pattern: "^[A-Z]{3}$", description: "Departure station 3-letter CRS code" },
        to: { type: "string", pattern: "^[A-Z]{3}$", description: "Optional destination station filter CRS code" },
        rows: { type: "integer", minimum: 1, maximum: 20, description: "Number of departures to return (1-20)" },
      },
      required: ["crs"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_book_with_mandate",
    description:
      "Verify a passkey-signed @sibylline-labs/mandate spend cap (rail:ticket_issue with max_pence & crs_route), issue and fulfil via open-gbr-tis TisEntrypoint RPC into TisLedger DO, and return a real RSPS3001 Type 06 + RSPS3030 eTicket with Delay Repay status. Fails closed (403) before touching TIS on invalid, expired, wrong-route, or over-budget mandates.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", pattern: "^[A-Z]{3}$", description: "Origin 3-letter CRS code" },
        to: { type: "string", pattern: "^[A-Z]{3}$", description: "Destination 3-letter CRS code" },
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Optional travel date (YYYY-MM-DD)" },
        departAfter: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "Optional earliest departure time (HH:MM)" },
        railcard: { type: "string", description: "Optional Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM)" },
        farePence: {
          type: "integer",
          minimum: 0,
          description: "Optional explicit integer fare in pence (defaults to cheapest split fare from open-gbr-journey)",
        },
        couponType: {
          type: "string",
          enum: ["single", "season", "outward", "return"],
          description: "RSPS3001 coupon type (default: single)",
        },
        scheme: {
          type: "string",
          enum: ["dr15", "dr30"],
          description: "Delay Repay scheme for live corridor assessment (default: dr15)",
        },
        mandate: {
          type: "object",
          description: "Passkey-signed @sibylline-labs/mandate mandate-proof@1 bundle",
        },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_inspect_eticket",
    description:
      "Cryptographically verify and decode a 233-character RSPS3001 v03-00 Type 06 eTicket barcode via open-gbr-tis TisEntrypoint.verifyEticket RPC, rejecting tampered payloads or live TOC issuer impersonation.",
    inputSchema: {
      type: "object",
      properties: {
        utn: { type: "string", pattern: "^[A-Za-z0-9]{11}$", description: "Optional 11-character UTN to cross-check against the signed barcode" },
        barcode: { type: "string", minLength: 233, maxLength: 300, description: "233-character RSPS3001 v03-00 Type 06 barcode string" },
        payload: { type: "string", minLength: 233, maxLength: 300, description: "Alias for barcode (233-character RSPS3001 Type 06 barcode)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_check_delay_repay",
    description:
      "Evaluate UK Delay Repay (DR15 or DR30) compensation in exact integer pence against live Darwin departures for a station and ticket fare.",
    inputSchema: {
      type: "object",
      properties: {
        crs: { type: "string", pattern: "^[A-Z]{3}$", description: "Origin station 3-letter CRS code" },
        farePence: { type: "integer", minimum: 0, description: "Single-leg fare in integer pence" },
        to: { type: "string", pattern: "^[A-Z]{3}$", description: "Optional calling station CRS filter" },
        rows: { type: "integer", minimum: 1, maximum: 20, description: "Number of services to inspect (1-20)" },
        ticket: { type: "string", enum: ["single", "return"], description: "Single or return ticket (default: single)" },
        scheme: { type: "string", enum: ["dr15", "dr30"], description: "Delay Repay scheme (default: dr15)" },
      },
      required: ["crs", "farePence"],
      additionalProperties: false,
    },
  },
];

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wantsOnlyEventStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/event-stream") && !accept.includes("application/json");
}

function mcpResponse(
  request: Request,
  body: unknown,
  status: number,
  sessionId?: string,
): Response {
  const headers = new Headers();
  if (sessionId !== undefined) {
    headers.set("mcp-session-id", sessionId);
  }
  if (status === 200 && wantsOnlyEventStream(request)) {
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { status, headers });
  }
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonRpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

function jsonRpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function toolSuccess(structuredContent: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError: false,
  };
}

function toolFailure(error: { readonly code: string; readonly status: number; readonly message: string }) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error }) }],
    structuredContent: { error },
    isError: true,
  };
}

function readMcpBody(request: Request): Effect.Effect<Uint8Array, HeraError> {
  return Effect.gen(function* () {
    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > MAX_MCP_BODY_BYTES) {
        return yield* HeraError.payloadTooLarge();
      }
    }
    const bytes = yield* Effect.tryPromise({
      try: async () => new Uint8Array(await request.arrayBuffer()),
      catch: () => HeraError.badRequest("Unable to read MCP request body"),
    });
    if (bytes.byteLength > MAX_MCP_BODY_BYTES) {
      return yield* HeraError.payloadTooLarge();
    }
    return bytes;
  });
}

function extractErrorInfo(err: unknown): {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly reason?: string;
  readonly check?: string;
} {
  if (err instanceof MandateVerificationError) {
    return {
      status: 403,
      code: "forbidden",
      message: err.publicMessage,
      reason: err.reason,
      ...(err.check === undefined ? {} : { check: err.check }),
    };
  }
  if (HeraError.is(err)) {
    return {
      status: err.status,
      code: err.code,
      message: err.publicMessage,
    };
  }
  if (HeraError.isDefinedError(err)) {
    const rec = err as unknown as {
      readonly status?: number;
      readonly httpStatus?: number;
      readonly code?: string;
      readonly publicMessage?: string;
    };
    return {
      status: rec.httpStatus ?? rec.status ?? 400,
      code: rec.code ?? "invalid_request",
      message: rec.publicMessage ?? "Tool execution failed",
    };
  }
  return {
    status: 503,
    code: "internal_unavailable",
    message: "Tool execution failed",
  };
}

function runToolEffect<A, E>(
  request: Request,
  id: JsonRpcId,
  sessionId: string | undefined,
  eff: Effect.Effect<A, E>,
) {
  return eff.pipe(
    Effect.map((data) => mcpResponse(request, jsonRpcResult(id, toolSuccess(data)), 200, sessionId)),
    Effect.catch((err) => {
      const info = extractErrorInfo(err);
      if (info.status === 403) {
        return Effect.succeed(
          mcpResponse(
            request,
            jsonRpcError(id, -32003, info.message, {
              status: 403,
              code: info.code,
              ...(info.reason === undefined ? {} : { reason: info.reason }),
              ...(info.check === undefined ? {} : { check: info.check }),
            }),
            403,
            sessionId,
          ),
        );
      }
      return Effect.succeed(mcpResponse(request, jsonRpcResult(id, toolFailure(info)), 200, sessionId));
    }),
  );
}

/**
 * Streamable HTTP MCP server mounted at `/mcp` (`POST`, `GET` 405, `DELETE` 204).
 * Wires all 5 UK rail tools over Hera routes, service bindings, and Mandate verification.
 */
export function makeMcpHandler(
  getEnv: () => BookingEnv,
  options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {},
) {
  const readDarwinBoard = Hera.fn("Gateway.Mcp.readDarwinBoard")(function* (input: {
    readonly crs: CrsCode;
    readonly to?: CrsCode;
    readonly rows?: number;
  }) {
    const binding = getEnv().DARWIN;
    if (binding === undefined) {
      return yield* HeraError.serviceUnavailable("Darwin departure binding is not configured");
    }
    const darwin = rpcBoundary(
      { to: "srn:door:open-gbr-darwin-ingest/board", in: ["srn:obj:darwin/board-query#raw"] },
      () => binding,
      { service: "darwin" },
    );
    const query = yield* HeraSchema.decode(BoardQuery, {
      crs: input.crs,
      ...(input.to === undefined ? {} : { to: input.to }),
      rows: input.rows ?? DEFAULT_DEPARTURE_ROWS,
    });
    return yield* darwin.board(query);
  });

  const callTool = (
    name: string,
    rawArgs: unknown,
    request: Request,
    rawBody: Uint8Array,
    id: JsonRpcId,
    sessionId: string | undefined,
  ) =>
    Effect.gen(function* () {
      const args = rawArgs === undefined ? {} : rawArgs;

      switch (name) {
        case "rail_search_split_tickets": {
          const decoded = yield* HeraSchema.decode(SearchSplitArgs, args).pipe(
            Effect.map((v) => ({ ok: true as const, value: v })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
          );
          if (!decoded.ok) {
            return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
          }
          return yield* runToolEffect(request, id, sessionId, queryCorridorSplit(getEnv, decoded.value));
        }

        case "rail_live_departures": {
          const decoded = yield* HeraSchema.decode(LiveDeparturesArgs, args).pipe(
            Effect.map((v) => ({ ok: true as const, value: v })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
          );
          if (!decoded.ok) {
            return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
          }
          return yield* runToolEffect(request, id, sessionId, readDarwinBoard(decoded.value));
        }

        case "rail_book_with_mandate": {
          const decoded = yield* HeraSchema.decode(IssueTicketRequest, args).pipe(
            Effect.map((v) => ({ ok: true as const, value: v })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
          );
          if (!decoded.ok) {
            return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
          }
          return yield* runToolEffect(
            request,
            id,
            sessionId,
            bookTicketWithMandate(getEnv, decoded.value, {
              ...options,
              httpRequest: request,
              rawBody,
            }),
          );
        }

        case "rail_inspect_eticket": {
          const decoded = yield* HeraSchema.decode(InspectEticketArgs, args).pipe(
            Effect.map((v) => ({ ok: true as const, value: v })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
          );
          const barcode233 = decoded.ok ? (decoded.value.barcode ?? decoded.value.payload) : undefined;
          if (!decoded.ok || barcode233 === undefined) {
            return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
          }
          return yield* runToolEffect(
            request,
            id,
            sessionId,
            verifyEticketWithTis(getEnv, {
              barcode233,
              ...(decoded.value.utn === undefined ? {} : { utn: decoded.value.utn }),
            }),
          );
        }

        case "rail_check_delay_repay": {
          const decoded = yield* HeraSchema.decode(CheckDelayRepayArgs, args).pipe(
            Effect.map((v) => ({ ok: true as const, value: v })),
            Effect.catch(() => Effect.succeed({ ok: false as const })),
          );
          if (!decoded.ok) {
            return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
          }
          return yield* runToolEffect(
            request,
            id,
            sessionId,
            Effect.gen(function* () {
              const singleLegPence = yield* mintPence(decoded.value.farePence);
              const ticket = {
                singleLegPence,
                isReturnTicket: decoded.value.ticket === "return",
                scheme: decoded.value.scheme ?? "dr15",
              } as const;
              const board = yield* readDarwinBoard({
                crs: decoded.value.crs,
                ...(decoded.value.to === undefined ? {} : { to: decoded.value.to }),
                ...(decoded.value.rows === undefined ? {} : { rows: decoded.value.rows }),
              });
              return {
                ...board,
                ticket: {
                  ...ticket,
                  singleLegDisplay: formatGbp(singleLegPence),
                },
                notice: "Estimate only. The operator decides a claim on the actual arrival time.",
                services: board.services.map((service) => ({
                  ...service,
                  delayRepay:
                    service.delay === null
                      ? null
                      : (() => {
                          const assessed = assessDelayRepay(service.delay, ticket);
                          return {
                            ...assessed,
                            refundDisplay: formatGbp(assessed.refundPence),
                          };
                        })(),
                })),
              };
            }),
          );
        }

        default:
          return mcpResponse(request, jsonRpcError(id, -32602, "Unknown MCP tool"), 200, sessionId);
      }
    });

  const postMcp = Hera.publicRoute({
    name: "Gateway.mcp",
    method: "POST",
    path: "/mcp",
    service: "open-gbr-gateway",
    handler: ({ request, requestId }) =>
      Effect.gen(function* () {
        const rawBody = yield* readMcpBody(request);
        let parsed: unknown;
        try {
          parsed = JSON.parse(new TextDecoder().decode(rawBody));
        } catch {
          return mcpResponse(request, jsonRpcError(null, -32700, "Parse error"), 400);
        }

        if (
          !isRecord(parsed) ||
          parsed.jsonrpc !== "2.0" ||
          typeof parsed.method !== "string" ||
          parsed.method.length === 0
        ) {
          return mcpResponse(request, jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request"), 400);
        }

        const msg = parsed as unknown as JsonRpcRequest;
        const incomingSession = request.headers.get("mcp-session-id") ?? undefined;

        // JSON-RPC notification (no id): Streamable HTTP returns 202 Accepted with empty body.
        if (msg.id === undefined) {
          const headers = new Headers();
          if (incomingSession !== undefined) headers.set("mcp-session-id", incomingSession);
          return new Response(null, { status: 202, headers });
        }

        const id: JsonRpcId =
          typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null
            ? msg.id
            : null;

        switch (msg.method) {
          case "initialize": {
            const sessionId = incomingSession ?? `mcp_${requestId}`;
            return mcpResponse(
              request,
              jsonRpcResult(id, {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: "open-gbr-gateway", version: "0.1.0" },
              }),
              200,
              sessionId,
            );
          }

          case "ping":
            return mcpResponse(request, jsonRpcResult(id, {}), 200, incomingSession);

          case "tools/list":
            return mcpResponse(request, jsonRpcResult(id, { tools: MCP_TOOLS }), 200, incomingSession);

          case "tools/call": {
            if (!isRecord(msg.params) || typeof msg.params.name !== "string") {
              return mcpResponse(
                request,
                jsonRpcError(id, -32602, "tools/call requires params.name"),
                200,
                incomingSession,
              );
            }
            return yield* callTool(
              msg.params.name,
              msg.params.arguments,
              request,
              rawBody,
              id,
              incomingSession,
            );
          }

          default:
            return mcpResponse(request, jsonRpcError(id, -32601, "Method not found"), 200, incomingSession);
        }
      }),
  });

  const deleteMcp = Hera.publicRoute({
    name: "Gateway.mcpDelete",
    method: "DELETE",
    path: "/mcp",
    service: "open-gbr-gateway",
    handler: () => Effect.succeed(new Response(null, { status: 204 })),
  });

  const router = Hera.router([postMcp, deleteMcp]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
