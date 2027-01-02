import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import { LIVE_PATHS } from "@open-gbr/live-ingest/contract";
import { RAILCARD_CODES, RAILCARD_RULES } from "@open-gbr/rail-core";
import {
  getLiveJson,
  InvalidToolArgumentsError,
  isReadOnlyToolName,
  type RailReadPorts,
  runReadOnlyTool,
} from "@open-gbr/rail-tools";
import { AssistRead, AssistTicketAsk, readAssistFor, requestAssistFor, type AssistDoor } from "./assist.ts";
import {
  bookTicketWithMandate,
  type BookTicketOptions,
  claimDelayRepay,
  DelayRepayClaim,
  IssueTicketRequest,
  openBarcodeWithTis,
} from "./booking.ts";
import {
  type AftercareDoor,
  ChangeQuoteRequest,
  ChangeTicketRequest,
  changeTicket,
  quoteTicketChange,
  quoteTicketRefund,
  RefundQuoteRequest,
  RefundTicketRequest,
  refundTicket,
} from "./aftercare.ts";
import type { CollectOrderRequest } from "../../tis/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import { MCP_RESOURCES, MCP_TOOLS } from "./mcp-catalog.ts";
import { collectOrder, type OrderLimitEnv, OrderQuestion, orderStatus } from "./orders.ts";
import { MandateVerificationError } from "./mandate.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;
const MAX_MCP_BODY_BYTES = 65_536;

/** The delay is read from Darwin, so a caller who sends one, or any other stray key, is refused. */
const CLAIM_KEYS: ReadonlySet<string> = new Set(Object.keys(DelayRepayClaim.fields));

export { MCP_RESOURCES, MCP_TOOLS, type McpResourceDefinition, type McpToolDefinition } from "./mcp-catalog.ts";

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

