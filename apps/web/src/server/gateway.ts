/**
 * BFF gateway seam and HTTP security guard for `open-gbr-web`.
 *
 * Talks strictly to `open-gbr-gateway` via Cloudflare Service Binding (`GATEWAY`)
 * to its `InternalGatewayEntrypoint`, over its real `/v1/*` routes:
 *   - `GET  /v1/journeys/search`
 *   - `GET  /v1/fares`
 *   - `GET  /v1/stations`
 *   - `GET  /v1/stations/:crs/departures`
 *   - `GET  /v1/stations/:crs/delay-repay`
 *   - `GET  /v1/live/{snapshot,health,areas/:area,trains/:id}` and the `/v1/live/stream` WebSocket
 *   - `POST /v1/tickets/issue`
 *   - `POST /v1/tickets/delay-repay`
 *   - `POST /v1/tickets/{refund,change}` and `/quote` under each
 *   - `POST /v1/tickets/google-wallet`
 *   - `GET  /v1/orders/:reconcileKey/status`
 *   - `POST /v1/orders/pickup`, whose secret is in the body
 *   - `GET|POST /v1/assist`, `GET /v1/assist/:id` and `POST /v1/assist/:id/{amend,cancel}`
 *   - `/v1/auth/*`, `/v1/account*`, `/v1/oauth/*` and `/v1/checkout/*`, in `account.ts`, which holds the session cookie
 *   - `POST /v1/chat/stream`, in `chat.ts`
 *   - `GET  /.well-known/{oauth-authorization-server,openid-configuration,jwks.json}`, in `oauth.ts`
 *
 * Fail-closed rules:
 * - When `env.GATEWAY` is bound, upstream status codes and RFC 7807 `problem+json`
 *   refusals propagate directly (never silently masked with fake 200 data).
 * - When `env.GATEWAY` is absent (Vite local dev without service bindings),
 *   read-only routes degrade to a clearly badged zero-key `@open-gbr/rail-core`
 *   fallback (`x-open-gbr-source: rail-core-local-fallback`), while `POST /api/tickets/*`
 *   fails closed with HTTP 503 (`gateway_unbound`).
 * - Zero direct vendor calls, zero owned state, zero secret custody.
 */

import * as Effect from "effect/Effect";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import {
  evaluateRailcardDiscount,
  findFares,
  formatGbp,
  normalizeRailcardCode,
  optimizeJourneySplit,
  planJourneys,
  searchStations,
  toIsoDate,
  type DelayRepayScheme,
  type FareQuote,
  type IsoDate,
  type Journey,
  type JourneySplitResult,
  type Pence,
  type RailcardDiscountResult,
  type RailDataset,
  ZERO_PENCE,
  pence,
} from "@open-gbr/rail-core";
import {
  buildLocalFallbackDepartures,
  DEFAULT_TRAVEL_DATE,
  formatClockMinutes,
  getCoreDataset,
  parseRailcardSelection,
  priceCorridorFromCore,
  resolveCorridorPreset,
  type FareBand,
} from "../lib/corridors.ts";
import { CEREMONY_RETURN_PATH, GITHUB_CALLBACK_PATH, handleAccount, handleCeremonyReturn, handleGithubReturn, isAccountRoute } from "./account.ts";
import { handleCampaign, isCampaignRoute } from "./campaign.ts";
import { handleChat, isChatRoute } from "./chat.ts";
import { handleOAuth, isOAuthPath } from "./oauth.ts";
import { gatewayUnbound, problemJson, proxyToGateway, readCappedBody, type WebEnv } from "./proxy.ts";
import { FILM_ORIGIN } from "../lib/film.ts";
import { getDocMarkdownByPath, getLlmsFullTxt, getLlmsOverviewText, getLlmsTxt } from "../lib/docs/registry.ts";

export type { WebEnv };

export const appDoor = defineDoor({
  door: "srn:door:open-gbr-web/app",
  accepts: [
    "srn:obj:journey/query#raw",
    "srn:obj:accounts/session#presented",
    "srn:obj:campaign/mp-query#raw",
    "srn:obj:campaign/signature#presented",
    "srn:obj:chat/turn#raw",
  ],
  open: { because: "public UK national rail journey planner web application, with optional passenger sign-in" },
});

