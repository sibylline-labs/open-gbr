export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface McpResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: "application/json";
}

const CRS = { type: "string", pattern: "^[A-Z]{3}$" } as const;
/** A station code, or the id of a city. */
const PLACE = { type: "string", pattern: "^([A-Z]{3}|GRP:[A-Z]+)$" } as const;
const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const CLOCK = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;

const PASSENGER_PROPERTIES = {
  adults: { type: "integer", minimum: 1, maximum: 9, description: "Adult passengers (1-9, default 1)" },
  children: { type: "integer", minimum: 0, maximum: 9, description: "Child passengers (0-9, default 0)" },
  railcards: {
    type: "array",
    minItems: 1,
    maxItems: 9,
    items: { type: "string" },
    description: "Railcard codes or aliases (YNG, TSU, 2TR, NEW, SRN, FAM, DIS, 16-25, ...)",
  },
  ticketType: { type: "string", enum: ["single", "return", "open_return"], description: "Ticket type" },
} as const;

const ON_TICKET = {
  barcode233: { type: "string", pattern: "^[A-Z0-9]{233}$", description: "233-character RSPS3001 Type 06 barcode of the ticket" },
  serviceId: {
    type: "string",
    pattern: "^[A-Za-z0-9_+/=-]{1,64}$",
    description: "The passenger's own train from rail_live_departures, when it is cancelled or late. Darwin decides whether it is",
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

export const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  {
    name: "rail_search_split_tickets",
    description:
      "Search UK rail corridors via open-gbr-journey (RSPS5045/5046/5047) and compute the cheapest Condition 19 (NRCoT) £0-fee split-ticket itinerary in exact integer pence, for any party size, Railcards, and single, return or open return tickets. `boardAt` and `alightAt` name the stations the trains use, which differ from the ones asked for when a terminal is shut, and `advisories` say why. Either end may be a city, such as GRP:LONDON: its stations are compared, and the reply names the real stations of the cheapest journey in `from`, `to` and `crsRoute`, ready to book.",
    inputSchema: {
      type: "object",
      properties: {
        from: { ...PLACE, description: "Origin 3-letter CRS code (e.g. PAD, KGX, EUS), or a city id from rail_search_stations (e.g. GRP:LONDON)" },
        to: { ...PLACE, description: "Destination 3-letter CRS code (e.g. CDF, BRI, EDB), or a city id (e.g. GRP:BIRMINGHAM)" },
        date: { ...DATE, description: "Optional travel date (YYYY-MM-DD)" },
        departAfter: { ...CLOCK, description: "Optional earliest departure time (HH:MM)" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "Optional maximum journeys to evaluate (1-20)" },
        railcard: { type: "string", description: "Optional single Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM, DIS)" },
        throughOnly: { type: "boolean", description: "Restrict search to direct through-tickets only" },
        ...PASSENGER_PROPERTIES,
        returnDate: { ...DATE, description: "Return travel date (YYYY-MM-DD) for a return ticket" },
        returnTime: { ...CLOCK, description: "Optional earliest return departure time (HH:MM)" },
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
        crs: { ...CRS, description: "Departure station 3-letter CRS code" },
        to: { ...CRS, description: "Optional destination station filter CRS code" },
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
        from: { ...CRS, description: "Origin 3-letter CRS code" },
        to: { ...CRS, description: "Destination 3-letter CRS code" },
        date: { ...DATE, description: "Optional travel date (YYYY-MM-DD)" },
        departAfter: { ...CLOCK, description: "Optional earliest departure time (HH:MM)" },
        railcard: { type: "string", description: "Optional Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM, DIS)" },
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
        crs: { ...CRS, description: "Origin station 3-letter CRS code" },
        farePence: { type: "integer", minimum: 0, description: "Single-leg fare in integer pence" },
        to: { ...CRS, description: "Optional calling station CRS filter" },
        rows: { type: "integer", minimum: 1, maximum: 20, description: "Number of services to inspect (1-20)" },
        ticket: { type: "string", enum: ["single", "return"], description: "Single or return ticket (default: single)" },
        scheme: { type: "string", enum: ["dr15", "dr30"], description: "Delay Repay scheme (default: dr15)" },
      },
      required: ["crs", "farePence"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_search_stations",
    description:
      "Autocomplete and look up GB National Rail stations by name, CRS code or alias via open-gbr-journey. Returns CRS, name and location for each match. A city with several stations comes first, with `kind` set to `group`, its stations in `memberCrs`, and an id in `crs` that the search and fare tools take.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", maxLength: 60, description: "Station name, CRS code or alias fragment" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Maximum stations to return (1-50, default 15)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_get_fares",
    description:
      "Full fare table for one origin to destination pair, or for the quickest pairs of stations of a city, via open-gbr-journey: every ticket with Railcard-discounted pence, the struck-through original pence, minimum-fare rules and restriction codes. Exact integer pence.",
    inputSchema: {
      type: "object",
      properties: {
        from: { ...PLACE, description: "Origin 3-letter CRS code, or a city id (e.g. GRP:LONDON)" },
        to: { ...PLACE, description: "Destination 3-letter CRS code, or a city id" },
        date: { ...DATE, description: "Optional travel date (YYYY-MM-DD)" },
        departAt: { ...CLOCK, description: "Optional departure time (HH:MM) used for peak and Railcard rules" },
        railcards: PASSENGER_PROPERTIES.railcards,
        ticketType: PASSENGER_PROPERTIES.ticketType,
        adults: PASSENGER_PROPERTIES.adults,
        children: PASSENGER_PROPERTIES.children,
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_live_trains",
    description:
      "Live GB train positions, delays, headcodes, operators and feed health from open-gbr-live-ingest. Give at most one of area, bbox or train; with none, the whole of Great Britain.",
    inputSchema: {
      type: "object",
      properties: {
        area: { type: "string", pattern: "^[A-Z0-9]{2}$", description: "Two-character signalling area id" },
        bbox: { type: "string", description: "west,south,east,north in degrees, overlapping Great Britain" },
        train: { type: "string", maxLength: 80, description: "One train id" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rail_live_train_detail",
    description:
      "One live train: calling points, current berth, delay and delay reason, and Delay Repay eligibility, from open-gbr-live-ingest.",
    inputSchema: {
      type: "object",
      properties: {
        train: { type: "string", minLength: 1, maxLength: 80, description: "Train id from rail_live_trains" },
      },
      required: ["train"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_live_signals",
    description:
      "A signalling area's Traksy++ berth schematic: occupied berths, signal aspects and queuing trains, from open-gbr-live-ingest.",
    inputSchema: {
      type: "object",
      properties: {
        areaId: { type: "string", pattern: "^[A-Z0-9]{2}$", description: "Two-character signalling area id (e.g. TD area code)" },
      },
      required: ["areaId"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_claim_delay_repay",
    description:
      "Claim Delay Repay on a ticket. Needs a passkey-signed Mandate (rail:delay_repay for that ticket's UTN, capped at its fare). The signed barcode proves the ticket, Darwin supplies the delay and the open-gbr-tis ledger pays out and refuses a wrong route; there is no delay input. Fails closed (403) on a missing, invalid, replayed, wrong-ticket or over-cap Mandate.",
    inputSchema: {
      type: "object",
      properties: {
        barcode233: { type: "string", pattern: "^[A-Z0-9]{233}$", description: "233-character RSPS3001 Type 06 barcode of the ticket" },
        from: { ...CRS, description: "Origin CRS of the leg travelled, in the direction travelled" },
        to: { ...CRS, description: "Destination CRS of the leg travelled" },
        leg: { type: "string", enum: ["outward", "return"], description: "Which leg of the ticket was travelled" },
        serviceId: { type: "string", pattern: "^[A-Za-z0-9_+/=-]{1,64}$", description: "Darwin serviceId from rail_live_departures" },
        mandate: { type: "object", description: "Passkey-signed @sibylline-labs/mandate mandate-proof@1 bundle" },
      },
      required: ["barcode233", "from", "to", "leg", "serviceId"],
      additionalProperties: false,
    },
  },
  {
    name: "rail_quote_refund",
    description:
      "What refunding a ticket would pay, in exact integer pence: the fare, Delay Repay already paid, the used half, the fee and the net refund. Moves nothing and needs no Mandate. There is no circumstance or amount input: Darwin says whether the train was cancelled or 15 or more minutes late, which waives the fee and the Advance rule.",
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
      "Refund a ticket and end it for good. Needs a passkey-signed Mandate (rail:ticket_refund for that ticket's UTN, capped at the maxPence of rail_quote_refund). Delay Repay plus the refund never passes the fare. Fails closed (403) on a missing, invalid, expired, wrong-ticket or over-cap Mandate. The same Mandate again returns the same receipt.",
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
      "What moving a ticket to another train on the same route would cost, in exact integer pence: the fare difference and the fee. Moves nothing, holds no seat and needs no Mandate. The gateway sets the new fare, for the passengers and Railcard the ticket was sold to; neither is an input.",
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
      "Swap a ticket for one on another train on the same route. Needs a passkey-signed Mandate (rail:ticket_change for that ticket's UTN and route, capped at the maxPence of rail_quote_change). The old ticket stays good until the new seat is held and the new barcode signed. Fails closed (403) on a missing, invalid, expired, wrong-ticket, wrong-route or over-cap Mandate. The same Mandate again returns the same new ticket.",
    inputSchema: {
      type: "object",
      properties: { ...CHANGE_PROPERTIES, mandate: MANDATE },
      required: ["barcode233", "date", "departs", "ticketCode"],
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
