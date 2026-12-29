import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema, resolveRequestId } from "@sibylline-labs/hera";
import { bffClient, rpcBoundary, type BffFetcher } from "@sibylline-labs/hera/v1";
import type { ReplayStore } from "@sibylline-labs/mandate";
import {
  assessDelayRepay,
  BoardQuery,
  type DarwinBoardBinding,
  type DepartureBoard,
} from "@open-gbr/darwin-ingest/contract";
import {
  type CouponType,
  CrsCode,
  type DelayRepayResult,
  type DelayRepayScheme,
  formatGbp,
  mintPence,
  type Pence,
} from "@open-gbr/rail-core";
import {
  buildTestEticket,
  searchSplitTickets,
  type SplitLegSummary,
  type TestEticket,
} from "./corridors.ts";
import type { JourneyBinding } from "./journey.ts";
import {
  formatCrsRoute,
  type PresentedMandate,
  signGatewayAttestation,
  type VerifiedMandate,
  verifyMandate,
} from "./mandate.ts";

const MAX_ISSUE_BODY_BYTES = 65_536;

export interface BookingEnv {
  readonly SESSION_SIGNING_KEY: string;
  readonly DARWIN?: DarwinBoardBinding;
  readonly JOURNEY?: JourneyBinding | BffFetcher;
  readonly TIS?: BffFetcher;
}

export const IssueTicketRequest = Schema.Struct({
  from: CrsCode,
  to: CrsCode,
  farePence: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }))),
  couponType: Schema.optionalKey(Schema.Literals(["single", "season", "outward", "return"])),
  scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
  mandate: Schema.optionalKey(Schema.Unknown),
});
export type IssueTicketRequest = typeof IssueTicketRequest.Type;

export interface BookingDelayRepayStatus {
  readonly status: "live_assessed" | "unavailable";
  readonly scheme: DelayRepayScheme;
  readonly boardSource?: DepartureBoard["source"];
  readonly matchingServices: number;
  readonly eligibleServices: number;
  readonly maxRefundPence: Pence;
  readonly maxRefundDisplay: string;
  readonly sampleServiceId?: string;
  readonly sampleAssessment?: DelayRepayResult | null;
}

export interface IssuedTicketResponse {
  readonly ok: true;
  readonly mode: "test-unaccredited";
  readonly from: CrsCode;
  readonly to: CrsCode;
  readonly crsRoute: string;
  readonly farePence: Pence;
  readonly fareDisplay: string;
  readonly bookingFeePence: Pence;
  readonly bookingFeeDisplay: string;
  readonly legs: ReadonlyArray<SplitLegSummary>;
  readonly mandate: VerifiedMandate;
  readonly eticket: TestEticket;
  readonly delayRepay: BookingDelayRepayStatus;
  readonly tisService: string;
}

export interface BookTicketOptions {
  readonly httpRequest?: Request;
  readonly rawBody?: Uint8Array;
  readonly replayStore?: ReplayStore;
  readonly expectedRpId?: string;
  readonly expectedOrigin?: string;
  readonly expectedRequestOrigin?: string;
  readonly now?: number;
}

function makeTisClient(getBinding: () => BffFetcher | null | undefined) {
  return bffClient({
    to: "srn:door:open-gbr-tis/issue",
    in: ["srn:obj:tis/mandate#verified"],
    getBinding,
    service: "tis",
  });
}