export const gatewayClient = defineClient({
  to: "srn:door:open-gbr-gateway/internal",
  in: [
    "srn:obj:journey/query#raw",
    "srn:obj:accounts/session#presented",
    "srn:obj:campaign/mp-query#raw",
    "srn:obj:campaign/signature#presented",
    "srn:obj:chat/turn#raw",
  ],
});

const CRS_RE = /^[A-Z]{3}$/;
const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LIMIT_RE = /^([1-9]|1\d|20)$/;
const FARE_PENCE_RE = /^\d{1,7}$/;
const VALID_BANDS = new Set<FareBand>(["anytime", "offpeak", "advance"]);

const FORWARDED_POST_HEADERS = [
  "content-type",
  "accept",
  "x-request-id",
  "authorization",
  "signature",
  "signature-input",
  "content-digest",
  "x-mandate-proof",
  "x-mandate-pop",
] as const;

const FORWARDED_MCP_HEADERS = [
  ...FORWARDED_POST_HEADERS,
  "cf-connecting-ip",
  "mcp-session-id",
  "mcp-protocol-version",
] as const;

export function withSecurityHeaders(response: Response): Response {
  // An accepted WebSocket is lost if its response is built again.
  if (response.webSocket) return response;
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!headers.has("content-security-policy")) {
    headers.set(
      "content-security-policy",
      `default-src 'self'; img-src 'self' data:; media-src 'self' ${FILM_ORIGIN}; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'`,
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function localFallbackJson(payload: Record<string, unknown>, status = 200): Response {
  return Response.json(
    {
      source: "rail-core-local-fallback",
      gatewayBound: false,
      ...payload,
    },
    {
      status,
      headers: {
        "x-open-gbr-source": "rail-core-local-fallback",
      },
    },
  );
}

function parseClockMinutes(text: string): number {
  const [hours = "0", minutes = "0"] = text.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function moment(minutes: number) {
  return { time: formatClockMinutes(minutes), dayOffset: Math.floor(minutes / 1440) };
}

function optionalMoment(minutes: number | null) {
  return minutes === null ? null : moment(minutes);
}

function fareBody(fare: FareQuote, discount?: RailcardDiscountResult) {
  const { pence: amountPence, ...rest } = fare;
  if (!discount) {
    return { amountPence, display: formatGbp(amountPence), ...rest };
  }
  return {
    amountPence: discount.discountedPence,
    display: formatGbp(discount.discountedPence),
    originalPence: discount.originalPence,
    discountPence: discount.discountPence,
    railcard: {
      code: discount.railcard,
      eligible: discount.eligible,
      reason: discount.reason,
      minimumFarePence: discount.minimumFarePence,
      minimumFareApplied: discount.minimumFareApplied,
      julyAugustExempt: discount.julyAugustExempt,
    },
    ...rest,
  };
}

function splitTicketBody(dataset: RailDataset, split: JourneySplitResult) {
  const name = (crs: string) => ({ crs, name: dataset.stations.get(crs)?.name ?? crs });
  const throughPence: Pence | null = split.throughPence;
  const splitPence: Pence | null = split.splitPence;
  const savingsPence: Pence = split.savingsPence;
  const bookingFeePence: Pence = split.bookingFeePence;

  return {
    throughPence,
    throughDisplay: throughPence !== null ? formatGbp(throughPence) : null,
    splitPence,
    splitDisplay: splitPence !== null ? formatGbp(splitPence) : null,
    savingsPence,
    savingsDisplay: formatGbp(savingsPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    isSplit: split.isSplit,
    splitStations: split.splitStations,
    railcard: split.railcard,
    routeing: {
      permitted: split.routeing.permitted,
      reason: split.routeing.reason,
      matchedMaps: split.routeing.matchedMaps,
      crossLondonTransfer: split.routeing.crossLondonTransfer,
      malteseCrossRequired: split.routeing.malteseCrossRequired,
    },
    legs: split.legs.map((leg) => ({
      from: name(leg.from),
      to: name(leg.to),
      amountPence: leg.farePence,
      originalPence: leg.originalPence,
      display: formatGbp(leg.farePence),
      ticket: leg.ticket,
      route: leg.route,
      toc: leg.toc,
      restriction: {
        code: leg.restriction.code,
        valid: leg.restriction.valid,
        reason: leg.restriction.reason,
        description: leg.restriction.description,
      },
      railcard: leg.railcard
        ? {
            code: leg.railcard.railcard,
            eligible: leg.railcard.eligible,
            reason: leg.railcard.reason,
            discountPence: leg.railcard.discountPence,
            minimumFarePence: leg.railcard.minimumFarePence,
            minimumFareApplied: leg.railcard.minimumFareApplied,
            julyAugustExempt: leg.railcard.julyAugustExempt,
          }
        : null,
    })),
  };
}

function journeyBody(dataset: RailDataset, journey: Journey, split: JourneySplitResult) {
  const name = (crs: string) => ({ crs, name: dataset.stations.get(crs)?.name ?? crs });
  return {
    departure: moment(journey.departure),
    arrival: moment(journey.arrival),
    durationMinutes: journey.arrival - journey.departure,
    changes: journey.changes,
    legs: journey.legs.map((leg) => ({
      trainUid: leg.uid,
      toc: leg.toc,
      from: name(leg.from),
      to: name(leg.to),
      departure: moment(leg.departure),
      arrival: moment(leg.arrival),
      calls: leg.calls.map((call) => ({
        ...name(call.crs),
        arrival: optionalMoment(call.arrival),
        departure: optionalMoment(call.departure),
        platform: call.platform,
      })),
    })),
    splitTicket: splitTicketBody(dataset, split),
  };
}

function handleLocalJourneysSearch(searchParams: URLSearchParams): Response {
  const fromCrs = (searchParams.get("from") ?? "").toUpperCase();
  const toCrs = (searchParams.get("to") ?? "").toUpperCase();
  const dateRaw = searchParams.get("date") ?? "";
  const departAfterRaw = searchParams.get("departAfter");
  const limitRaw = searchParams.get("limit");
  const railcardRaw = searchParams.get("railcard");

  if (!CRS_RE.test(fromCrs) || !CRS_RE.test(toCrs)) {
    return problemJson(400, "invalid_query", "Invalid CRS station code", "from and to must be 3-letter CRS codes");
  }
  const date = toIsoDate(dateRaw);
  if (!date) {
    return problemJson(400, "invalid_query", "Invalid travel date", "date must be a valid YYYY-MM-DD calendar date");
  }
  if (departAfterRaw !== null && !CLOCK_RE.test(departAfterRaw)) {
    return problemJson(400, "invalid_query", "Invalid departAfter time", "departAfter must be HH:MM (24-hour)");
  }
  if (limitRaw !== null && !LIMIT_RE.test(limitRaw)) {
    return problemJson(400, "invalid_query", "Invalid limit", "limit must be an integer between 1 and 20");
  }
  const railcard = railcardRaw ? normalizeRailcardCode(railcardRaw) : null;
  if (railcardRaw && !railcard) {
    return problemJson(400, "invalid_query", "Invalid railcard", "Unsupported UK railcard code");
  }

  const dataset = getCoreDataset();
  const fromStation = dataset.stations.get(fromCrs);
  if (!fromStation) {
    return problemJson(404, "not_found", "Station not found", `No station with CRS ${fromCrs} in local seed pack`);
  }
  const toStation = dataset.stations.get(toCrs);
  if (!toStation) {
    return problemJson(404, "not_found", "Station not found", `No station with CRS ${toCrs} in local seed pack`);
  }

  const departAfterMinutes = parseClockMinutes(departAfterRaw ?? "00:00");
  const journeys = planJourneys(dataset, {
    from: fromStation.crs,
    to: toStation.crs,
    date,
    departAfter: departAfterMinutes,
    limit: Number(limitRaw ?? 5),
  });

  const evaluatedJourneys = journeys.map((journey) => {
    const split = Effect.runSync(
      optimizeJourneySplit({
        dataset,
        journey,
        date,
        ...(railcard ? { railcard } : {}),
      }),
    );
    return journeyBody(dataset, journey, split);
  });

  const oneWay = findFares(dataset, fromStation.crs, toStation.crs, date).filter(
    ({ ticket }) => ticket.kind === "single",
  );
  const refDeparture = journeys[0]?.departure ?? departAfterMinutes;
  const fares = oneWay.map((fare) => {
    if (!railcard) return fareBody(fare);
    const discount = Effect.runSync(
      evaluateRailcardDiscount({
        railcard,
        farePence: fare.pence,
        date,
        departureMinutes: refDeparture,
        ticketCode: fare.ticket.code,
        travelClass: fare.ticket.travelClass,
        routeCode: fare.route.code,
        originCrs: fromStation.crs,
        feedData: dataset.railcardData,
      }),
    );
    return fareBody(fare, discount);
  });

  return localFallbackJson({
    from: { crs: fromStation.crs, name: fromStation.name },
    to: { crs: toStation.crs, name: toStation.name },
    date,
    timetable: { validFrom: dataset.validFrom, validTo: dataset.validTo },
    journeys: evaluatedJourneys,
    fares,
  });
}

function handleLocalFares(searchParams: URLSearchParams): Response {
  const fromCrs = (searchParams.get("from") ?? "").toUpperCase();
  const toCrs = (searchParams.get("to") ?? "").toUpperCase();
  const dateRaw = searchParams.get("date") ?? "";
  const railcardRaw = searchParams.get("railcard");
  const departAtRaw = searchParams.get("departAt");

  if (!CRS_RE.test(fromCrs) || !CRS_RE.test(toCrs)) {
    return problemJson(400, "invalid_query", "Invalid CRS station code", "from and to must be 3-letter CRS codes");
  }
  const date = toIsoDate(dateRaw);
  if (!date) {
    return problemJson(400, "invalid_query", "Invalid travel date", "date must be a valid YYYY-MM-DD calendar date");
  }
  if (departAtRaw !== null && !CLOCK_RE.test(departAtRaw)) {
    return problemJson(400, "invalid_query", "Invalid departAt time", "departAt must be HH:MM (24-hour)");
  }
  const railcard = railcardRaw ? normalizeRailcardCode(railcardRaw) : null;
  if (railcardRaw && !railcard) {
    return problemJson(400, "invalid_query", "Invalid railcard", "Unsupported UK railcard code");
  }

  const dataset = getCoreDataset();
  const fromStation = dataset.stations.get(fromCrs);
  const toStation = dataset.stations.get(toCrs);
  if (!fromStation || !toStation) {
    return problemJson(404, "not_found", "Station not found", "Unknown CRS station code in local seed pack");
  }

  const rawFares = findFares(dataset, fromStation.crs, toStation.crs, date);
  const departureMinutes = departAtRaw ? parseClockMinutes(departAtRaw) : 600;
  const fares = rawFares.map((fare) => {
    if (!railcard) return fareBody(fare);
    const discount = Effect.runSync(
      evaluateRailcardDiscount({
        railcard,
        farePence: fare.pence,
        date,
        departureMinutes,
        ticketCode: fare.ticket.code,
        travelClass: fare.ticket.travelClass,
        routeCode: fare.route.code,
        originCrs: fromStation.crs,
        feedData: dataset.railcardData,
      }),
    );
    return fareBody(fare, discount);
  });

  return localFallbackJson({
    from: { crs: fromStation.crs, name: fromStation.name },
    to: { crs: toStation.crs, name: toStation.name },
    date,
    ...(railcard ? { railcard } : {}),
    fares,
  });
}

function handleLocalStations(searchParams: URLSearchParams): Response {
  const q = searchParams.get("q") ?? "";
  const limitRaw = searchParams.get("limit");
  if (q.length < 2 || q.length > 40) {
    return problemJson(400, "invalid_query", "Invalid station query", "q must be between 2 and 40 characters");
  }
  if (limitRaw !== null && !LIMIT_RE.test(limitRaw)) {
    return problemJson(400, "invalid_query", "Invalid limit", "limit must be an integer between 1 and 20");
  }
  const dataset = getCoreDataset();
  return localFallbackJson({
    stations: searchStations(dataset, q, Number(limitRaw ?? 10)),
  });
}

function handleLocalStationBoard(
  crs: string,
  kind: "departures" | "delay-repay",
  searchParams: URLSearchParams,
): Response {
  if (!CRS_RE.test(crs)) {
    return problemJson(400, "invalid_params", "Invalid CRS station code", "crs must be a 3-letter uppercase CRS code");
  }
  const toParam = searchParams.get("to");
  if (toParam !== null && !CRS_RE.test(toParam)) {
    return problemJson(400, "invalid_query", "Invalid destination CRS", "to must be a 3-letter uppercase CRS code");
  }
  const rowsParam = searchParams.get("rows");
  if (rowsParam !== null && !LIMIT_RE.test(rowsParam)) {
    return problemJson(400, "invalid_query", "Invalid rows parameter", "rows must be an integer between 1 and 20");
  }

  let singleLegPence = ZERO_PENCE;
  let isReturnTicket = false;
  let scheme: DelayRepayScheme = "dr15";

  if (kind === "delay-repay") {
    const farePenceRaw = searchParams.get("fare_pence") ?? "";
    if (!FARE_PENCE_RE.test(farePenceRaw)) {
      return problemJson(
        400,
        "invalid_query",
        "Invalid fare_pence",
        "fare_pence must be a non-negative integer in minor units (pence)",
      );
    }
    const ticketRaw = searchParams.get("ticket");
    if (ticketRaw !== null && ticketRaw !== "single" && ticketRaw !== "return") {
      return problemJson(400, "invalid_query", "Invalid ticket type", "ticket must be single or return");
    }
    const schemeRaw = searchParams.get("scheme");
    if (schemeRaw !== null && schemeRaw !== "dr15" && schemeRaw !== "dr30") {
      return problemJson(400, "invalid_query", "Invalid Delay Repay scheme", "scheme must be dr15 or dr30");
    }
    singleLegPence = pence(Number(farePenceRaw));
    isReturnTicket = ticketRaw === "return";
    scheme = schemeRaw ?? "dr15";
  }

  const dataset = getCoreDataset();
  const station = dataset.stations.get(crs);
  if (!station) {
    return problemJson(404, "not_found", "Station not found", `No station with CRS ${crs} in local seed pack`);
  }

  const rows = buildLocalFallbackDepartures({
    originCrs: crs,
    ...(toParam ? { destinationCrs: toParam } : {}),
    singleLegPence,
    isReturnTicket,
    scheme,
    rows: Number(rowsParam ?? 10),
  });

  const services = rows.map((row) => ({
    serviceId: row.serviceId,
    operator: row.operator,
    operatorCode: null,
    origin: station.name,
    destination: row.destinationName,
    alightingCrs: toParam ?? null,
    platform: row.platform,
    scheduledDeparture: row.scheduledTime,
    expectedDeparture: row.expectedTime,
    cancelled: row.status === "cancelled",
    delay: row.delayMinutes === null ? null : { minutes: row.delayMinutes, basis: "arrival" as const },
    reason: null,
    ...(kind === "delay-repay" ? { delayRepay: row.delayRepay } : {}),
  }));

  return localFallbackJson({
    attribution: "Local @open-gbr/rail-core seed fallback (GATEWAY service binding absent)",
    crs: station.crs,
    stationName: station.name,
    services,
    ...(kind === "delay-repay"
      ? {
          ticket: { singleLegPence, isReturnTicket, scheme },
          notice: "Estimate only. Local @open-gbr/rail-core fallback (GATEWAY binding absent).",
        }
      : {}),
  });
}

async function handleLegacyCorridorJourneys(url: URL, env: WebEnv): Promise<Response> {
  const corridorId = url.searchParams.get("corridor") ?? "pad-cdf";
  const rawBand = (url.searchParams.get("band") ?? "anytime") as FareBand;
  const rawRailcard = url.searchParams.get("railcard") ?? "none";

  const corridor = resolveCorridorPreset(corridorId);
  if (!corridor) {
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
  const railcard = parseRailcardSelection(rawRailcard);
  if (railcard === null) {
    return problemJson(
      400,
      "invalid_request",
      "Invalid Railcard identifier",
      "railcard must be a supported National Rail Railcard code or none",
    );
  }

  const dateRaw = url.searchParams.get("date");
  const date: IsoDate = (dateRaw ? toIsoDate(dateRaw) : null) ?? DEFAULT_TRAVEL_DATE;
  if (dateRaw && !toIsoDate(dateRaw)) {
    return problemJson(400, "invalid_request", "Invalid travel date", "date must be YYYY-MM-DD");
  }

  if (env.GATEWAY) {
    const qs = new URLSearchParams({
      from: corridor.origin.crs,
      to: corridor.destination.crs,
      date,
      departAfter: corridor.departAfterByBand[rawBand],
    });
    if (railcard !== "none") {
      qs.set("railcard", railcard);
    }
    const upstream = await proxyToGateway(env.GATEWAY, {
      method: "GET",
      pathAndQuery: `/v1/journeys/search?${qs.toString()}`,
    });
    if (!upstream.ok) {
      return upstream;
    }
    const data: unknown = await upstream.json();
    return Response.json(
      {
        source: "gateway-live",
        gatewayBound: true,
        corridorId: corridor.id,
        data,
      },
      {
        headers: { "x-open-gbr-source": "gateway-live" },
      },
    );
  }

  const priced = priceCorridorFromCore(corridor.id, rawBand, railcard, date);
  return localFallbackJson({
    corridorId: priced.corridor.id,
    date: priced.date,
    throughPence: priced.throughPence,
    splitTotalPence: priced.splitTotalPence,
    savingsPence: priced.savingsPence,
    savingsPercent: priced.savingsPercent,
    bookingFeePence: priced.bookingFeePence,
    anytimeReturnBenchmarkPence: priced.anytimeReturnBenchmarkPence,
    legs: priced.legs,
    departures: priced.departuresWithRepay,
  });
}

/** Each needs the gateway: to verify a Mandate, or to verify a ticket and sign its wallet pass. */
const TICKET_ACTIONS: ReadonlySet<string> = new Set([
  "/api/tickets/issue",
  "/api/tickets/delay-repay",
  "/api/tickets/refund/quote",
  "/api/tickets/refund",
  "/api/tickets/change/quote",
  "/api/tickets/change",
  "/api/tickets/google-wallet",
]);

const ASSIST_ROUTE_RE = /^\/api\/assist(?:\/[0-9a-f-]{36}(\/(?:amend|cancel))?)?$/;

/**
 * Passenger Assist. The page proves the ticket with its barcode, in a header so that no log of addresses holds it. The
 * session cookie is not read here, so another site has nothing of the visitor's to send with.
 */
async function handleAssist(request: Request, env: WebEnv, pathname: string): Promise<Response> {
  const single = pathname !== "/api/assist";
  const action = ASSIST_ROUTE_RE.exec(pathname)?.[1] !== undefined;
  const allow = action ? "POST" : single ? "GET" : "GET, POST";
  if (!allow.split(", ").includes(request.method)) {
    return problemJson(405, "method_not_allowed", "Method not allowed", `${allow} is required for ${pathname}`, { allow });
  }
  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for Passenger Assist", `${pathname} requires the open-gbr-gateway service binding`);
  }
  const method = request.method === "GET" ? "GET" : "POST";
  const body = method === "POST" ? await readCappedBody(request) : null;
  if (body instanceof Response) return body;
  const headers = new Headers({ "content-type": "application/json" });
  const ticket = request.headers.get("x-rail-ticket");
  if (ticket !== null) headers.set("x-rail-ticket", ticket);
  const upstream = await proxyToGateway(env.GATEWAY, { method, pathAndQuery: pathname.replace(/^\/api\//, "/v1/"), headers, body });
  const reply = new Response(upstream.body, upstream);
  reply.headers.set("cache-control", "no-store");
  return reply;
}

async function handleTicketAction(request: Request, env: WebEnv, pathname: string): Promise<Response> {
  if (request.method !== "POST") {
    return problemJson(
      405,
      "method_not_allowed",
      "Method not allowed",
      `POST is required for ${pathname}`,
      { allow: "POST" },
    );
  }

  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for ticketing", `POST ${pathname} requires the open-gbr-gateway service binding`);
  }

  const rawBody = await readCappedBody(request);
  if (rawBody instanceof Response) return rawBody;

  const forwardHeaders = new Headers();
  for (const name of FORWARDED_POST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      forwardHeaders.set(name, value);
    }
  }
  if (!forwardHeaders.has("content-type")) {
    forwardHeaders.set("content-type", "application/json");
  }

  return proxyToGateway(env.GATEWAY, {
    method: "POST",
    pathAndQuery: pathname.replace(/^\/api\//, "/v1/"),
    headers: forwardHeaders,
    body: rawBody,
  });
}

async function handleMcpProxy(request: Request, env: WebEnv): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") {
    return problemJson(
      405,
      "method_not_allowed",
      "Method not allowed",
      "POST or DELETE is required for /mcp",
      { allow: "POST, DELETE" },
    );
  }

  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for MCP", "/mcp requires the open-gbr-gateway service binding");
  }

  const rawBody = request.method === "POST" ? await readCappedBody(request) : null;
  if (rawBody instanceof Response) return rawBody;

  const forwardHeaders = new Headers();
  for (const name of FORWARDED_MCP_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      forwardHeaders.set(name, value);
    }
  }
  if (request.method === "POST" && !forwardHeaders.has("content-type")) {
    forwardHeaders.set("content-type", "application/json");
  }

  return proxyToGateway(env.GATEWAY, {
    method: request.method,
    pathAndQuery: "/mcp",
    headers: forwardHeaders,
    body: rawBody,
  });
}

const LIVE_ROUTE_RE = /^\/api\/live\/(?:snapshot|stream|health|areas\/[A-Za-z0-9]{2}|trains\/[^/]{1,64})$/;

/** The live railway is never made up here. With no gateway the page runs its own replay, and says so. */
function handleLive(request: Request, env: WebEnv, url: URL): Promise<Response> | Response {
  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for live trains", `${url.pathname} requires the open-gbr-gateway service binding`);
  }
  // The upgrade is in the headers, and so is the address the service counts sockets by. The session is not its business.
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  return proxyToGateway(env.GATEWAY, {
    method: "GET",
    pathAndQuery: `${url.pathname.replace(/^\/api\//, "/v1/")}${url.search}`,
    headers,
  });
}

const ORDER_STATUS_RE = /^\/api\/orders\/[^/]{1,512}\/status$/;
const ORDER_PICKUP_PATH = "/api/orders/pickup";

/** An order's status, or its ticket for the buyer's secret. The gateway counts both by the caller's network. */
async function handleOrder(request: Request, env: WebEnv, pathname: string): Promise<Response> {
  const method = pathname === ORDER_PICKUP_PATH ? "POST" : "GET";
  if (request.method !== method) {
    return problemJson(405, "method_not_allowed", "Method not allowed", `${method} is required for this route`, { allow: method });
  }
  if (!env.GATEWAY) {
    return gatewayUnbound("Gateway binding required for orders", "Orders require the open-gbr-gateway service binding");
  }
  const headers = new Headers({ accept: "application/json" });
  const address = request.headers.get("cf-connecting-ip");
  if (address !== null) headers.set("cf-connecting-ip", address);
  let body: ArrayBuffer | null = null;
  if (method === "POST") {
    const read = await readCappedBody(request);
    if (read instanceof Response) return read;
    body = read;
    headers.set("content-type", "application/json");
  }
  return proxyToGateway(env.GATEWAY, { method, pathAndQuery: pathname.replace(/^\/api\//, "/v1/"), headers, body });
}
const STATION_SUBROUTE_RE = /^\/api\/stations\/([^/]+)\/(departures|delay-repay)$/;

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

  if (url.pathname === "/mcp") {
    return handleMcpProxy(request, env);
  }

  if (url.pathname === GITHUB_CALLBACK_PATH) {
    return handleGithubReturn(request, env, url);
  }

  if (isAccountRoute(url.pathname)) {
    return handleAccount(request, env, url);
  }

  if (isCampaignRoute(url.pathname)) {
    return handleCampaign(request, env, url);
  }

  if (isChatRoute(url.pathname)) {
    return handleChat(request, env, url);
  }
  if (ASSIST_ROUTE_RE.test(url.pathname)) {
    return handleAssist(request, env, url.pathname);
  }

  if (TICKET_ACTIONS.has(url.pathname)) {
    return handleTicketAction(request, env, url.pathname);
  }

  if (url.pathname === ORDER_PICKUP_PATH || ORDER_STATUS_RE.test(url.pathname)) {
    return handleOrder(request, env, url.pathname);
  }

  // All remaining BFF endpoints are strictly read-only GET routes.
  if (request.method !== "GET") {
    return problemJson(
      405,
      "method_not_allowed",
      "Method not allowed",
      `GET is required for ${url.pathname}`,
      { allow: "GET" },
    );
  }

  if (url.pathname === "/api/journeys/search") {
    if (env.GATEWAY) {
      return proxyToGateway(env.GATEWAY, {
        method: "GET",
        pathAndQuery: `/v1/journeys/search${url.search}`,
      });
    }
    return handleLocalJourneysSearch(url.searchParams);
  }

  if (url.pathname === "/api/fares") {
    if (env.GATEWAY) {
      return proxyToGateway(env.GATEWAY, {
        method: "GET",
        pathAndQuery: `/v1/fares${url.search}`,
      });
    }
    return handleLocalFares(url.searchParams);
  }

  if (url.pathname === "/api/stations") {
    if (env.GATEWAY) {
      return proxyToGateway(env.GATEWAY, {
        method: "GET",
        pathAndQuery: `/v1/stations${url.search}`,
      });
    }
    return handleLocalStations(url.searchParams);
  }

  if (LIVE_ROUTE_RE.test(url.pathname)) return handleLive(request, env, url);

  const stationMatch = STATION_SUBROUTE_RE.exec(url.pathname);
  if (stationMatch) {
    const crs = decodeURIComponent(stationMatch[1]!);
    const kind = stationMatch[2]! as "departures" | "delay-repay";
    if (env.GATEWAY) {
      return proxyToGateway(env.GATEWAY, {
        method: "GET",
        pathAndQuery: `/v1/stations/${encodeURIComponent(crs)}/${kind}${url.search}`,
      });
    }
    return handleLocalStationBoard(crs, kind, url.searchParams);
  }

  if (url.pathname === "/api/journeys") {
    return handleLegacyCorridorJourneys(url, env);
  }

  return problemJson(404, "not_found", "API route not found", `No BFF endpoint at ${url.pathname}`);
}

export interface WorkerWaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WebFetchHandler {
  fetch(request: Request, env: WebEnv, ctx: WorkerWaitUntil): Response | Promise<Response>;
}

function handleDocsDiscovery(request: Request, pathname: string, env: WebEnv): Response | null {
  const isOverviewOrFull = pathname === "/llms-overview.txt" || pathname === "/llms-full.txt";
  const isLlmsFallback = pathname === "/llms.txt" && !env.GATEWAY;
  const isDocMd = pathname === "/docs.md" || (pathname.startsWith("/docs/") && pathname.endsWith(".md"));
  if (!isOverviewOrFull && !isLlmsFallback && !isDocMd) return null;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return problemJson(405, "method_not_allowed", "Method not allowed", `GET is required for ${pathname}`, {
      allow: "GET, HEAD",
    });
  }

  let body: string | null = null;
  let contentType = "text/plain; charset=utf-8";
  if (pathname === "/llms-overview.txt") {
    body = getLlmsOverviewText();
  } else if (pathname === "/llms-full.txt") {
    body = getLlmsFullTxt();
  } else if (pathname === "/llms.txt") {
    body = getLlmsTxt();
  } else {
    body = getDocMarkdownByPath(pathname);
    contentType = "text/markdown; charset=utf-8";
  }

  if (body === null) {
    return problemJson(404, "not_found", "Documentation page not found", `No Markdown document at ${pathname}`);
  }
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": "public, max-age=300",
    },
  });
}

