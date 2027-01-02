/**
 * What the money methods of `open-gbr-tis` decode. Closed at each level, so a key nobody declared is
 * refused and never dropped. The ledger keeps its own rules; these only fix the shape.
 */
import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { AFTERCARE_CIRCUMSTANCES, TICKET_BANDS } from "../../../packages/rail-core/src/index.ts";
import type {
  Attested,
  ChangeTicketRequest,
  DarwinDelayEventClaimRequest,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssueTicketRequest,
  RefundTicketRequest,
  ResolveOrderRequest,
} from "./contract.ts";
import { RECOVERY_ACTIONS } from "./contract.ts";

const VerifiedSpendMandate = HeraSchema.closedStruct({
  mandateId: Schema.String,
  maxPence: Schema.Int,
  allowedOriginCrs: Schema.String,
  allowedDestinationCrs: Schema.String,
});

const SplitTicketLeg = HeraSchema.closedStruct({
  originCrs: Schema.String,
  destinationCrs: Schema.String,
  farePence: Schema.Int,
  ticketType: Schema.String,
  tocShares: Schema.Array(HeraSchema.closedStruct({ tocCode: Schema.String, weight: Schema.Finite })),
});

const QuotedTicket = HeraSchema.closedStruct({
  reconcileKey: Schema.String,
  sequence9: Schema.String,
  couponType: Schema.Literals(["single", "season", "outward", "return"]),
  validDate: Schema.String,
  fulfilmentMethod: Schema.Literals(["eticket", "tod", "smartcard"]),
  retailerId: Schema.String,
  isReturnTicket: Schema.Boolean,
  delayRepayScheme: Schema.Literals(["dr15", "dr30"]),
  travelClass: Schema.optionalKey(Schema.Literals(["standard", "first"])),
  ticketCode: Schema.optionalKey(Schema.String),
  ticketBand: Schema.optionalKey(Schema.Literals(TICKET_BANDS)),
  departureTime: Schema.optionalKey(Schema.String),
  pickupHash: Schema.optionalKey(Schema.String),
  party: Schema.optionalKey(
    HeraSchema.closedStruct({ adults: Schema.Int, children: Schema.Int, railcard: Schema.NullOr(Schema.String) }),
  ),
  legs: Schema.Array(SplitTicketLeg),
  seatReservation: Schema.optionalKey(
    HeraSchema.closedStruct({ holdId: Schema.String, trainKey: Schema.String, seats: Schema.Int }),
  ),
});

export const IssueTicket = HeraSchema.closedStruct({
  quote: QuotedTicket,
  mandate: VerifiedSpendMandate,
  attestation: Schema.String,
});

const PassengerClaim = HeraSchema.closedStruct({
  claimReconcileKey: Schema.String,
  utn: Schema.String,
  legIndex: Schema.Literals([0, 1]),
  delayMinutes: Schema.Int,
  delayedToc: Schema.String,
  mandate: VerifiedSpendMandate,
  attestation: Schema.String,
});

export const DarwinClaim = HeraSchema.closedStruct({
  kind: Schema.Literal("darwin_event"),
  eventId: Schema.String,
  boardingCrs: Schema.String,
  alightingCrs: Schema.NullOr(Schema.String),
  callingCrs: Schema.optionalKey(Schema.Array(Schema.String)),
  delayMinutes: Schema.Int,
  delayedToc: Schema.NullOr(Schema.String),
  serviceId: Schema.String,
  scheduledDeparture: Schema.String,
  observedAt: Schema.String,
  source: Schema.Literals(["live", "published-timetable", "fixture"]),
  attestation: Schema.String,
});

export const DelayRepayClaim = Schema.Union([PassengerClaim, DarwinClaim]);

export const ExportNightlyLennon = HeraSchema.closedStruct({
  batchId: Schema.String,
  reconcileKey: Schema.String,
  businessDate: Schema.String,
  mandate: VerifiedSpendMandate,
  attestation: Schema.String,
});

const VerifiedChangeMandate = HeraSchema.closedStruct({
  mandateId: Schema.String,
  maxPence: Schema.Int,
  ticketUtn: Schema.String,
  allowedOriginCrs: Schema.String,
  allowedDestinationCrs: Schema.String,
});

const VerifiedTicketMandate = HeraSchema.closedStruct({
  mandateId: Schema.String,
  maxPence: Schema.Int,
  ticketUtn: Schema.String,
});

export const ChangeTicket = HeraSchema.closedStruct({
  utn: Schema.String,
  circumstance: Schema.Literals(AFTERCARE_CIRCUMSTANCES),
  departed: Schema.Boolean,
  quote: QuotedTicket,
  mandate: VerifiedChangeMandate,
  attestation: Schema.String,
});

export const RefundTicket = HeraSchema.closedStruct({
  utn: Schema.String,
  circumstance: Schema.Literals(AFTERCARE_CIRCUMSTANCES),
  usedOutwardFarePence: Schema.optionalKey(Schema.Int),
  refundReconcileKey: Schema.String,
  mandate: VerifiedTicketMandate,
  attestation: Schema.String,
});

/** An operator's decision. `agreed_refund` moves money. */
export const ResolveOrder = HeraSchema.closedStruct({
  reconcileKey: Schema.String,
  action: Schema.Literals(RECOVERY_ACTIONS),
  note: Schema.String,
  attestation: Schema.String,
});

/** Every key that only one of the two types has, however deeply it is nested. `never` when they agree. */
type KeyDrift<A, B> = A extends string | number | boolean | null | undefined
  ? never
  : A extends ReadonlyArray<infer Item>
    ? B extends ReadonlyArray<infer Other>
      ? KeyDrift<Item, Other>
      : never
    :
        | Exclude<keyof A, keyof B>
        | Exclude<keyof B, keyof A>
        | { [K in keyof A & keyof B]-?: KeyDrift<NonNullable<A[K]>, NonNullable<B[K]>> }[keyof A & keyof B];

/** Compiles only for `never`; otherwise the error names the keys that drifted. */
type NoDrift<Keys extends never> = Keys;

export type SchemasMatchContract = [
  NoDrift<KeyDrift<typeof IssueTicket.Type, Attested<IssueTicketRequest>>>,
  NoDrift<KeyDrift<typeof PassengerClaim.Type, Attested<DelayRepayClaimRequest>>>,
  NoDrift<KeyDrift<typeof DarwinClaim.Type, Attested<DarwinDelayEventClaimRequest>>>,
  NoDrift<KeyDrift<typeof ExportNightlyLennon.Type, Attested<ExportNightlyLennonRequest>>>,
  NoDrift<KeyDrift<typeof ChangeTicket.Type, Attested<ChangeTicketRequest>>>,
  NoDrift<KeyDrift<typeof RefundTicket.Type, Attested<RefundTicketRequest>>>,
  NoDrift<KeyDrift<typeof ResolveOrder.Type, Attested<ResolveOrderRequest>>>,
];