function makeJourneyClient(getBinding: () => BffFetcher | null | undefined) {
  return bffClient({
    to: "srn:door:open-gbr-journey/search",
    in: ["srn:obj:journey/query#raw"],
    getBinding,
    service: "journey",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBffFetcher(binding: JourneyBinding | BffFetcher): binding is BffFetcher {
  return "fetch" in binding && typeof binding.fetch === "function";
}

/**
 * Probes the optional `JOURNEY` service binding (when bound) before resolving a split-ticket
 * search through the corridor solver. Never fails open on invalid CRS inputs.
 */
export const queryCorridorSplit = Hera.fn("Gateway.queryCorridorSplit")(function* (
  getEnv: () => BookingEnv,
  input: { readonly from: CrsCode; readonly to: CrsCode; readonly throughOnly?: boolean },
) {
  const binding = getEnv().JOURNEY;
  if (binding !== undefined && isBffFetcher(binding)) {
    const journey = makeJourneyClient(() => binding);
    yield* journey.send({
      method: "GET",
      path: `/v1/journeys/search?from=${input.from}&to=${input.to}`,
    });
  }
  return yield* searchSplitTickets(input);
});

const assessCorridorDelayRepay = Hera.fn("Gateway.assessCorridorDelayRepay")(function* (
  getDarwin: () => DarwinBoardBinding | undefined,
  input: {
    readonly from: CrsCode;
    readonly to: CrsCode;
    readonly farePence: Pence;
    readonly couponType: CouponType;
    readonly scheme: DelayRepayScheme;
  },
) {
  const zero = yield* mintPence(0).pipe(Effect.orDie);
  const binding = getDarwin();
  if (binding === undefined) {
    return {
      status: "unavailable",
      scheme: input.scheme,
      matchingServices: 0,
      eligibleServices: 0,
      maxRefundPence: zero,
      maxRefundDisplay: formatGbp(zero),
    } satisfies BookingDelayRepayStatus;
  }

  const darwin = rpcBoundary(
    { to: "srn:door:open-gbr-darwin-ingest/board", in: ["srn:obj:darwin/board-query#raw"] },
    () => binding,
    { service: "darwin" },
  );

  const boardResult = yield* HeraSchema.decode(BoardQuery, {
    crs: input.from,
    to: input.to,
    rows: 10,
  }).pipe(
    Effect.flatMap((query) => darwin.board(query)),
    Effect.map((board) => ({ ok: true as const, board })),
    Effect.catch(() => Effect.succeed({ ok: false as const })),
  );

  if (!boardResult.ok) {
    return {
      status: "unavailable",
      scheme: input.scheme,
      matchingServices: 0,
      eligibleServices: 0,
      maxRefundPence: zero,
      maxRefundDisplay: formatGbp(zero),
    } satisfies BookingDelayRepayStatus;
  }

  const ticket = {
    singleLegPence: input.farePence,
    isReturnTicket: input.couponType === "return",
    scheme: input.scheme,
  } as const;

  let eligibleServices = 0;
  let maxRefundPence = zero;
  let sampleServiceId: string | undefined;
  let sampleAssessment: DelayRepayResult | null | undefined;

  for (const svc of boardResult.board.services) {
    const assessment = svc.delay === null ? null : assessDelayRepay(svc.delay, ticket);
    if (sampleServiceId === undefined) {
      sampleServiceId = svc.serviceId;
      sampleAssessment = assessment;
    }
    if (assessment?.eligible) {
      eligibleServices += 1;
      if (assessment.refundPence > maxRefundPence) {
        maxRefundPence = assessment.refundPence;
        sampleServiceId = svc.serviceId;
        sampleAssessment = assessment;
      }
    }
  }

  return {
    status: "live_assessed",
    scheme: input.scheme,
    boardSource: boardResult.board.source,
    matchingServices: boardResult.board.services.length,
    eligibleServices,
    maxRefundPence,
    maxRefundDisplay: formatGbp(maxRefundPence),
    ...(sampleServiceId === undefined ? {} : { sampleServiceId }),
    ...(sampleAssessment === undefined ? {} : { sampleAssessment }),
  } satisfies BookingDelayRepayStatus;
});

/**
 * Verifies a passkey-signed `@sibylline-labs/mandate` proof, mints `srn:obj:tis/mandate#verified`,
 * forwards the HMAC-attested issuance request to `apps/tis` over `bffClient`, and returns a
 * test-watermarked RSPS3001 Type 06 eTicket plus Delay Repay status.
 *
 * Fail-closed guarantee: any cryptographic, expiry, attenuation, route, or spend-cap failure
 * returns HTTP 403 (`MandateVerificationError`) BEFORE `env.TIS` is ever invoked.
 */
export const bookTicketWithMandate = Hera.fn("Gateway.bookTicketWithMandate")(function* (
  getEnv: () => BookingEnv,
  rawInput: IssueTicketRequest,
  options: BookTicketOptions = {},
) {
  const crsRoute = formatCrsRoute(rawInput.from, rawInput.to);
  const couponType: CouponType = rawInput.couponType ?? "single";
  const scheme: DelayRepayScheme = rawInput.scheme ?? "dr15";

  const corridorResult = yield* searchSplitTickets({ from: rawInput.from, to: rawInput.to }).pipe(
    Effect.map((split) => ({ found: true as const, split })),
    Effect.catch(() => Effect.succeed({ found: false as const })),
  );

  let farePence: Pence;
  let legs: ReadonlyArray<SplitLegSummary>;
  if (rawInput.farePence !== undefined) {
    farePence = yield* mintPence(rawInput.farePence);
    legs = corridorResult.found
      ? corridorResult.split.legs
      : [
          {
            from: rawInput.from,
            to: rawInput.to,
            farePence,
            fareDisplay: formatGbp(farePence),
            ticketType: "STD",
          },
        ];
  } else if (corridorResult.found) {
    farePence = corridorResult.split.totalPence;
    legs = corridorResult.split.legs;
  } else {
    return yield* HeraError.badRequest("farePence is required for routes outside the corridor seed pack");
  }

  const presented: PresentedMandate = rawInput.mandate;

  // Fail-closed cryptographic gate: executes BEFORE any access to `env.TIS`.
  // Clock (`now`) and RP/origin pins come strictly from server-side options, never the request body.
  const verified = yield* verifyMandate({
    proof: presented,
    crsRoute,
    farePence,
    ...(options.httpRequest === undefined ? {} : { httpRequest: options.httpRequest }),
    ...(options.rawBody === undefined ? {} : { rawBody: options.rawBody }),
    ...(options.replayStore === undefined ? {} : { replayStore: options.replayStore }),
    ...(options.expectedRpId === undefined ? {} : { expectedRpId: options.expectedRpId }),
    ...(options.expectedOrigin === undefined ? {} : { expectedOrigin: options.expectedOrigin }),
    ...(options.expectedRequestOrigin === undefined
      ? {}
      : { expectedRequestOrigin: options.expectedRequestOrigin }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  const env = getEnv();
  const attestation = yield* signGatewayAttestation(env.SESSION_SIGNING_KEY, verified);

  const tis = makeTisClient(() => getEnv().TIS);
  const tisReply = yield* tis.send({
    method: "POST",
    path: "/v1/issue",
    headers: {
      "x-mandate-verified-digest": verified.chainDigest,
      "x-gateway-mandate-attestation": attestation,
    },
    body: {
      mandate: verified,
      from: rawInput.from,
      to: rawInput.to,
      crsRoute,
      farePence,
      couponType,
      legs,
    },
  });

  if (!tisReply.ok) {
    return yield* new HeraError({
      code: tisReply.status === 503 ? "service_unavailable" : "upstream_error",
      httpStatus: tisReply.status === 503 ? 503 : 502,
      publicMessage: "Ticket Issuing System failed to issue ticket",
    });
  }

  const tisData = isRecord(tisReply.value) ? tisReply.value : {};
  const tisService = typeof tisData.service === "string" ? tisData.service : "open-gbr-tis";

  const eticket = yield* buildTestEticket({
    from: rawInput.from,
    to: rawInput.to,
    totalPence: farePence,
    couponType,
    seed: `${verified.chainDigest}:${crsRoute}:${farePence}:${couponType}`,
  });

  const delayRepay = yield* assessCorridorDelayRepay(() => getEnv().DARWIN, {
    from: rawInput.from,
    to: rawInput.to,
    farePence,
    couponType,
    scheme,
  });

  const bookingFeePence = yield* mintPence(0);

  return {
    ok: true,
    mode: "test-unaccredited",
    from: rawInput.from,
    to: rawInput.to,
    crsRoute,
    farePence,
    fareDisplay: formatGbp(farePence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    legs,
    mandate: verified,
    eticket,
    delayRepay,
    tisService,
  } satisfies IssuedTicketResponse;
});

function readBoundedBody(request: Request, maxBytes: number): Effect.Effect<Uint8Array, HeraError> {
  return Effect.gen(function* () {
    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return yield* HeraError.payloadTooLarge();
      }
    }
    const bytes = yield* Effect.tryPromise({
      try: async () => new Uint8Array(await request.arrayBuffer()),
      catch: () => HeraError.badRequest("Unable to read request body"),
    });
    if (bytes.byteLength > maxBytes) {
      return yield* HeraError.payloadTooLarge();
    }
    return bytes;
  });
}

/** Public HTTP checkout route (`POST /v1/tickets/issue`) gated by `@sibylline-labs/mandate`. */
export function makeBookingRoutes(
  getEnv: () => BookingEnv,
  options: Omit<BookTicketOptions, "httpRequest" | "rawBody"> = {},
) {
  const issueTicket = Hera.publicRoute({
    name: "Gateway.issueTicket",
    method: "POST",
    path: "/v1/tickets/issue",
    service: "open-gbr-gateway",
    handler: ({ request }) =>
      Effect.gen(function* () {
        const rawBody = yield* readBoundedBody(request, MAX_ISSUE_BODY_BYTES);
        let parsed: unknown;
        try {
          parsed = JSON.parse(new TextDecoder().decode(rawBody));
        } catch {
          return yield* new HeraError({
            code: "invalid_json",
            httpStatus: 400,
            publicMessage: "Malformed JSON request body",
          });
        }
        const decoded = yield* HeraSchema.decode(IssueTicketRequest, parsed);
        return yield* bookTicketWithMandate(getEnv, decoded, {
          ...options,
          httpRequest: request,
          rawBody,
        });
      }),
  });

  const router = Hera.router([issueTicket]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
