/**
 * How much one caller may ask of the public door.
 *
 * Invariants:
 *  - A network is counted before anything is looked up, an app once its token is good, and its day before the work is done.
 *  - Cloudflare counts a minute in each of its locations, so that is a brake and not an exact number. The app's own object counts the
 *    day, and is exact.
 *  - What cannot be counted is refused. The site's own requests do not come through here.
 *  - A refusal says when to come back, and how to run a copy with no limit of ours.
 */
import * as Effect from "effect/Effect";
import { HeraError, HeraRateLimit, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import { type ClientId, type QuotaKind, SELF_HOST_URL } from "../../clients/src/contract.ts";
import { count } from "./accounts.ts";
import type { GatewayClients } from "./clients.ts";

const MINUTE_SECONDS = 60;

export interface QuotaEnv {
  readonly PUBLIC_LIMIT?: HeraRateLimitBinding;
  readonly APP_LIMIT?: HeraRateLimitBinding;
}

const wayOut = (what: string) => (error: HeraError) =>
  error.code === "rate_limited"
    ? HeraError.rateLimited(`${what}. Wait for Retry-After, or run your own copy: ${SELF_HOST_URL}`, {
        ...(error.retryAfter === undefined ? {} : { retryAfter: error.retryAfter }),
        fields: { selfHost: SELF_HOST_URL },
      })
    : error;

/** Preflights have a count of their own. A page sends one with each read, and would otherwise be cut off half way. */
export const countNetwork = (env: QuotaEnv, request: Request) =>
  count(request, env.PUBLIC_LIMIT, request.method === "OPTIONS" ? "preflight" : "public").pipe(
    Effect.mapError(wayOut("Too many requests from this network")),
  );

export const countApp = (env: QuotaEnv, clientId: ClientId) =>
  HeraRateLimit.binding(env.APP_LIMIT, clientId, { onUnavailable: "refuse", retryAfterSeconds: MINUTE_SECONDS }).pipe(
    Effect.mapError(wayOut("This app has asked too much in a minute")),
  );

const DAILY = { read: "This app has made all of its reads for today", checkout: "This app has opened all of its purchases for today" };

/** Also refuses an app that was suspended a moment ago, whatever this isolate remembers of it. */
export const spendDay = (registry: GatewayClients["registry"], clientId: ClientId, kind: QuotaKind) =>
  registry.spendQuota({ clientId, kind }).pipe(Effect.mapError(wayOut(DAILY[kind])));