function toolFailure(error: {
  readonly code: string;
  readonly status: number;
  readonly message: string;
  readonly reconcileKey?: string;
  readonly pickupSecret?: string;
}) {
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

function invalidArguments(request: Request, id: JsonRpcId, sessionId: string | undefined) {
  return mcpResponse(request, jsonRpcError(id, -32602, "Invalid tool arguments"), 200, sessionId);
}

const decodeArgs = <S extends Schema.Decoder<unknown>>(schema: S, args: unknown) =>
  HeraSchema.decode(schema, args === undefined ? {} : args).pipe(Effect.mapError(() => new InvalidToolArgumentsError({})));

/** A failure that may still end in a ticket says what to ask about and collect it with. After a clear no there is nothing to ask. */
const openOrder = ({ code, status }: { readonly code: string; readonly status: number }, order: CollectOrderRequest | undefined) =>
  order !== undefined && (status >= 500 || code === "order_reconciling") ? order : {};

function runToolEffect<A, E>(
  request: Request,
  id: JsonRpcId,
  sessionId: string | undefined,
  eff: Effect.Effect<A, E>,
  /** The order the call placed, if it got that far. */
  order?: () => CollectOrderRequest | undefined,
) {
  return eff.pipe(
    Effect.map((data) => mcpResponse(request, jsonRpcResult(id, toolSuccess(data)), 200, sessionId)),
    Effect.catch((err) => {
      if (err instanceof InvalidToolArgumentsError) return Effect.succeed(invalidArguments(request, id, sessionId));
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
      return Effect.succeed(mcpResponse(request, jsonRpcResult(id, toolFailure({ ...info, ...openOrder(info, order?.()) })), 200, sessionId));
    }),
  );
}

/**
 * Streamable HTTP MCP server mounted at `/mcp` (`POST`, `GET` 405, `DELETE` 204).
 * Wires all 18 UK rail tools and 3 resources over Hera routes, service bindings, and Mandate verification.
 */
export function makeMcpHandler(
  door: AftercareDoor & AssistDoor & { readonly env: OrderLimitEnv } & { readonly clients: Pick<GatewayClients, "live"> },
  options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {},
) {
  const ports: RailReadPorts = { ...door.clients, openBarcode: openBarcodeWithTis(door.clients) };

  const callTool = (
    name: string,
    args: unknown,
    request: Request,
    rawBody: Uint8Array,
    id: JsonRpcId,
    sessionId: string | undefined,
  ) => {
    const signed = { ...options, httpRequest: request, rawBody };
    const answer = <A, E>(eff: Effect.Effect<A, E>) => runToolEffect(request, id, sessionId, eff);
    if (isReadOnlyToolName(name)) return answer(runReadOnlyTool(ports, name, args));
    /** A call that places an order says what to ask about and collect it with, if it fails with the order open. */
    const placing = <A, E>(run: (options: BookTicketOptions) => Effect.Effect<A, E>) => {
      let order: CollectOrderRequest | undefined;
      const onOrder = (placed: CollectOrderRequest) => {
        order = placed;
      };
      return runToolEffect(request, id, sessionId, run({ ...signed, onOrder }), () => order);
    };
    switch (name) {
      case "rail_book_with_mandate":
        return placing((placed) =>
          Effect.flatMap(decodeArgs(IssueTicketRequest, args), (ticket) => bookTicketWithMandate(door, ticket, placed)),
        );
      case "rail_check_order_status":
        return answer(
          Effect.flatMap(decodeArgs(OrderQuestion, args), ({ reconcileKey, pickupSecret }) =>
            pickupSecret === undefined ? orderStatus(door, request, reconcileKey) : collectOrder(door, request, { reconcileKey, pickupSecret }),
          ),
        );
      case "rail_claim_delay_repay":
        return answer(
          isRecord(args) && Object.keys(args).some((key) => !CLAIM_KEYS.has(key))
            ? Effect.fail(new InvalidToolArgumentsError({}))
            : Effect.flatMap(decodeArgs(DelayRepayClaim, args), (claim) => claimDelayRepay(door, claim, signed)),
        );
      case "rail_quote_refund":
        return answer(Effect.flatMap(decodeArgs(RefundQuoteRequest, args), (asked) => quoteTicketRefund(door, asked)));
      case "rail_refund_ticket":
        return answer(Effect.flatMap(decodeArgs(RefundTicketRequest, args), (asked) => refundTicket(door, asked, signed)));
      case "rail_quote_change":
        return answer(Effect.flatMap(decodeArgs(ChangeQuoteRequest, args), (asked) => quoteTicketChange(door, asked)));
      case "rail_change_ticket":
        return placing((placed) => Effect.flatMap(decodeArgs(ChangeTicketRequest, args), (asked) => changeTicket(door, asked, placed)));
      case "rail_request_assist":
        return answer(
          Effect.flatMap(decodeArgs(AssistTicketAsk, args), ({ barcode233, utn, ...ask }) =>
            requestAssistFor(door, request, { barcode233, utn }, ask),
          ),
        );
      case "rail_get_assist_status":
        return answer(
          Effect.flatMap(decodeArgs(AssistRead, args), ({ requestId, ...ticket }) =>
            Effect.map(readAssistFor(door, request, ticket, requestId), (requests) => ({ requests })),
          ),
        );
      default:
        return Effect.succeed(mcpResponse(request, jsonRpcError(id, -32602, "Unknown MCP tool"), 200, sessionId));
    }
  };

  /** `undefined` for a URI this server does not publish. */
  const readResource = (uri: string): Effect.Effect<unknown, unknown> | undefined => {
    switch (uri) {
      case "open-gbr://live/health":
        return getLiveJson(door.clients, LIVE_PATHS.health);
      case "open-gbr://railcards":
        return Effect.succeed({
          railcards: RAILCARD_CODES.map((code) => {
            const rule = RAILCARD_RULES[code];
            return {
              code,
              name: rule.name,
              adultDiscountPermille: rule.adultPermille,
              childDiscountPermille: rule.childPermille,
              minimumFarePence: rule.minimumFarePence,
              weekdayStartMinutes: rule.weekdayStartMinutes,
              morningMinimumBeforeMinutes: rule.morningMinimumBeforeMinutes,
              networkAreaOnly: rule.networkAreaOnly,
            };
          }),
        });
      case "open-gbr://capabilities": {
        const { journey, darwin, tis, live } = door.clients;
        return Effect.succeed({
          protocolVersion: MCP_PROTOCOL_VERSION,
          tools: MCP_TOOLS.map(({ name }) => name),
          resources: MCP_RESOURCES.map((resource) => resource.uri),
          backends: {
            journey: journey !== undefined,
            darwin: darwin !== undefined,
            tis: tis !== undefined,
            liveIngest: live !== undefined,
          },
          mandateTools: ["rail_book_with_mandate", "rail_claim_delay_repay", "rail_refund_ticket", "rail_change_ticket"],
        });
      }
      default:
        return undefined;
    }
  };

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
                capabilities: {
                  tools: { listChanged: false },
                  resources: { listChanged: false, subscribe: false },
                },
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

          case "resources/list":
            return mcpResponse(request, jsonRpcResult(id, { resources: MCP_RESOURCES }), 200, incomingSession);

          case "resources/read": {
            const uri = isRecord(msg.params) ? msg.params.uri : undefined;
            if (typeof uri !== "string") {
              return mcpResponse(request, jsonRpcError(id, -32602, "resources/read requires params.uri"), 200, incomingSession);
            }
            const body = readResource(uri);
            if (body === undefined) {
              return mcpResponse(request, jsonRpcError(id, -32002, "Resource not found", { uri }), 200, incomingSession);
            }
            return yield* body.pipe(
              Effect.map((value) =>
                mcpResponse(
                  request,
                  jsonRpcResult(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(value) }] }),
                  200,
                  incomingSession,
                ),
              ),
              Effect.catch((err) =>
                Effect.succeed(
                  mcpResponse(request, jsonRpcError(id, -32603, extractErrorInfo(err).message, { uri }), 200, incomingSession),
                ),
              ),
            );
          }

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
  return serveAtEdge(router);
}
