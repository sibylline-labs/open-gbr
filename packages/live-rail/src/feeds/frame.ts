import * as Schema from "effect/Schema";

export const FeedName = Schema.Literals(["td", "trust", "darwin"]);
export type FeedName = typeof FeedName.Type;
/** VSTP can be quiet for hours, so it never counts towards how fresh the data is. */
export type FrameFeed = FeedName | "vstp";

/** One message as it came off a feed. `payload` is untrusted until a codec has read it. */
export interface RailFrame {
  readonly feed: FrameFeed;
  readonly receivedAt: number;
  readonly payload: unknown;
  /** Set by the replay pack. One such frame marks everything derived from it as simulated. */
  readonly simulated?: true;
}

export type RejectionReason = "not-json" | "unknown-message" | "invalid-field";

/** Says which message was refused and why. It never carries the refused value. */
export interface Rejection {
  readonly feed: FrameFeed;
  readonly message: string;
  readonly reason: RejectionReason;
}

/** Text that is itself JSON is parsed; anything else passes through. */
export function parseJson(payload: unknown): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (typeof payload !== "string") return { ok: true, value: payload };
  try {
    return { ok: true, value: JSON.parse(payload) };
  } catch {
    return { ok: false };
  }
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Epoch milliseconds, sent as digits. `NumberFromString` would read `""` as 0 and `"x"` as NaN. */
export const EpochText = Schema.Union([Schema.String.check(Schema.isPattern(/^\d{12,13}$/)), Schema.Int]);

/** An epoch field the feed leaves blank when it has nothing to say. */
export const BlankableEpoch = Schema.optional(Schema.NullOr(Schema.Union([EpochText, Schema.Literal("")])));

export function epochOrNull(value: string | number | null | undefined): number | null {
  return value === null || value === undefined || value === "" ? null : Number(value);
}

export function textOrNull(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}
