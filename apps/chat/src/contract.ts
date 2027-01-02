/**
 * What the page sends, what `open-gbr-gateway` makes of it for `open-gbr-chat`, and the events that come back.
 *
 * Invariants:
 *  - `ChatRequest` has no field for who the passenger is. One that is sent is dropped, and the gateway fills `ChatTurn`
 *    from the session it checked.
 *  - A proposal is an offer to sign. The page signs it and sends it to `submitTo` itself, and nothing signed comes here.
 *  - Every refusal text is fixed, and repeats nothing a passenger wrote.
 */
import { HeraError } from "@sibylline-labs/hera/errors";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { areLinkedTerminals, type Pence } from "@open-gbr/rail-core";
import { Schema } from "effect";
import type { ChatToolName } from "./tool-names.ts";

/** The most messages a request carries, both sides counted, and the longest one. */
export const MAX_MESSAGES = 20;
export const MAX_MESSAGE_CHARS = 2_000;
/** Where a passenger who wants no limit of ours can go. */
export const SELF_HOST_URL = "https://github.com/sibylline-labs/open-gbr";

const text = (pattern: RegExp, max: number) =>
  Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max));
const Crs = text(/^[A-Z]{3}$/, 3);
const IsoDate = text(/^\d{4}-\d{2}-\d{2}$/, 10);
const ClockTime = text(/^([01]\d|2[0-3]):[0-5]\d$/, 5);
const Utn = text(/^[A-Z0-9]{11}$/, 11);
export const OrderKey = text(/^[A-Za-z0-9:_-]{16,256}$/, 256);
const KeyHash = text(/^[0-9a-f]{64}$/, 64);
const PenceInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }));
const ErrorCode = text(/^[a-z0-9_]{1,64}$/, 64);
const ServiceId = text(/^[A-Za-z0-9_+/=-]{1,64}$/, 64);
const Circumstance = Schema.Literals(["passenger_choice", "disruption", "abandoned_journey"]);

const ChatMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: text(/\S/, MAX_MESSAGE_CHARS),
});
export type ChatMessage = typeof ChatMessage.Type;

/** What the passenger is looking at. It saves them typing, and proves nothing. */
const RouteContext = Schema.Struct({
  page: Schema.Literals(["home", "results", "checkout", "tickets", "live", "support", "other"]),
  from: Schema.optionalKey(Crs),
  to: Schema.optionalKey(Crs),
  date: Schema.optionalKey(IsoDate),
  utn: Schema.optionalKey(Utn),
  /** An open order's reconcileKey on this device. Opens its status alone, never its ticket or pickup secret. */
  orderKey: Schema.optionalKey(OrderKey),
});
export type RouteContext = typeof RouteContext.Type;

const conversation = {
  messages: Schema.Array(ChatMessage).check(
    Schema.isBetweenLength(1, MAX_MESSAGES),
    Schema.makeFilter((messages: readonly ChatMessage[]) => messages.at(-1)?.role === "user"),
  ),
  locale: Schema.optionalKey(Schema.Literals(["en-GB", "cy-GB"])),
  route: Schema.optionalKey(RouteContext),
};

/** The body of `POST /api/chat/stream`. Anything else in it is dropped. */
export const ChatRequest = Schema.Struct({
  /** Made by the page for one conversation, and kept until the passenger starts another. */
  sessionId: text(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 36),
  ...conversation,
});
export type ChatRequest = typeof ChatRequest.Type;

/** True when optional diverted boarding/alighting stations are each distinct from and linked to the sold route. */
export function isValidDivertedRoute({
  from,
  to,
  boardAt,
  alightAt,
}: {
  readonly from: string;
  readonly to: string;
  readonly boardAt?: string;
  readonly alightAt?: string;
}): boolean {
  if (boardAt === undefined && alightAt === undefined) return true;
  const board = boardAt ?? from;
  const alight = alightAt ?? to;
  return (
    board !== alight &&
    (boardAt === undefined || (boardAt !== from && areLinkedTerminals(from, boardAt))) &&
    (alightAt === undefined || (alightAt !== to && areLinkedTerminals(to, alightAt)))
  );
}

