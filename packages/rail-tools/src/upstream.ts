/** Reads from the Workers behind the tools. Nothing that identifies the caller goes with one. */
import * as Effect from "effect/Effect";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { unreachable } from "@open-gbr/live-ingest/contract";
import type { RailReadPorts } from "./ports.ts";

export const journeyUnavailable = (): HeraError =>
  new HeraError({
    code: "journey_unavailable",
    httpStatus: 503,
    publicMessage: "Journey planning service binding is not configured",
  });

function readJson(response: Response, what: string): Effect.Effect<unknown, HeraError> {
  if (response.status === 404) return Effect.fail(HeraError.notFound(`No ${what} found`));
  if (response.status === 400) return Effect.fail(HeraError.badRequest(`The ${what} request was refused`));
  if (!response.ok) return Effect.fail(HeraError.serviceUnavailable(`The ${what} service did not answer`));
  return Effect.tryPromise({
    try: (): Promise<unknown> => response.json(),
    catch: () => HeraError.badGateway(`Malformed JSON response from the ${what} service`),
  });
}

/** GET one public route on the Journey Worker through its service binding. */
export const getJourneyJson = Hera.fn("RailTools.getJourneyJson")(function* (
  { journey }: Pick<RailReadPorts, "journey">,
  path: "/v1/stations" | "/v1/fares",
  params: URLSearchParams,
) {
  if (journey === undefined) {
    return yield* HeraError.serviceUnavailable("Journey planning service binding is not configured");
  }
  const response = yield* journey.fetch(
    new Request(`https://open-gbr-journey.internal${path}?${params.toString()}`, { method: "GET" }),
  );
  return yield* readJson(response, "journey");
});

/** GET one path on the live Worker. */
export const getLiveJson = Hera.fn("RailTools.getLiveJson")(function* (
  { live }: Pick<RailReadPorts, "live">,
  pathAndQuery: string,
) {
  if (live === undefined) return yield* unreachable();
  const response = yield* Effect.tryPromise({
    try: () => live.fetch(new Request(new URL(pathAndQuery, "https://open-gbr-live.internal"))),
    catch: unreachable,
  });
  return yield* readJson(response, "live train");
});
