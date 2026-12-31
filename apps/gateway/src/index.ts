import { Hera } from "@sibylline-labs/hera";
import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import type { TisBinding } from "../../tis/src/contract.ts";
import { type AccountsEnv, isAccountsPath, makeAccountsRoutes } from "./accounts.ts";
import { isTicketPath, makeBookingRoutes, type BookTicketOptions } from "./booking.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { GOOGLE_WALLET_PATH, makeGoogleWalletRoutes } from "./google-wallet.ts";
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
export { clientNetwork, isAccountsPath, makeAccountsRoutes, type AccountsEnv } from "./accounts.ts";
export {
  isJourneyPath,
  JOURNEY_PATHS,
  journeyClient,
  makeJourneyRoutes,
  type JourneyBinding,
} from "./journey.ts";
export {
  GOOGLE_WALLET_PATH,
  GoogleWalletRequest,
  issueGoogleWalletPass,
  makeGoogleWalletRoutes,
  type GoogleWalletEnv,
  type GoogleWalletResponse,
} from "./google-wallet.ts";
export { isLivePath, liveClient, makeLiveRoutes, type LiveIngestBinding } from "./live.ts";
export {
  makeMcpHandler,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_TOOLS,
  type McpResourceDefinition,
  type McpToolDefinition,
} from "./mcp.ts";

export interface GatewayEnv extends AccountsEnv {
  /** @pragma:key srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY */
  readonly SESSION_SIGNING_KEY: string;
  /**
   * Google Wallet save links need this and the key below. Without both, a pass comes back unsigned.
   * @pragma:key srn:secret:open-gbr-gateway/GOOGLE_WALLET_ISSUER_ID
   */
  readonly GOOGLE_WALLET_ISSUER_ID?: string;
  /** @pragma:key srn:secret:open-gbr-gateway/GOOGLE_WALLET_SERVICE_ACCOUNT_KEY */
  readonly GOOGLE_WALLET_SERVICE_ACCOUNT_KEY?: string;
  /** With both set, a Mandate must be signed for this domain and this origin. Without them the proof's own domain stands. */
  readonly PASSKEY_RP_ID?: string;
  readonly PASSKEY_ORIGIN?: string;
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
    "srn:obj:accounts/session#presented",
  ],
  open: {
    because:
      "public national rail timetable search, live departures, live train positions, wallet passes of sealed test tickets, MCP server, mandate submission entrypoint, and passenger sign-in, whose account routes check a session",
  },
});

/** The relying party and origin a Mandate is held to: the Worker's own settings, unless the caller names them. */
function pinned(env: GatewayEnv, options: Omit<BookTicketOptions, "httpRequest" | "rawBody">) {
  const [rpId, origin] = [env.PASSKEY_RP_ID?.trim(), env.PASSKEY_ORIGIN?.trim()];
  return {
    ...(rpId ? { expectedRpId: rpId } : {}),
    ...(origin ? { expectedOrigin: origin } : {}),
    ...options,
  };
}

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
        accountsBound: Boolean(env.ACCOUNTS),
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
    if (isAccountsPath(url.pathname)) {
      return makeAccountsRoutes(() => env)(request);
    }
    if (url.pathname === GOOGLE_WALLET_PATH) {
      return makeGoogleWalletRoutes(() => env)(request);
    }
    if (isTicketPath(url.pathname)) {
      return makeBookingRoutes(() => env, pinned(env, options))(request);
    }
    if (url.pathname === "/mcp") {
      return makeMcpHandler(() => env, pinned(env, options))(request);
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
