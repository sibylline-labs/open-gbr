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
import type { Pence } from "@open-gbr/rail-core";
import type { ReadOnlyToolName } from "@open-gbr/rail-tools";
import { Schema } from "effect";

/** The most messages a request carries, both sides counted, and the longest one. */
export const MAX_MESSAGES = 20;
export const MAX_MESSAGE_CHARS = 2_000;
/** Where a passenger who wants no limit of ours can go. */
export const SELF_HOST_URL = "https://github.com/sibylline-labs/open-gbr";

const text = (pattern: RegExp, max: number) =>
  Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max));
const Crs = text(/^[A-Z]{3}$/, 3);
const IsoDate = text(/^\d{4}-\d{2}-\d{2}$/, 10);
const Utn = text(/^[A-Z0-9]{11}$/, 11);
const KeyHash = text(/^[0-9a-f]{64}$/, 64);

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

/** What the gateway read from the passenger's own vault for this one request. */
const PassengerContext = HeraSchema.closedStruct({
  railcards: Schema.Array(text(/^[0-9A-Z]{3}$/, 3)).check(Schema.isMaxLength(20)),
  tickets: Schema.Array(
    HeraSchema.closedStruct({
      utn: Utn,
      from: Crs,
      to: Crs,
      travelDate: IsoDate,
      farePence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
      isReturn: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(20)),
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

export const ChatTurnInput = HeraSchema.closedStruct({
  /** Hashes, so the budget ledger holds no account number and no conversation id. */
  sessionKey: KeyHash,
  accountKey: Schema.NullOr(KeyHash),
  passenger: Schema.NullOr(PassengerContext),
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
      readonly ticketUtn: string;
      readonly leg: "outward";
      readonly serviceId: string;
      readonly scheduledDeparture: string;
      readonly delayMinutes: number;
      readonly estimatedRefundPence: Pence;
      readonly estimatedRefundDisplay: string;
    });

/** One `data:` line of the stream. The last is `[DONE]`, or `{"error":{"code","message"}}` when the stream fails. */
export type ChatEvent =
  | { readonly type: "open"; readonly mode: "deterministic" | "model"; readonly signedIn: boolean }
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "tool_call"; readonly id: string; readonly tool: ReadOnlyToolName }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly tool: ReadOnlyToolName;
      readonly ok: true;
      readonly provenance: Provenance;
      /** Null when the answer was too large to send. */
      readonly data: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly tool: ReadOnlyToolName;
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
