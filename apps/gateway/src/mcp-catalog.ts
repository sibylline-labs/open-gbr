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
};

const CLAIM_DELAY_REPAY: McpToolDefinition = {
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
};

const [SEARCH_SPLIT, LIVE_DEPARTURES, ...OTHER_READS] = READ_ONLY_TOOLS;

export const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  SEARCH_SPLIT!,
  LIVE_DEPARTURES!,
  BOOK_WITH_MANDATE,
  ...OTHER_READS,
  CLAIM_DELAY_REPAY,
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