const PassengerTicket = HeraSchema.closedStruct({
  utn: Utn,
  from: Crs,
  to: Crs,
  /** Where the outward train actually departed, when diverted to a terminal linked to `from`. */
  boardAt: Schema.optionalKey(Crs),
  /** Where the outward train actually arrived, when diverted to a terminal linked to `to`. */
  alightAt: Schema.optionalKey(Crs),
  travelDate: IsoDate,
  farePence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
  isReturn: Schema.Boolean,
}).check(Schema.makeFilter(isValidDivertedRoute));

/** What the gateway read from the passenger's own vault for this one request. */
const PassengerContext = HeraSchema.closedStruct({
  railcards: Schema.Array(text(/^[0-9A-Z]{3}$/, 3)).check(Schema.isMaxLength(20)),
  tickets: Schema.Array(PassengerTicket).check(Schema.isMaxLength(20)),
  /** The Delay Repay threshold this passenger chose. */
  delayRepayScheme: Schema.Literals(["dr15", "dr30"]),
  /** Null unless the passenger has agreed to us keeping it. Health data: it is never sent to a model. */
  assist: Schema.NullOr(
    HeraSchema.closedStruct({
      wheelchair: Schema.Boolean,
      rampNeeded: Schema.Boolean,
      visualAid: Schema.Boolean,
      hearingAid: Schema.Boolean,
    }),
  ),
});
export type PassengerContext = typeof PassengerContext.Type;

const ChatAssistTrain = HeraSchema.closedStruct({
  from: Crs,
  to: Crs,
  operator: text(/^[A-Z0-9]{2}$/, 2),
  departs: ClockTime,
  acknowledged: Schema.Boolean,
});

/** One Passenger Assist request, stripped of health needs and free-text notes before leaving the gateway. */
export const ChatAssistItem = HeraSchema.closedStruct({
  requestId: text(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 36),
  utn: Utn,
  leg: Schema.Literals(["outward", "return"]),
  date: IsoDate,
  status: Schema.Literals(["submitted", "confirmed", "amended", "pending_timeout", "cancelled"]),
  trains: Schema.Array(ChatAssistTrain).check(Schema.isMaxLength(8)),
  answerBy: text(/^\S+$/, 40),
  turnUpAndGo: Schema.optionalKey(text(/\S/, 600)),
});
export type ChatAssistItem = typeof ChatAssistItem.Type;

export const ChatAssistLookup = Schema.Union([
  HeraSchema.closedStruct({
    ok: Schema.Literal(true),
    utn: Utn,
    requests: Schema.Array(ChatAssistItem).check(Schema.isMaxLength(20)),
  }),
  HeraSchema.closedStruct({
    ok: Schema.Literal(false),
    utn: Schema.optionalKey(Utn),
    code: ErrorCode,
    message: text(/\S/, 240),
  }),
]);
export type ChatAssistLookup = typeof ChatAssistLookup.Type;

/** Slide 11 order reconciliation status. Never carries a ticket, barcode, UTN or pickup secret. */
export const ChatOrderLookup = Schema.Union([
  HeraSchema.closedStruct({
    ok: Schema.Literal(true),
    reconcileKey: OrderKey,
    status: Schema.Literals([
      "pending",
      "reconciling",
      "issued",
      "needs_review",
      "resolved_retry",
      "resolved_refund",
      "refused",
      "unknown",
    ]),
    updatedAt: Schema.optionalKey(text(/^\S+$/, 40)),
  }),
  HeraSchema.closedStruct({
    ok: Schema.Literal(false),
    reconcileKey: OrderKey,
    code: ErrorCode,
    message: text(/\S/, 240),
  }),
]);
export type ChatOrderLookup = typeof ChatOrderLookup.Type;

