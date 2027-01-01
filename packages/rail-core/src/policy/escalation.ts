/**
 * The hand-off to a human. Every field is declared here and bounded; there is no name, email,
 * phone or payment field, and contact-like text in the free-text summary is redacted.
 */
import * as Schema from "effect/Schema";
import type { Citation } from "./nrcot.ts";

export const ABSTENTION_REASONS = [
  "out_of_corpus",
  "unknown_restriction_code",
  "unverified_restriction",
  "ambiguous_toc_easement",
  "indeterminate_order",
  "delay_unmeasured",
  "unknown_operator_scheme",
  "unknown_calling_point",
  "unknown_railcard",
  "ticket_terms",
] as const;
export type AbstentionReason = (typeof ABSTENTION_REASONS)[number];

export const ASSIST_FLAGS = ["wheelchair", "ramp", "visual_aid", "hearing_aid"] as const;

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Utn = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{11}$/));
const Reference = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9:_-]{1,80}$/));
const Instant = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/));

const DarwinSnapshot = Schema.Struct({
  source: Reference,
  observedAt: Instant,
  serviceId: Schema.optionalKey(Reference),
});

export const HumanEscalationPacketSchema = Schema.Struct({
  conversationSummary: Text(1000),
  abstentionReason: Schema.optionalKey(Schema.Literals(ABSTENTION_REASONS)),
  citations: Schema.Array(
    Schema.Struct({
      source: Schema.Literals(["NRCoT", "RSPS5045", "operator-delay-repay-scheme", "railcard-terms"]),
      clause: Text(60),
      summary: Text(400),
    }),
  ),
  warnings: Schema.Array(Text(300)),
  darwin: Schema.optionalKey(DarwinSnapshot),
  utn: Schema.optionalKey(Utn),
  reconcileKey: Schema.optionalKey(Reference),
  assistFlags: Schema.optionalKey(Schema.Array(Schema.Literals(ASSIST_FLAGS))),
});
export type HumanEscalationPacket = typeof HumanEscalationPacketSchema.Type;

export interface EscalationContext {
  readonly conversationSummary?: string;
  readonly darwin?: { readonly source: string; readonly observedAt: string; readonly serviceId?: string };
  readonly utn?: string;
  readonly reconcileKey?: string;
  /** Flags travel only when `consented` is true. */
  readonly assist?: { readonly consented: boolean; readonly flags: readonly (typeof ASSIST_FLAGS)[number][] };
}

const EMAIL_RE = /[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}/g;
/** Phone and card numbers: nine or more digits, optionally grouped. */
const LONG_NUMBER_RE = /\+?\d(?:[\s().-]{0,2}\d){8,}/g;
const POSTCODE_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;

/** Redacts emails, long numbers and postcodes. Names cannot be detected: do not pass them in. */
export function redactSummary(text: string): string {
  return text
    .replace(EMAIL_RE, "[email]")
    .replace(LONG_NUMBER_RE, "[number]")
    .replace(POSTCODE_RE, "[postcode]")
    .slice(0, 1000);
}

/** Never fails: a malformed optional value is left out so the hand-off still happens. */
export function buildEscalationPacket(
  input: EscalationContext & {
    readonly abstentionReason?: AbstentionReason;
    readonly citations: readonly Citation[];
    readonly warnings: readonly string[];
  },
): HumanEscalationPacket {
  const { darwin, utn, reconcileKey, assist, abstentionReason } = input;
  return Schema.decodeUnknownSync(HumanEscalationPacketSchema)({
    conversationSummary: redactSummary(input.conversationSummary ?? ""),
    citations: input.citations,
    warnings: input.warnings,
    ...(abstentionReason ? { abstentionReason } : {}),
    ...(darwin && Schema.is(DarwinSnapshot)(darwin) ? { darwin } : {}),
    ...(utn && Schema.is(Utn)(utn) ? { utn } : {}),
    ...(reconcileKey && Schema.is(Reference)(reconcileKey) ? { reconcileKey } : {}),
    ...(assist?.consented ? { assistFlags: assist.flags } : {}),
  });
}
