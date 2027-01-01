/**
 * What the money methods of `open-gbr-tis` decode. Closed at each level, so a key nobody declared is
 * refused and never dropped. The ledger keeps its own rules; these only fix the shape.
 */
import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type {
  DarwinDelayEventClaimRequest,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssueTicketRequest,
} from "./contract.ts";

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
  legs: Schema.Array(SplitTicketLeg),
  seatReservation: Schema.optionalKey(
    HeraSchema.closedStruct({ holdId: Schema.String, trainKey: Schema.String, seats: Schema.Int }),
  ),
});

export const IssueTicket = HeraSchema.closedStruct({ quote: QuotedTicket, mandate: VerifiedSpendMandate });

const PassengerClaim = HeraSchema.closedStruct({
  claimReconcileKey: Schema.String,
  utn: Schema.String,
  legIndex: Schema.Literals([0, 1]),
  delayMinutes: Schema.Int,
  delayedToc: Schema.String,
  mandate: VerifiedSpendMandate,
});

const DarwinClaim = HeraSchema.closedStruct({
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
});

export const DelayRepayClaim = Schema.Union([PassengerClaim, DarwinClaim]);

export const ExportNightlyLennon = HeraSchema.closedStruct({
  batchId: Schema.String,
  reconcileKey: Schema.String,
  businessDate: Schema.String,
  mandate: VerifiedSpendMandate,
});

/** Fails to compile when a schema and its contract type stop naming the same keys. */
type SameKeys<A, B> = [keyof A, keyof B] extends [keyof B, keyof A] ? A : never;
const matchesContract: [
  SameKeys<typeof IssueTicket.Type, IssueTicketRequest>,
  SameKeys<typeof IssueTicket.Type.quote, IssueTicketRequest["quote"]>,
  SameKeys<typeof PassengerClaim.Type, DelayRepayClaimRequest>,
  SameKeys<typeof DarwinClaim.Type, DarwinDelayEventClaimRequest>,
  SameKeys<typeof ExportNightlyLennon.Type, ExportNightlyLennonRequest>,
] | null = null;
void matchesContract;