export const ChatRefundQuoteLookup = Schema.Union([
  HeraSchema.closedStruct({
    ok: Schema.Literal(true),
    utn: Utn,
    from: Crs,
    to: Crs,
    /** Where the train actually departed, when diverted to a terminal linked to `from` (or `to` when `outwardUsed`). */
    boardAt: Schema.optionalKey(Crs),
    /** Where the train actually arrived, when diverted to a terminal linked to `to` (or `from` when `outwardUsed`). */
    alightAt: Schema.optionalKey(Crs),
    circumstance: Circumstance,
    outwardUsed: Schema.Boolean,
    serviceId: Schema.NullOr(ServiceId),
    farePence: PenceInt,
    alreadyPaidPence: PenceInt,
    usedOutwardPence: PenceInt,
    grossPence: PenceInt,
    adminFeePence: PenceInt,
    netPence: PenceInt,
    maxPence: PenceInt,
  }).check(
    Schema.makeFilter(({ from, to, outwardUsed, boardAt, alightAt }) =>
      isValidDivertedRoute({
        from: outwardUsed ? to : from,
        to: outwardUsed ? from : to,
        ...(boardAt === undefined ? {} : { boardAt }),
        ...(alightAt === undefined ? {} : { alightAt }),
      }),
    ),
  ),
  HeraSchema.closedStruct({
    ok: Schema.Literal(false),
    utn: Utn,
    code: ErrorCode,
    message: text(/\S/, 240),
  }),
]);
export type ChatRefundQuoteLookup = typeof ChatRefundQuoteLookup.Type;

export const ChatChangeLeg = HeraSchema.closedStruct({
  from: Crs,
  to: Crs,
  operator: text(/^[A-Z0-9]{2}$/, 2),
  departs: ClockTime,
  arrives: ClockTime,
  replacementBus: Schema.optionalKey(Schema.Boolean),
});
export type ChatChangeLeg = typeof ChatChangeLeg.Type;

export const ChatChangeQuoteLookup = Schema.Union([
  HeraSchema.closedStruct({
    ok: Schema.Literal(true),
    utn: Utn,
    from: Crs,
    to: Crs,
    /** Where the original outward train actually departed, when diverted to a terminal linked to `from`. */
    boardAt: Schema.optionalKey(Crs),
    /** Where the original outward train actually arrived, when diverted to a terminal linked to `to`. */
    alightAt: Schema.optionalKey(Crs),
    crsRoute: text(/^[A-Z]{3}-[A-Z]{3}$/, 7),
    date: IsoDate,
    departs: ClockTime,
    arrives: ClockTime,
    ticketCode: text(/^[A-Z0-9]{3}$/, 3),
    ticketName: text(/\S/, 120),
    travelClass: Schema.Literals(["standard", "first"]),
    restrictionCode: Schema.optionalKey(text(/^[A-Z0-9]{2}$/, 2)),
    legs: Schema.optionalKey(Schema.Array(ChatChangeLeg).check(Schema.isMaxLength(8))),
    circumstance: Circumstance,
    serviceId: Schema.NullOr(ServiceId),
    oldFarePence: PenceInt,
    newFarePence: PenceInt,
    fareDifferencePence: PenceInt,
    adminFeePence: PenceInt,
    totalDuePence: PenceInt,
    maxPence: PenceInt,
  }).check(Schema.makeFilter(isValidDivertedRoute)),
  HeraSchema.closedStruct({
    ok: Schema.Literal(false),
    utn: Utn,
    code: ErrorCode,
    message: text(/\S/, 240),
  }),
]);
export type ChatChangeQuoteLookup = typeof ChatChangeQuoteLookup.Type;

/** Read-only Aftercare facts resolved by `open-gbr-gateway` from `open-gbr-tis`, so `open-gbr-chat` holds zero `TIS` bindings. */
export const AftercareSnapshot = HeraSchema.closedStruct({
  assist: Schema.optionalKey(Schema.Array(ChatAssistLookup).check(Schema.isMaxLength(5))),
  orders: Schema.optionalKey(Schema.Array(ChatOrderLookup).check(Schema.isMaxLength(5))),
  refundQuotes: Schema.optionalKey(Schema.Array(ChatRefundQuoteLookup).check(Schema.isMaxLength(5))),
  changeQuotes: Schema.optionalKey(Schema.Array(ChatChangeQuoteLookup).check(Schema.isMaxLength(5))),
});
export type AftercareSnapshot = typeof AftercareSnapshot.Type;

export const ChatTurnInput = HeraSchema.closedStruct({
  /** Hashes, so the budget ledger holds no account number and no conversation id. */
  sessionKey: KeyHash,
  accountKey: Schema.NullOr(KeyHash),
  passenger: Schema.NullOr(PassengerContext),
  aftercare: Schema.optionalKey(AftercareSnapshot),
  ...conversation,
});
/** @pragma:obj srn:obj:chat/turn#raw (entry) */
export type ChatTurnInput = typeof ChatTurnInput.Type;

