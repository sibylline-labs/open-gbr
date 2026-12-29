/**
 * BFF gateway seam and HTTP security guard for `open-gbr-web`.
 * Talks strictly to `open-gbr-gateway` via Cloudflare Service Binding (`GATEWAY`).
 * Zero direct vendor calls, zero owned state, zero secret custody.
 */

import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { priceCorridor, UK_CORRIDORS, type FareBand, type RailcardId } from "../lib/corridors.ts";

export interface WebEnv {
  readonly GATEWAY?: Fetcher;
}

/** @pragma:obj srn:obj:journey/query#raw (entry) */
export interface RawJourneyQuery {
  readonly queryString: string;
}

/** @pragma:obj srn:obj:journey/query#raw */
export interface GatewayJourneyResponse {
  readonly ok: boolean;
  readonly payload: unknown;
}

export const appDoor = defineDoor({
  door: "srn:door:open-gbr-web/app",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public UK national rail journey planner web application" },
});

export const gatewayClient = defineClient({
  to: "srn:door:open-gbr-gateway/api",
  in: ["srn:obj:journey/query#raw"],
});

function createBoundGatewayClient(gateway: Fetcher) {
  return defineClient({
    to: "srn:door:open-gbr-gateway/api",
    in: ["srn:obj:journey/query#raw"],
    calls: {
      async searchJourneys(query: RawJourneyQuery): Promise<GatewayJourneyResponse> {
        const upstream = await gateway.fetch(
          new Request(`https://open-gbr-gateway/api/journeys?${query.queryString}`, {
            method: "GET",
            headers: { accept: "application/json" },
          }),
        );
        if (!upstream.ok) {
          return { ok: false, payload: null };
        }
        const payload: unknown = await upstream.json();
        return { ok: true, payload };
      },
    },
  });
}

const VALID_BANDS = new Set<FareBand>(["anytime", "offpeak", "advance"]);
const VALID_RAILCARDS = new Set<RailcardId>([
  "none",
  "16-25",
  "26-30",
  "two-together",
  "senior",
  "disabled",
]);

export function problemJson(status: number, code: string, title: string, detail: string): Response {
  return new Response(
    JSON.stringify({
      type: `urn:hera:error:${code}`,
      title,
      status,
      code,
      detail,
    }),
    {
      status,
      headers: {
        "content-type": "application/problem+json; charset=utf-8",
      },
    },
  );
}

export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!headers.has("content-security-policy")) {
    headers.set(
      "content-security-policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleApiRequest(request: Request, env: WebEnv): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/healthz") {
    return Response.json({
      ok: true,
      service: "open-gbr-web",
      archetype: "Bff",
      gatewayBound: Boolean(env.GATEWAY),
    });
  }

  if (url.pathname === "/api/journeys") {
    const corridorId = url.searchParams.get("corridor") ?? "cdf-pad";
    const rawBand = (url.searchParams.get("band") ?? "anytime") as FareBand;
    const rawRailcard = (url.searchParams.get("railcard") ?? "none") as RailcardId;

    if (!UK_CORRIDORS.some((c) => c.id === corridorId)) {
      return problemJson(
        400,
        "invalid_request",
        "Unknown rail corridor",
        "corridor must match a supported UK rail corridor identifier",
      );
    }
    if (!VALID_BANDS.has(rawBand)) {
      return problemJson(
        400,
        "invalid_request",
        "Invalid fare band",
        "band must be one of anytime, offpeak, or advance",
      );
    }
    if (!VALID_RAILCARDS.has(rawRailcard)) {
      return problemJson(
        400,
        "invalid_request",
        "Invalid Railcard identifier",
        "railcard must be a supported National Rail Railcard code or none",
      );
    }

    if (env.GATEWAY) {
      try {
        const bound = createBoundGatewayClient(env.GATEWAY);
        const upstream = await bound.calls.searchJourneys({
          queryString: url.searchParams.toString(),
        });
        if (upstream.ok) {
          return Response.json({
            source: "gateway-live",
            gatewayBound: true,
            data: upstream.payload,
          });
        }
      } catch {
        // Explicit fail-closed degradation to clearly labelled reference data (never raw error text)
      }
    }

    const priced = priceCorridor(corridorId, rawBand, rawRailcard);
    return Response.json({
      source: "seeded-reference",
      gatewayBound: Boolean(env.GATEWAY),
      corridorId: priced.corridor.id,
      throughPence: priced.itinerary.throughPence,
      splitTotalPence: priced.itinerary.totalPence,
      savingsPence: priced.itinerary.savingsPence,
      savingsPercent: priced.savingsPercent,
      bookingFeePence: priced.bookingFeePence,
      legs: priced.itinerary.legs,
      departures: priced.departuresWithRepay,
    });
  }

  return problemJson(404, "not_found", "API route not found", `No BFF endpoint at ${url.pathname}`);
}

export interface WorkerWaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WebFetchHandler {
  fetch(request: Request, env: WebEnv, ctx: WorkerWaitUntil): Response | Promise<Response>;
}

/**
 * Routes `/healthz` and `/api/*` through the governed BFF gateway seam and falls through
 * to TanStack Start SSR for HTML/asset requests, attaching strict security headers on every response.
 */
export function createWebFetchHandler(
  ssrFetch: (request: Request) => Response | Promise<Response>,
): WebFetchHandler {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const response =
        url.pathname === "/healthz" || url.pathname.startsWith("/api/")
          ? await handleApiRequest(request, env)
          : await ssrFetch(request);
      return withSecurityHeaders(response);
    },
  };
}
