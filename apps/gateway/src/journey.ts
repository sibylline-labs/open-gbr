import {
  Hera,
  resolveRequestId,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type HttpRpcReply,
  type HttpRpcRequest,
} from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";

/** RPC surface of `JourneyEntrypoint`, as a caller's service binding sees it. */
export interface JourneyBinding {
  handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>>;
}

export const journeyClient = defineClient({
  to: "srn:door:open-gbr-journey/search",
  in: ["srn:obj:journey/query#raw"],
});

export const JOURNEY_PATHS = ["/v1/stations", "/v1/fares", "/v1/journeys/search"] as const;

const JOURNEY_PATH_SET: ReadonlySet<string> = new Set(JOURNEY_PATHS);

/** True only for exact journey Worker paths so `/v1/stations` never shadows `/v1/stations/:crs/*`. */
export function isJourneyPath(pathname: string): boolean {
  return JOURNEY_PATH_SET.has(pathname);
}

/** Public station-search, fares, and journey-search routes forwarded over the Journey Worker's RPC binding. */
export function makeJourneyRoutes(getBinding: () => JourneyBinding) {
  const journey = Hera.httpRpcClient(getBinding, {
    service: "journey",
    propagate: true,
  });

  const routes = JOURNEY_PATHS.map((path) =>
    Hera.publicRoute({
      name: `Gateway.journey:${path}`,
      method: "GET",
      path,
      service: "open-gbr-gateway",
      handler: ({ request }) => journey.fetch(request),
    }),
  );

  const router = Hera.router(routes);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
