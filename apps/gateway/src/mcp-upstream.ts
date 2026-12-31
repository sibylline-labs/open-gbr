import * as Effect from "effect/Effect";
import { Hera, HeraError } from "@sibylline-labs/hera";
import type { BookingEnv } from "./booking.ts";
import type { LiveIngestBinding } from "./live.ts";

export interface McpUpstreamEnv extends BookingEnv {
  readonly LIVE_INGEST?: LiveIngestBinding;
}

export function readJson(response: Response, what: string): Effect.Effect<unknown, HeraError> {
  if (response.status === 404) return Effect.fail(HeraError.notFound(`No ${what} found`));
  if (response.status === 400) return Effect.fail(HeraError.badRequest(`The ${what} request was refused`));
  if (!response.ok) return Effect.fail(HeraError.serviceUnavailable(`The ${what} service did not answer`));
  return Effect.tryPromise({
    try: (): Promise<unknown> => response.json(),
    catch: () => HeraError.badGateway(`Malformed JSON response from the ${what} service`),
  });
}

/** GET one public route on the Journey Worker through its service binding. */
export const getJourneyJson = Hera.fn("Gateway.Mcp.getJourneyJson")(function* (
  getEnv: () => McpUpstreamEnv,
  path: "/v1/stations" | "/v1/fares",
  params: URLSearchParams,
) {
  const binding = getEnv().JOURNEY;
  if (binding === undefined) {
    return yield* HeraError.serviceUnavailable("Journey planning service binding is not configured");
  }
  const journey = Hera.httpRpcClient(() => binding, { service: "journey", propagate: true });
  const response = yield* journey.fetch(
    new Request(`https://open-gbr-journey.internal${path}?${params.toString()}`, { method: "GET" }),
  );
  return yield* readJson(response, "journey");
});
