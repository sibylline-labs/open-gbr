import { Hera } from "@sibylline-labs/hera";
import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import type { TisBinding } from "../../tis/src/contract.ts";
import { isTicketPath, makeBookingRoutes, type BookTicketOptions } from "./booking.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { isJourneyPath, makeJourneyRoutes, type JourneyBinding } from "./journey.ts";
import { isLivePath, makeLiveRoutes, type LiveIngestBinding } from "./live.ts";
import { makeMcpHandler } from "./mcp.ts";

export {
  buildDelayRepayScope,
  buildRailTicketScope,
  formatCrsRoute,
  MandateVerificationError,
  RAIL_MANDATE_REGISTRY,
  RAIL_TICKET_ISSUE_ACTION,
  RAIL_TICKET_ISSUE_DOMAIN,
  RAIL_TICKET_ISSUE_VERB,
  verifyMandate,
  type PresentedMandate,
  type VerifiedMandate,
  type VerifyRailMandateInput,
} from "./mandate.ts";
export {
  bookTicketWithMandate,
  claimDelayRepay,
  DEFAULT_TRAVEL_DATE,
  IssueTicketRequest,
  makeBookingRoutes,
  queryCorridorSplit,
  verifyEticketWithTis,
  type BookingDelayRepayStatus,
  type BookingEnv,
  type BookTicketOptions,
  type FulfilledEticketResponse,
  type InspectedEticket,
  type IssuedTicketResponse,
  type SplitLegSummary,
  type SplitSearchResult,
} from "./booking.ts";
export {
  isJourneyPath,
  JOURNEY_PATHS,
  journeyClient,
  makeJourneyRoutes,
  type JourneyBinding,
} from "./journey.ts";
export { isLivePath, liveClient, makeLiveRoutes, type LiveIngestBinding } from "./live.ts";
export { makeMcpHandler, MCP_PROTOCOL_VERSION, MCP_TOOLS, type McpToolDefinition } from "./mcp.ts";

export interface GatewayEnv {
  /** @pragma:key srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY */
  readonly SESSION_SIGNING_KEY: string;
  readonly DARWIN: DarwinBoardBinding;
  readonly JOURNEY: JourneyBinding;
  readonly TIS: TisBinding;
  /** Live routes answer 503 without it; every other route is unaffected. */
  readonly LIVE_INGEST?: LiveIngestBinding;
}

/** @pragma:obj srn:obj:journey/query#raw (entry) */
export type RawJourneyQuery = unknown;

export const apiDoor = defineDoor({
  door: "srn:door:open-gbr-gateway/api",
  accepts: [
    "srn:obj:journey/query#raw",
    "srn:obj:tis/mandate#presented",
    "srn:obj:darwin/board-query#raw",
    "srn:obj:live/scope-query#raw",
  ],
  open: {
    because:
      "public national rail timetable search, live departures, live train positions, MCP server, and mandate submission entrypoint",
  },
});

/** Builds the gateway fetch handler with optional server-side Mandate RP/origin/clock configuration. */
export function createGatewayFetch(
  options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {},
) {
  return (request: Request, env: GatewayEnv): Response | Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        service: "open-gbr-gateway",
        signingConfigured: Boolean(env.SESSION_SIGNING_KEY),
        darwinBound: Boolean(env.DARWIN),
        journeyBound: Boolean(env.JOURNEY),
        tisBound: Boolean(env.TIS),
        liveIngestBound: Boolean(env.LIVE_INGEST),
      });
    }
    if (isJourneyPath(url.pathname)) {
      return makeJourneyRoutes(() => env.JOURNEY)(request);
    }
    if (url.pathname.startsWith("/v1/stations/")) {
      return makeDepartureRoutes(() => env.DARWIN)(request);
    }
    if (isLivePath(url.pathname)) {
      return makeLiveRoutes(() => env.LIVE_INGEST)(request);
    }
    if (isTicketPath(url.pathname)) {
      return makeBookingRoutes(() => env, options)(request);
    }
    if (url.pathname === "/mcp") {
      return makeMcpHandler(() => env, options)(request);
    }
    return Response.json(
      {
        service: "open-gbr-gateway",
        notice: "Open GBR reference gateway (DFTO 069/25). See NOTICE.md.",
      },
      { status: 404 },
    );
  };
}

export default Hera.worker<GatewayEnv, { fetch(req: Request, env: GatewayEnv): Response | Promise<Response> }>(
  {
    fetch: createGatewayFetch(),
  },
  { service: "open-gbr-gateway" },
);
