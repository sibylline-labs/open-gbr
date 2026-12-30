import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema, resolveRequestId } from "@sibylline-labs/hera";
import {
  buildRsps3030GoogleWalletPass,
  CrsCode,
  normalizeRailcardCode,
  parseGoogleServiceAccountKey,
  RAILCARD_RULES,
  RailcardQuerySchema,
  signGoogleWalletSaveJwt,
  ZERO_PENCE,
  type Rsps3030GoogleWalletPass,
} from "@open-gbr/rail-core";
import type { TisBinding } from "../../tis/src/contract.ts";
import { ClockTime, makeTisRpcClient, readJsonBody, TravelDate } from "./booking.ts";

export interface GoogleWalletEnv {
  readonly TIS?: TisBinding;
  readonly GOOGLE_WALLET_ISSUER_ID?: string;
  readonly GOOGLE_WALLET_SERVICE_ACCOUNT_KEY?: string;
}

/** Names of stations, operators and tickets. A caller writes these on a pass this gateway signs, so a full web or email address is refused. */
const DisplayName = Schema.String.check(Schema.isPattern(/^[\p{L}\p{N}][\p{L}\p{N} .,&'\u2019()+-]{0,63}$/u));
const Place = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{1,4}$/));

const WalletLeg = Schema.Struct({
  departureTime: ClockTime,
  arrivalTime: Schema.optionalKey(ClockTime),
  tocName: DisplayName,
  fromName: DisplayName,
  toName: DisplayName,
  fromCrs: Schema.optionalKey(CrsCode),
  toCrs: Schema.optionalKey(CrsCode),
  coach: Schema.optionalKey(Place),
  seat: Schema.optionalKey(Place),
});

/** What the ticket shows that its barcode does not say. The fare, date, class and passenger are read from the barcode. */
export const GoogleWalletRequest = Schema.Struct({
  barcode233: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{233}$/)),
  from: CrsCode,
  to: CrsCode,
  fromName: DisplayName,
  toName: DisplayName,
  ticketName: DisplayName,
  routeDescription: DisplayName,
  couponType: Schema.Literals(["single", "season", "outward", "return"]),
  purchaseDate: TravelDate,
  departureTime: Schema.optionalKey(ClockTime),
  restrictionCode: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Z0-9]{1,5}$/))),
  railcard: Schema.optionalKey(RailcardQuerySchema),
  legs: Schema.optionalKey(Schema.Array(WalletLeg).check(Schema.isMaxLength(12))),
});
export type GoogleWalletRequest = typeof GoogleWalletRequest.Type;

export interface GoogleWalletResponse extends Rsps3030GoogleWalletPass {
  readonly configured: boolean;
  /** Null until this gateway holds a Google Wallet issuer id and service account key. */
  readonly saveUrl: string | null;
}

const misconfigured = () =>
  new HeraError({
    code: "google_wallet_unavailable",
    httpStatus: 503,
    publicMessage: "Google Wallet is set up incorrectly on this service, so it cannot sign a pass",
  });

/**
 * Turns a ticket into a Google Wallet pass, and into a save link when this gateway can sign one.
 * The ticketing system verifies the barcode first, so an altered ticket never becomes a pass.
 */
export const issueGoogleWalletPass = Hera.fn("Gateway.issueGoogleWalletPass")(function* (
  env: GoogleWalletEnv,
  request: GoogleWalletRequest,
  issuedAtSeconds: number,
) {
  if (env.TIS === undefined) {
    return yield* new HeraError({
      code: "tis_unavailable",
      httpStatus: 503,
      publicMessage: "Ticket Issuing System binding is not configured",
    });
  }
  const issuerId = env.GOOGLE_WALLET_ISSUER_ID?.trim();
  const keyJson = env.GOOGLE_WALLET_SERVICE_ACCOUNT_KEY?.trim();
  const signing = issuerId && keyJson ? { issuerId, keyJson } : null;

  const { payload, ...ticket } = yield* makeTisRpcClient(env.TIS).verifyEticket(request.barcode233);
  const railcard = request.railcard === undefined ? null : normalizeRailcardCode(request.railcard);
  const restrictionCode = request.restrictionCode ?? payload.restrictionCode;
  const pass = yield* buildRsps3030GoogleWalletPass(
    {
      barcode: ticket.barcode,
      utn: ticket.utn,
      issuingSystemId: ticket.header.issuingSystemId,
      isAccredited: false,
      originCrs: request.from,
      destinationCrs: request.to,
      originName: request.fromName,
      destinationName: request.toName,
      originNlc: payload.originNlc,
      destinationNlc: payload.destinationNlc,
      ticketTypeCode: payload.fareTicketType,
      ticketTypeName: request.ticketName,
      routeDescription: request.routeDescription,
      travelClass: payload.travelClass,
      passengerType: payload.passengerType,
      couponType: request.couponType,
      validFromDate: ticket.startDateIso,
      validUntilDate: ticket.startDateIso,
      purchaseDate: request.purchaseDate,
      farePence: payload.purchaseDetails?.purchasePricePence ?? ZERO_PENCE,
      ...(request.departureTime ? { departureTime: request.departureTime } : {}),
      ...(payload.purchaseDetails?.purchaseReferenceCode ? { purchaseReference: payload.purchaseDetails.purchaseReferenceCode } : {}),
      ...(restrictionCode ? { restrictionCode } : {}),
      ...(railcard ? { railcardLabel: RAILCARD_RULES[railcard].name } : {}),
      ...(request.legs ? { itineraryLegs: request.legs } : {}),
    },
    signing ? { issuerId: signing.issuerId } : {},
  );
  if (signing === null) return { configured: false, saveUrl: null, ...pass } satisfies GoogleWalletResponse;

  const { saveUrl } = yield* parseGoogleServiceAccountKey(signing.keyJson).pipe(
    Effect.flatMap((serviceAccount) => signGoogleWalletSaveJwt({ pass, serviceAccount, issuedAtSeconds })),
    Effect.mapError(misconfigured),
  );
  return { configured: true, saveUrl, ...pass } satisfies GoogleWalletResponse;
});

export const GOOGLE_WALLET_PATH = "/v1/tickets/google-wallet";

export function makeGoogleWalletRoutes(getEnv: () => GoogleWalletEnv) {
  const router = Hera.router([
    Hera.publicRoute({
      name: "Gateway.googleWalletPass",
      method: "POST",
      path: GOOGLE_WALLET_PATH,
      service: "open-gbr-gateway",
      handler: ({ request }) =>
        Effect.gen(function* () {
          const { parsed } = yield* readJsonBody(request);
          const decoded = yield* HeraSchema.decode(GoogleWalletRequest, parsed);
          return yield* issueGoogleWalletPass(getEnv(), decoded, Math.floor(Date.now() / 1000));
        }),
    }),
  ]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