export const CHAT_PATH = "/v1/chat/stream";

/** How far a figure can be trusted. `unstated` is a tool that does not say. */
export type Provenance = "live" | "timetable" | "estimate" | "sample" | "unstated";

interface Offer {
  /** The most the signature allows, in whole pence. */
  readonly maxPence: Pence;
  readonly maxDisplay: string;
  /** The Mandate scope to sign, exactly as the gateway will read it. */
  readonly scope: string;
  readonly from: string;
  readonly to: string;
}
/**
 * The browser signs a Mandate from this, which the gateway checks on its own. No Worker takes the proposal itself.
 *
 * @pragma:obj srn:obj:chat/action-proposal#proposed (minted: open-gbr-chat, terminal)
 */
export type MandateActionProposal =
  | (Offer & {
      readonly kind: "rail:ticket_issue";
      readonly submitTo: "/api/tickets/issue";
      readonly crsRoute: string;
      readonly date: string;
      readonly departAfter: string | null;
      readonly railcard: string | null;
    })
  | (Offer & {
      readonly kind: "rail:delay_repay";
      readonly submitTo: "/api/tickets/delay-repay";
      readonly boardAt?: string;
      readonly alightAt?: string;
      readonly ticketUtn: string;
      readonly leg: "outward";
      readonly serviceId: string;
      readonly scheduledDeparture: string;
      readonly delayMinutes: number;
      readonly estimatedRefundPence: Pence;
      readonly estimatedRefundDisplay: string;
    })
  | (Offer & {
      readonly kind: "rail:ticket_refund";
      readonly submitTo: "/api/tickets/refund";
      readonly boardAt?: string;
      readonly alightAt?: string;
      readonly ticketUtn: string;
      readonly circumstance: "passenger_choice" | "disruption" | "abandoned_journey";
      readonly outwardUsed: boolean;
      readonly serviceId: string | null;
      readonly farePence: Pence;
      readonly alreadyPaidPence: Pence;
      readonly usedOutwardPence: Pence;
      readonly adminFeePence: Pence;
      readonly netRefundPence: Pence;
      readonly netRefundDisplay: string;
    })
  | (Offer & {
      readonly kind: "rail:ticket_change";
      readonly submitTo: "/api/tickets/change";
      readonly boardAt?: string;
      readonly alightAt?: string;
      readonly ticketUtn: string;
      readonly crsRoute: string;
      readonly date: string;
      readonly departs: string;
      readonly arrives: string;
      readonly ticketCode: string;
      readonly ticketName: string;
      readonly travelClass: "standard" | "first";
      readonly restrictionCode?: string;
      readonly legs?: readonly ChatChangeLeg[];
      readonly circumstance: "passenger_choice" | "disruption" | "abandoned_journey";
      readonly serviceId: string | null;
      readonly oldFarePence: Pence;
      readonly newFarePence: Pence;
      readonly fareDifferencePence: Pence;
      readonly adminFeePence: Pence;
      readonly totalDuePence: Pence;
      readonly totalDueDisplay: string;
    });

/** One `data:` line of the stream. The last is `[DONE]`, or `{"error":{"code","message"}}` when the stream fails. */
export type ChatEvent =
  | { readonly type: "open"; readonly mode: "deterministic" | "model"; readonly signedIn: boolean }
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "tool_call"; readonly id: string; readonly tool: ChatToolName }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly tool: ChatToolName;
      readonly ok: true;
      readonly provenance: Provenance;
      /** Null when the answer was too large to send. */
      readonly data: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly tool: ChatToolName;
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    }
  | { readonly type: "action_proposal"; readonly proposal: MandateActionProposal }
  | { readonly type: "done"; readonly finish: "complete" | "budget" | "length"; readonly turnsLeft: number };
export const STREAM_END = "[DONE]";

export type BudgetTier = "session" | "account" | "global";

/** Hera owns the `*_unconfigured` codes. */
export const unconfigured = (): HeraError =>
  new HeraError({
    code: "chat_model_unconfigured",
    httpStatus: 503,
    publicMessage: "The concierge is not set up on this site",
  });

export const ChatCodes = HeraError.codes("open_gbr", {
  chat_budget_exhausted: {
    status: 429,
    publicMessage: "The concierge has reached its limit. Wait for Retry-After, or run your own copy",
  },
});
