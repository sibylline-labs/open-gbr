import { CLOCK, CRS, DATE, READ_ONLY_TOOLS, type ToolDefinition } from "@open-gbr/rail-tools";

export type McpToolDefinition = ToolDefinition;

export interface McpResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: "application/json";
}

const BOOK_WITH_MANDATE: McpToolDefinition = {
  name: "rail_book_with_mandate",
  description:
    "Verify a passkey-signed @sibylline-labs/mandate spend cap (rail:ticket_issue with max_pence & crs_route), issue and fulfil via open-gbr-tis TisEntrypoint RPC into TisLedger DO, and return a real RSPS3001 Type 06 + RSPS3030 eTicket with Delay Repay status. Fails closed (403) before touching TIS on invalid, expired, wrong-route, or over-budget mandates.",
  inputSchema: {
    type: "object",
    properties: {
      from: { ...CRS, description: "Origin 3-letter CRS code" },
      to: { ...CRS, description: "Destination 3-letter CRS code" },
      date: { ...DATE, description: "Optional travel date (YYYY-MM-DD)" },
      departAfter: { ...CLOCK, description: "Optional earliest departure time (HH:MM)" },
      railcard: { type: "string", description: "Optional Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM, DIS)" },
      adults: { type: "integer", minimum: 0, maximum: 9, description: "Adults travelling (default: 1; use 0 with children >= 1 for a child ticket)" },
      children: { type: "integer", minimum: 0, maximum: 9, description: "Children travelling (default: 0)" },
      passengerIndex: {
        type: "integer",
        minimum: 0,
        maximum: 17,
        description: "Optional 0-based passenger slot when issuing multiple individual passenger tickets under one Mandate",
      },
      farePence: {
        type: "integer",
        minimum: 0,
        description:
          "Fare in pence for everyone travelling, as open-gbr-journey prices it. Any other amount is refused (no_such_fare) before the Mandate is used. Default: the cheapest standard single, split or not",
      },
      ticketCode: { type: "string", pattern: "^[A-Z0-9]{3}$", description: "Ticket code of the fare, from rail_get_fares" },
      travelClass: { type: "string", enum: ["standard", "first"], description: "Class of the fare. First needs its own farePence" },
      couponType: {
        type: "string",
        enum: ["single", "season", "outward", "return"],
        description: "RSPS3001 coupon type (default: single). A return needs its own farePence, and a season ticket is not sold here",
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
};

const CHECK_ORDER_STATUS: McpToolDefinition = {
  name: "rail_check_order_status",
  description:
    "Where a ticket order stands. Use it when rail_book_with_mandate or rail_change_ticket answers order_reconciling or gives no clear answer, and do not book or change again meanwhile. pending and reconciling: the ticketing system is still asking the railway, for about three minutes at most. issued and resolved_retry: bought. Send pickupSecret as well to get the ticket, while it is good for travel. needs_review: a person is looking at it. resolved_refund: refunded, with no ticket. refused: nothing was sold. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      reconcileKey: {
        type: "string",
        pattern: "^[A-Za-z0-9:_-]{16,256}$",
        description: "The order's reconcileKey, from rail_book_with_mandate",
      },
      pickupSecret: {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{43}$",
        description: "The order's pickupSecret, from the same error. Whoever holds it can collect the ticket, so keep it private",
      },
    },
    required: ["reconcileKey"],
    additionalProperties: false,
  },
};

const CLAIM_DELAY_REPAY: McpToolDefinition = {
  name: "rail_claim_delay_repay",
  description:
    "Claim Delay Repay on a ticket. Needs a passkey-signed Mandate (rail:delay_repay for that ticket's UTN, capped at its fare). The signed barcode proves the ticket, Darwin supplies the delay and the open-gbr-tis ledger pays out and refuses a wrong route; there is no delay input. When trains were diverted to a linked terminal, pass boardAt and/or alightAt alongside the sold from and to stations. Fails closed (400 station_not_linked) on an unlinked terminal and (403) on a missing, invalid, replayed, wrong-ticket or over-cap Mandate.",
  inputSchema: {
    type: "object",
    properties: {
      barcode233: { type: "string", pattern: "^[A-Z0-9]{233}$", description: "233-character RSPS3001 Type 06 barcode of the ticket" },
      from: { ...CRS, description: "Origin CRS of the sold leg, in the direction travelled" },
      to: { ...CRS, description: "Destination CRS of the sold leg" },
      boardAt: { ...CRS, description: "Optional boarding CRS when the train departed from a terminal linked to `from`" },
      alightAt: { ...CRS, description: "Optional alighting CRS when the train arrived at a terminal linked to `to`" },
      leg: { type: "string", enum: ["outward", "return"], description: "Which leg of the ticket was travelled" },
      serviceId: { type: "string", pattern: "^[A-Za-z0-9_+/=-]{1,64}$", description: "Darwin serviceId from rail_live_departures" },
      mandate: { type: "object", description: "Passkey-signed @sibylline-labs/mandate mandate-proof@1 bundle" },
    },
    required: ["barcode233", "from", "to", "leg", "serviceId"],
    additionalProperties: false,
  },
};

