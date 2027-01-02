/**
 * `rail_lookup_policy`: what the conditions of travel say, with the clause, or a hand-off to a person.
 *
 * Invariants:
 *  - A model or a typed question chooses among closed words only. A restriction code, calling times, a delay, money, where a
 *    figure came from and whether an order is confirmed are facts: they are read from a feed or a ledger, or left unknown.
 *  - The hand-off's summary is a fixed sentence. Nothing a passenger or a model wrote goes in it.
 */
import { evaluatePolicy, type PolicyContext, type PolicyQuery, type PolicyResult } from "@open-gbr/rail-core";
import type { ToolDefinition } from "@open-gbr/rail-tools";
import { Effect, Option, Schema } from "effect";
import type { PassengerContext, RouteContext } from "./contract.ts";

export const POLICY_TOOL_NAME = "rail_lookup_policy";

const TOPICS = [
  "restriction",
  "split_ticket",
  "delay_compensation",
  "disruption",
  "refund",
  "wrong_time",
  "railcard_not_carried",
  "no_ticket",
  "passenger_assist",
  "operator_easement",
] as const;
const DISRUPTIONS = ["cancelled", "delayed", "missed_connection", "stranded", "expired_by_delay"] as const;
const REASONS = ["disrupted", "abandoned", "voluntary"] as const;
const TICKET_TYPES = ["advance", "off_peak", "anytime", "season"] as const;

export const POLICY_TOOL: ToolDefinition<typeof POLICY_TOOL_NAME> = {
  name: POLICY_TOOL_NAME,
  description:
    "What the National Rail Conditions of Travel say about one topic, with the clause cited. When it cannot settle the question it says so and gives a summary for station staff. It takes no times, fares or restriction codes.",
  inputSchema: {
    type: "object",
    properties: {
      topic: { type: "string", enum: TOPICS },
      disruption: { type: "string", enum: DISRUPTIONS, description: "For topic disruption" },
      reason: { type: "string", enum: REASONS, description: "For topic refund" },
      ticketType: { type: "string", enum: TICKET_TYPES, description: "For disruption, refund and wrong_time, when the passenger said" },
    },
    required: ["topic"],
    additionalProperties: false,
  },
};

/** What is known of this turn from somewhere other than the words in it. */
export interface PolicyFacts {
  readonly passenger: PassengerContext | null;
  readonly route: RouteContext | undefined;
  readonly today: string;
  /** Where each answer already looked up in this turn came from. */
  readonly feedSources: readonly string[];
  readonly board?: { readonly source: string; readonly observedAt: string };
}

const Asked = Schema.Struct({
  topic: Schema.Literals(TOPICS),
  disruption: Schema.optionalKey(Schema.Literals(DISRUPTIONS)),
  reason: Schema.optionalKey(Schema.Literals(REASONS)),
  ticketType: Schema.optionalKey(Schema.Literals(TICKET_TYPES)),
});

/** The evaluator's query, or null when a word it needs was not said. A fact with no feed here is left out, so it abstains. */
function queryFor({ topic, disruption, reason, ticketType }: typeof Asked.Type, { route, today }: PolicyFacts): PolicyQuery | null {
  const station = route?.from ?? "ZZZ";
  switch (topic) {
    case "restriction":
      // No restriction code: to send `null` would say the fare has none.
      return { topic, date: today, calls: [{ crs: station, arrival: null, departure: null }] };
    case "split_ticket":
      return { topic, splitStations: [station], callingPoints: [] };
    case "delay_compensation":
      return { topic, delayMinutes: null, singleLegPence: 0, isReturnTicket: false };
    case "disruption":
      if (disruption === undefined) return null;
      if (disruption !== "cancelled" && disruption !== "delayed") return { topic, disruption, ...(ticketType === undefined ? {} : { ticketType }) };
      return ticketType === undefined ? null : { topic, disruption, ticketType };
    case "refund":
      return reason === undefined || ticketType === undefined ? null : { topic, reason, ticketType };
    case "wrong_time":
      return ticketType === "advance" || ticketType === "off_peak" ? { topic, ticketType } : null;
    case "railcard_not_carried":
    case "no_ticket":
    case "passenger_assist":
    case "operator_easement":
      return { topic };
  }
}

const assistFlags = (assist: NonNullable<PassengerContext["assist"]>) =>
  (
    [
      ["wheelchair", assist.wheelchair],
      ["ramp", assist.rampNeeded],
      ["visual_aid", assist.visualAid],
      ["hearing_aid", assist.hearingAid],
    ] as const
  ).flatMap(([flag, needed]) => (needed ? [flag] : []));

function contextFor(topic: string | null, { passenger, route, feedSources, board }: PolicyFacts): PolicyContext {
  const held = passenger?.tickets.find(({ utn }) => utn === route?.utn);
  // The vault holds access needs only while the passenger agrees to it.
  const assist = passenger?.assist;
  return {
    feedSources,
    conversationSummary: `Policy question: ${topic?.replaceAll("_", " ") ?? "not one the concierge knows"}.`,
    ...(held === undefined ? {} : { utn: held.utn }),
    ...(board === undefined ? {} : { darwin: board }),
    ...(assist == null ? {} : { assist: { consented: true, flags: assistFlags(assist) } }),
  };
}

/** `args` are untrusted. Anything but the closed words abstains. */
export const lookUpPolicy = (args: unknown, facts: PolicyFacts): Effect.Effect<PolicyResult> => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Asked)(args));
  return evaluatePolicy(asked === null ? null : queryFor(asked, facts), contextFor(asked?.topic ?? null, facts));
};
