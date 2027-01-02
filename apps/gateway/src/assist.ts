/**
 * Passenger Assist for a ticket, over the ticketing system's own checks.
 *
 * Invariants:
 *  - A call names its ticket by the signed barcode, or by number with a session whose vault holds that ticket. Either way the
 *    ticketing system is sent the barcode and checks it, so nothing here can open a ticket by its number alone.
 *  - The ticket travels in a header, or in the body of an MCP call, and never in an address, which would be logged.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import { AssistAmend, AssistAsk, assistAskFields, AssistCodes, type AssistRequest, AssistRequestId, OPEN_GBR_DEFAULT_ORG_ID } from "../../tis/src/contract.ts";
import { presentedSession } from "./accounts.ts";
import { tisUnavailable } from "./booking.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const SERVICE = "open-gbr-gateway";
const MAX_BODY_BYTES = 65_536;
const PATH = "/v1/assist";
/** Holds the 233-character barcode, or the ticket's number beside a session. */
export const TICKET_HEADER = "x-rail-ticket";

/** What a passenger may do when nobody answered. National Rail Conditions of Travel, 21.1 and 21.2. */
export const TURN_UP_AND_GO =
  "No train company has confirmed in time. You can still turn up and go: tell a member of staff at the station, or use a help point. Help costs nothing extra, and staff still help if it was not booked. This request stays open, so an answer may yet come.";

const Barcode = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{233}$/u));
const Utn = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{11}$/u));
const ticketProof = { barcode233: Schema.optionalKey(Barcode), utn: Schema.optionalKey(Utn) };
export const AssistTicketAsk = HeraSchema.closedStruct({ ...ticketProof, ...assistAskFields });
/** A cancel says nothing. An empty struct would take any key, so this is a record that can hold none. */
const NoBody = Schema.Record(Schema.String, Schema.Never);
export const AssistRead = HeraSchema.closedStruct({ ...ticketProof, requestId: Schema.optionalKey(AssistRequestId) });

interface TicketProof {
  readonly barcode233?: string | undefined;
  readonly utn?: string | undefined;
}

export interface AssistDoor {
  readonly clients: Pick<GatewayClients, "accounts" | "tis">;
}

/** A request, with what the passenger may do when it went unanswered. */
const explained = (request: AssistRequest) =>
  request.status === "pending_timeout" ? { ...request, turnUpAndGo: TURN_UP_AND_GO } : request;

const barcodeOf = Hera.fn("Gateway.assistBarcode")(function* (door: AssistDoor, request: Request, { barcode233, utn }: TicketProof) {
  // Two proofs could name two tickets, and one of them would be ignored.
  if (barcode233 !== undefined && utn !== undefined) return yield* HeraError.badRequest("Send the ticket's barcode or its number, not both");
  if (barcode233 !== undefined) return barcode233;
  if (utn === undefined) return yield* HeraError.badRequest("Send the ticket's barcode, or sign in and send its number");
  const saved = yield* door.clients.accounts.tickets(yield* presentedSession(request));
  const held = saved.find((ticket) => ticket.utn === utn);
  return held?.barcode233 ?? (yield* AssistCodes.make("assist_ticket_unknown"));
});

/** The ticketing client, and the barcode that opens one ticket there. */
const opened = Hera.fn("Gateway.openAssist")(function* (door: AssistDoor, request: Request, ticket: TicketProof) {
  const { tis } = door.clients;
  if (tis === undefined) return yield* tisUnavailable();
  return { tis, barcode: yield* barcodeOf(door, request, ticket) };
});

export const requestAssistFor = (door: AssistDoor, request: Request, ticket: TicketProof, ask: AssistAsk) =>
  Effect.flatMap(opened(door, request, ticket), ({ tis, barcode }) => Effect.map(tis.requestAssist(OPEN_GBR_DEFAULT_ORG_ID, barcode, ask), explained));

export const readAssistFor = Hera.fn("Gateway.readAssist")(function* (
  door: AssistDoor,
  request: Request,
  ticket: TicketProof,
  requestId?: string,
) {
  const { tis, barcode } = yield* opened(door, request, ticket);
  const all = (yield* tis.readAssist(OPEN_GBR_DEFAULT_ORG_ID, barcode)).map(explained);
  if (requestId === undefined) return all;
  const one = all.find((made) => made.requestId === requestId);
  return one === undefined ? yield* AssistCodes.make("assist_not_found") : [one];
});

export const isAssistPath = (pathname: string): boolean => pathname === PATH || pathname.startsWith(`${PATH}/`);

/** The ticket a request's header names. */
const ticketOf = (request: Request): Effect.Effect<TicketProof, HeraError> => {
  const named = request.headers.get(TICKET_HEADER) ?? "";
  if (Schema.is(Barcode)(named)) return Effect.succeed({ barcode233: named });
  if (Schema.is(Utn)(named)) return Effect.succeed({ utn: named });
  return Effect.fail(HeraError.badRequest(`Send the ticket's barcode or number in ${TICKET_HEADER}`));
};

export function makeAssistRoutes(door: AssistDoor) {
  const get = { method: "GET", service: SERVICE } as const;
  const post = { method: "POST", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const params = Schema.Struct({ requestId: AssistRequestId });
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        ...post,
        name: "Gateway.requestAssist",
        path: PATH,
        body: AssistAsk,
        handler: ({ request, body }) => Effect.flatMap(ticketOf(request), (ticket) => requestAssistFor(door, request, ticket, body)),
      }),
      Hera.publicRoute({
        ...get,
        name: "Gateway.listAssist",
        path: PATH,
        handler: ({ request }) => Effect.flatMap(ticketOf(request), (ticket) => readAssistFor(door, request, ticket)),
      }),
      Hera.publicRoute({
        ...get,
        name: "Gateway.readAssist",
        path: `${PATH}/:requestId`,
        params,
        handler: ({ request, params: { requestId } }) =>
          Effect.flatMap(ticketOf(request), (ticket) =>
            Effect.map(readAssistFor(door, request, ticket, requestId), ([one]) => one),
          ),
      }),
      Hera.publicRoute({
        ...post,
        name: "Gateway.amendAssist",
        path: `${PATH}/:requestId/amend`,
        params,
        body: AssistAmend,
        handler: ({ request, params: { requestId }, body }) =>
          Effect.gen(function* () {
            const { tis, barcode } = yield* opened(door, request, yield* ticketOf(request));
            return explained(yield* tis.amendAssist(OPEN_GBR_DEFAULT_ORG_ID, barcode, requestId, body));
          }),
      }),
      Hera.publicRoute({
        ...post,
        name: "Gateway.cancelAssist",
        path: `${PATH}/:requestId/cancel`,
        params,
        body: NoBody,
        handler: ({ request, params: { requestId } }) =>
          Effect.gen(function* () {
            const { tis, barcode } = yield* opened(door, request, yield* ticketOf(request));
            return yield* tis.cancelAssist(OPEN_GBR_DEFAULT_ORG_ID, barcode, requestId);
          }),
      }),
    ]),
  );
}
