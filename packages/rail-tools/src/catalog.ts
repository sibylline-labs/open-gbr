/**
 * The nine rail tools that only read. The gateway serves them on `/mcp` beside those that quote or change a passenger's ticket, and the chat
 * Worker can name no others.
 */
export interface ToolDefinition<Name extends string = string> {
  readonly name: Name;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const READ_ONLY_TOOL_NAMES = [
  "rail_search_split_tickets",
  "rail_live_departures",
  "rail_inspect_eticket",
  "rail_check_delay_repay",
  "rail_search_stations",
  "rail_get_fares",
  "rail_live_trains",
  "rail_live_train_detail",
  "rail_live_signals",
] as const;
export type ReadOnlyToolName = (typeof READ_ONLY_TOOL_NAMES)[number];

export const isReadOnlyToolName = (name: string): name is ReadOnlyToolName =>
  (READ_ONLY_TOOL_NAMES as readonly string[]).includes(name);

export const CRS = { type: "string", pattern: "^[A-Z]{3}$" } as const;
/** A station code, or the id of a city. */
const PLACE = { type: "string", pattern: "^([A-Z]{3}|GRP:[A-Z]+)$" } as const;
export const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
export const CLOCK = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;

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

export const READ_ONLY_TOOLS: ReadonlyArray<ToolDefinition<ReadOnlyToolName>> = [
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
];