/**
 * Routes `/healthz`, `/api/*`, `/llms-overview.txt`, `/llms-full.txt`, `/docs/*.md`, and the sign-in addresses for other apps through the governed BFF gateway seam and falls through
 * to TanStack Start SSR for HTML/asset requests, attaching strict security headers on every response.
 */
export function createWebFetchHandler(
  ssrFetch: (request: Request) => Response | Promise<Response>,
): WebFetchHandler {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      // Browsers offer no passkeys and keep no `Secure` cookie on plain HTTP. A development server has a port.
      if (url.protocol === "http:" && url.port === "" && url.hostname !== "localhost") {
        url.protocol = "https:";
        return Response.redirect(url.href, 308);
      }
      const docsDiscovery = handleDocsDiscovery(request, url.pathname, env);
      let response: Response;
      if (docsDiscovery !== null) {
        response = docsDiscovery;
      } else if (url.pathname === "/healthz" || url.pathname === "/mcp" || url.pathname.startsWith("/api/")) {
        response = await handleApiRequest(request, env);
      } else if (isOAuthPath(url.pathname)) {
        const oauthRes = await handleOAuth(request, env, url);
        if (url.pathname === "/llms.txt" && oauthRes.status === 503) {
          response = new Response(request.method === "HEAD" ? null : getLlmsTxt(), {
            status: 200,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
          });
        } else {
          response = oauthRes;
        }
      } else if (url.pathname === CEREMONY_RETURN_PATH) {
        response = await handleCeremonyReturn(request, env, url);
      } else {
        response = await ssrFetch(request);
      }
      return withSecurityHeaders(response);
    },
  };
}