const [SEARCH_SPLIT, LIVE_DEPARTURES, ...OTHER_READS] = READ_ONLY_TOOLS;

const ON_TICKET = {
  barcode233: { type: "string", pattern: "^[A-Z0-9]{233}$", description: "233-character RSPS3001 Type 06 barcode of the ticket" },
  serviceId: {
    type: "string",
    pattern: "^[A-Za-z0-9_+/=-]{1,64}$",
    description: "The passenger's own train from rail_live_departures, when it is cancelled or late. Darwin decides whether it is",
  },
  boardAt: {
    ...CRS,
    description: "Optional boarding CRS when the train departed from a terminal linked to the ticket's origin",
  },
  alightAt: {
    ...CRS,
    description: "Optional alighting CRS when the train arrived at a terminal linked to the ticket's destination",
  },
} as const;
const REFUND_PROPERTIES = {
  ...ON_TICKET,
  outwardUsed: { type: "boolean", description: "True when the outward half of a return was travelled. Only the return half is then refunded" },
} as const;
const CHANGE_PROPERTIES = {
  ...ON_TICKET,
  date: { ...DATE, description: "Travel date of the new train (YYYY-MM-DD)" },
  departs: { ...CLOCK, description: "Departure time of the new train (HH:MM), from rail_search_split_tickets" },
  ticketCode: { type: "string", pattern: "^[A-Z0-9]{3}$", description: "Ticket code of the new fare, from rail_get_fares" },
  travelClass: { type: "string", enum: ["standard", "first"], description: "Class of the new ticket (default: standard)" },
} as const;
const MANDATE = { type: "object", description: "Passkey-signed @sibylline-labs/mandate mandate-proof@1 bundle" } as const;

/** One of the two. */
const TICKET_PROOF = {
  barcode233: { type: "string", pattern: "^[A-Z0-9]{233}$", description: "233-character RSPS3001 Type 06 barcode of the ticket. Needs no sign-in" },
  utn: { type: "string", pattern: "^[A-Z0-9]{11}$", description: "Instead of the barcode, for a passenger signed in with Authorization: Bearer whose account holds the ticket" },
} as const;

