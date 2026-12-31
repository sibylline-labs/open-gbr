import * as Effect from "effect/Effect";
import {
  Hera,
  HeraError,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type HttpRpcReply,
  type HttpRpcRequest,
} from "@sibylline-labs/hera";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

/** RPC surface of `JourneyEntrypoint`, as a caller's service binding sees it. */
export interface JourneyBinding {
  handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>>;
}

export const JOURNEY_PATHS = ["/v1/stations", "/v1/fares", "/v1/journeys/search"] as const;

export const journeyUnavailable = (): HeraError =>
  new HeraError({
    code: "journey_unavailable",
    httpStatus: 503,
    publicMessage: "Journey planning service binding is not configured",
  });

const JOURNEY_PATH_SET: ReadonlySet<string> = new Set(JOURNEY_PATHS);

/** True only for exact journey Worker paths so `/v1/stations` never shadows `/v1/stations/:crs/*`. */
export function isJourneyPath(pathname: string): boolean {
  return JOURNEY_PATH_SET.has(pathname);
}

/** Public station-search, fares, and journey-search routes forwarded over the Journey Worker's RPC binding. */
export function makeJourneyRoutes({ journey }: Pick<GatewayClients, "journey">) {
  const routes = JOURNEY_PATHS.map((path) =>
    Hera.publicRoute({
      name: `Gateway.journey:${path}`,
      method: "GET",
      path,
      service: "open-gbr-gateway",
      handler: ({ request }) => journey?.fetch(request) ?? Effect.fail(journeyUnavailable()),
    }),
  );

  return serveAtEdge(Hera.router(routes));
}
