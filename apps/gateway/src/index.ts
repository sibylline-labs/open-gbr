import { WorkerEntrypoint } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import { Hera, type HeraCtxShape, resolveRequestId } from "@sibylline-labs/hera";
import service from "../pragma.ts";
import { isAttestationKeyConfigured } from "../../tis/src/attestation.ts";
import { authenticateToken } from "./access.ts";
import { type AccountsEnv, isAccountsPath, makeAccountsRoutes } from "./accounts.ts";
import { type AftercareEnv, isAftercarePath, makeAftercareRoutes } from "./aftercare.ts";
import { isAssistPath, makeAssistRoutes } from "./assist.ts";
import { isTicketPath, makeBookingRoutes, type BookTicketOptions } from "./booking.ts";
import { type CampaignGatewayEnv, isCampaignPath, makeCampaignRoutes } from "./campaign.ts";
import { type ChatGatewayEnv, isChatPath, makeChatRoutes } from "./chat.ts";
import { isCheckoutPath, makeCheckoutRoutes } from "./checkout.ts";
import { clients as gatewayClients, type GatewayBindings, type GatewayClients } from "./clients.ts";
import { makeDepartureRoutes } from "./departures.ts";
import { isDevelopersPath, makeDevelopersRoutes } from "./developers.ts";
import { isDocumentPath, makeDocumentRoutes } from "./documents.ts";
import { GOOGLE_WALLET_PATH, makeGoogleWalletRoutes } from "./google-wallet.ts";
import { isJourneyPath, makeJourneyRoutes } from "./journey.ts";
import { isLivePath, makeLiveRoutes } from "./live.ts";
import { makeMcpHandler } from "./mcp.ts";
import { isConsentPath, isDiscoveryPath, makeConsentRoutes, makeDiscoveryRoutes, type OAuthEnv, tokenChallenge } from "./oauth.ts";
import type { OperatorEnv } from "./operator.ts";
import { isOrderPath, makeOrderRoutes, type OrderLimitEnv } from "./orders.ts";
import { answerPublic, type Authenticate, serveInPublic } from "./public.ts";
import type { QuotaEnv } from "./quota.ts";

export {
  buildDelayRepayScope,
  buildRailTicketScope,
  buildTicketChangeScope,
  buildTicketRefundScope,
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
  IssueTicketRequest,
  makeBookingRoutes,
  verifyEticketWithTis,
  type BookingDelayRepayStatus,
  type BookingDoor,
  type BookTicketOptions,
  type FulfilledEticketResponse,
  type IssuedTicketResponse,
} from "./booking.ts";
export { clientNetwork, isAccountsPath, makeAccountsRoutes, type AccountsEnv } from "./accounts.ts";
export {
  isJourneyPath,
  JOURNEY_PATHS,
  makeJourneyRoutes,
  type JourneyBinding,
} from "./journey.ts";
export {
  GOOGLE_WALLET_PATH,
  GoogleWalletRequest,
  issueGoogleWalletPass,
  makeGoogleWalletRoutes,
  type GoogleWalletDoor,
  type GoogleWalletEnv,
  type GoogleWalletResponse,
} from "./google-wallet.ts";
export { isLivePath, makeLiveRoutes, type LiveIngestBinding } from "./live.ts";
export {
  makeMcpHandler,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_TOOLS,
  type McpResourceDefinition,
  type McpToolDefinition,
} from "./mcp.ts";

export interface GatewayEnv extends AccountsEnv, AftercareEnv, CampaignGatewayEnv, ChatGatewayEnv, OAuthEnv, OperatorEnv, OrderLimitEnv, QuotaEnv, GatewayBindings {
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
}

/** @pragma:obj srn:obj:journey/query#raw (entry) */
export type RawJourneyQuery = unknown;

/** The relying party and origin a Mandate is held to: the Worker's own settings, unless the caller names them. */
function pinned(env: GatewayEnv, options: MandateOptions) {
  const [rpId, origin] = [env.PASSKEY_RP_ID?.trim(), env.PASSKEY_ORIGIN?.trim()];
  return {
    ...(rpId ? { expectedRpId: rpId } : {}),
    ...(origin ? { expectedOrigin: origin } : {}),
    ...options,
  };
}

interface ApiCall {
  readonly request: Request;
  readonly requestId: HeraCtxShape["requestId"];
}