export const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  SEARCH_SPLIT!,
  LIVE_DEPARTURES!,
  BOOK_WITH_MANDATE,
  ...OTHER_READS,
  CHECK_ORDER_STATUS,
  CLAIM_DELAY_REPAY,
  {
    name: "rail_quote_refund",
    description:
      "What refunding a ticket would pay, in exact integer pence: the fare, Delay Repay already paid, the used half, the fee and the net refund. Moves nothing and needs no Mandate. There is no circumstance or amount input: Darwin says whether the train was cancelled or 15 or more minutes late, which waives the fee and the Advance rule. When trains were diverted to a linked terminal, pass boardAt and/or alightAt; an unlinked station fails closed (400 station_not_linked) before Darwin or TIS quote calls.",
    inputSchema: {
      type: "object",
      properties: REFUND_PROPERTIES,
      required: ["barcode233"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_refund_ticket",
    description:
      "Refund a ticket and end it for good. Needs a passkey-signed Mandate (rail:ticket_refund for that ticket's UTN, capped at the maxPence of rail_quote_refund). Delay Repay plus the refund never passes the fare. When trains were diverted to a linked terminal, pass boardAt and/or alightAt; fails closed (400 station_not_linked) on an unlinked terminal and (403) on a missing, invalid, expired, wrong-ticket or over-cap Mandate. The same Mandate again returns the same receipt.",
    inputSchema: {
      type: "object",
      properties: { ...REFUND_PROPERTIES, mandate: MANDATE },
      required: ["barcode233"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_quote_change",
    description:
      "What moving a ticket to another train on the same route would cost, in exact integer pence: the fare difference and the fee. Moves nothing, holds no seat and needs no Mandate. The gateway sets the new fare, for the passengers and Railcard the ticket was sold to; neither is an input. When trains were diverted to a linked terminal, pass boardAt and/or alightAt for disruption and departure checks; an unlinked station fails closed (400 station_not_linked) before Darwin or TIS quote calls.",
    inputSchema: {
      type: "object",
      properties: CHANGE_PROPERTIES,
      required: ["barcode233", "date", "departs", "ticketCode"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_change_ticket",
    description:
      "Swap a ticket for one on another train on the same route. Needs a passkey-signed Mandate (rail:ticket_change for that ticket's UTN and route, capped at the maxPence of rail_quote_change). The old ticket stays good until the new seat is held and the new barcode signed. When trains were diverted to a linked terminal, pass boardAt and/or alightAt; fails closed (400 station_not_linked) on an unlinked terminal and (403) on a missing, invalid, expired, wrong-ticket, wrong-route or over-cap Mandate. The same Mandate again returns the same new ticket. On order_reconciling, or a failure that carries a reconcileKey, do not change again: ask rail_check_order_status with that reconcileKey and pickupSecret.",
    inputSchema: {
      type: "object",
      properties: { ...CHANGE_PROPERTIES, mandate: MANDATE },
      required: ["barcode233", "date", "departs", "ticketCode"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_request_assist",
    description:
      "Ask for Passenger Assist (ramp, wheelchair, sight or hearing help) at the station for one leg of a ticket. Asking again with the same details returns the same request. It is sent to each train company on the leg and is not confirmed until every one has answered: read rail_get_assist_status. Never put a name, phone number or email address in notes.",
    inputSchema: {
      type: "object",
      properties: {
        ...TICKET_PROOF,
        leg: { type: "string", enum: ["outward", "return"], description: "Which leg of the ticket" },
        date: { ...DATE, description: "Day of the first train. For the outward leg, the ticket's own travel date" },
        trains: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          description: "Every train on the leg, in order, from the ticket's origin to its destination",
          items: {
            type: "object",
            properties: {
              from: { ...CRS, description: "Where the train is boarded" },
              to: { ...CRS, description: "Where the passenger gets off" },
              operator: { type: "string", pattern: "^[A-Z0-9]{2}$", description: "Two-character train company code, such as GW. ZZ when it is not known, and then nobody answers" },
              departs: { ...CLOCK, description: "Departure time in London (HH:MM)" },
            },
            required: ["from", "to", "operator", "departs"],
            additionalProperties: false,
          },
        },
        needs: {
          type: "object",
          properties: {
            wheelchair: { type: "boolean" },
            rampNeeded: { type: "boolean" },
            visualAid: { type: "boolean" },
            hearingAid: { type: "boolean" },
          },
          required: ["wheelchair", "rampNeeded", "visualAid", "hearingAid"],
          additionalProperties: false,
        },
        notes: { type: "string", maxLength: 280, description: "What else staff should know. Empty when there is nothing" },
      },
      required: ["leg", "date", "trains", "needs", "notes"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_get_assist_status",
    description:
      "Where a ticket's Passenger Assist requests stand: submitted, confirmed, amended (changed, and waiting for a new answer), pending_timeout (no train company answered in time) or cancelled. On pending_timeout, pass on the turnUpAndGo text.",
    inputSchema: {
      type: "object",
      properties: {
        ...TICKET_PROOF,
        requestId: { type: "string", format: "uuid", description: "One request. Left out, every request for the ticket, newest first" },
      },
      additionalProperties: false,
    },
  },
];

export const MCP_RESOURCES: ReadonlyArray<McpResourceDefinition> = [
  {
    uri: "open-gbr://live/health",
    name: "Live feed health",
    description: "Health of the live GB train feeds behind rail_live_trains.",
    mimeType: "application/json",
  },
  {
    uri: "open-gbr://railcards",
    name: "Railcards",
    description: "Supported Railcard codes with discount rates and minimum-fare rules.",
    mimeType: "application/json",
  },
  {
    uri: "open-gbr://capabilities",
    name: "Server capabilities",
    description: "The tools and resources this server offers and which backends are connected.",
    mimeType: "application/json",
  },
];