function route(
  door: { readonly env: GatewayEnv; readonly clients: GatewayClients },
  { request, requestId }: ApiCall,
  options: MandateOptions,
): Response | Promise<Response> {
  const { env, clients } = door;
  const { pathname } = new URL(request.url);
  if (isJourneyPath(pathname)) return makeJourneyRoutes(clients)(request, requestId);
  if (pathname.startsWith("/v1/stations/")) return makeDepartureRoutes(clients)(request, requestId);
  if (isLivePath(pathname)) return makeLiveRoutes(() => clients.live)(request, requestId);
  if (isAccountsPath(pathname)) return makeAccountsRoutes(door)(request, requestId);
  if (isCampaignPath(pathname)) return makeCampaignRoutes(door)(request, requestId);
  if (isChatPath(pathname)) return makeChatRoutes(door)(request, requestId);
  if (isConsentPath(pathname)) return makeConsentRoutes(door)(request, requestId);
  // The site serves these too: a client that is given only the issuer looks for them there.
  if (isDiscoveryPath(pathname)) return makeDiscoveryRoutes(door)(request, requestId);
  if (isDocumentPath(pathname)) return makeDocumentRoutes(env)(request, requestId);
  if (isDevelopersPath(pathname)) return makeDevelopersRoutes(door)(request, requestId);
  if (pathname === GOOGLE_WALLET_PATH) return makeGoogleWalletRoutes(door)(request, requestId);
  if (isAftercarePath(pathname)) return makeAftercareRoutes(door, pinned(env, options))(request, requestId);
  if (isOrderPath(pathname)) return makeOrderRoutes(door)(request, requestId);
  if (isTicketPath(pathname)) return makeBookingRoutes(door, pinned(env, options))(request, requestId);
  if (isAssistPath(pathname)) return makeAssistRoutes(door)(request, requestId);
  if (isCheckoutPath(pathname)) return makeCheckoutRoutes(door, pinned(env, options))(request, requestId);
  if (pathname === "/mcp") return makeMcpHandler(door, pinned(env, options))(request, requestId);
  return Response.json(
    { service: service.name, notice: "Open GBR reference gateway (DFTO 069/25). See NOTICE.md." },
    { status: 404 },
  );
}

type MandateOptions = Omit<BookTicketOptions, "httpRequest" | "rawBody">;

const makeGateway = (options: MandateOptions, authenticate: Authenticate) =>
  Hera.createWorker<GatewayEnv>()(
    service,
    {
      internal: (door, call: ApiCall) => Effect.promise(async () => route(door, call, options)),
      api: answerPublic(authenticate),
    },
    { clients: gatewayClients, singleTenant: { because: "The rail is one tenant. A passenger is checked by the accounts Worker." } },
  );

/** The whole API, for the web Worker, with optional server-side Mandate RP/origin/clock configuration. */
export function createGatewayFetch(options: MandateOptions = {}) {
  const gateway = makeGateway(options, authenticateToken);
  return (request: Request, env: GatewayEnv): Response | Promise<Response> => {
    if (new URL(request.url).pathname === "/healthz") {
      return Response.json({
        ok: true,
        service: service.name,
        signingConfigured: Boolean(env.SESSION_SIGNING_KEY),
        attestationConfigured: isAttestationKeyConfigured(env.TIS_ATTESTATION_KEY),
        darwinBound: Boolean(env.DARWIN),
        journeyBound: Boolean(env.JOURNEY),
        tisBound: Boolean(env.TIS),
        liveIngestBound: Boolean(env.LIVE_INGEST),
        accountsBound: Boolean(env.ACCOUNTS),
        clientsBound: Boolean(env.CLIENTS),
        campaignBound: Boolean(env.CAMPAIGN),
        chatBound: Boolean(env.CHAT),
      });
    }
    return Hera.publicRoute({
      name: "Gateway.internal",
      service: service.name,
      handler: ({ requestId }) => gateway.dispatch("internal", { env, org: null }, { request, requestId }),
    })(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
  };
}

/** What a public hostname serves. `authenticate` decides whose token is good. */
export function createPublicFetch(authenticate: Authenticate) {
  const gateway = makeGateway({}, authenticate);
  return serveInPublic<GatewayEnv>({
    service: service.name,
    challenge: tokenChallenge,
    answer: (env, call) => gateway.dispatch("api", { env, org: null }, call),
  });
}

const internalFetch = createGatewayFetch();

/** `srn:door:open-gbr-gateway/internal`: the whole API, for the web Worker's service binding only. */
export class InternalGatewayEntrypoint extends WorkerEntrypoint<GatewayEnv> {
  override fetch(request: Request): Response | Promise<Response> {
    return internalFetch(request, this.env);
  }
}

export default Hera.worker({ fetch: createPublicFetch(authenticateToken) }, { service: service.name });
