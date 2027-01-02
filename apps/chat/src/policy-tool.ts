/**
 * `rail_lookup_policy`: what the conditions of travel say, with the clause, or a hand-off to a person.
 *
 * Invariants:
 *  - A model or a typed question chooses among closed words only (plus a strict 24-hour `HH:MM` clock
 *    time for the staff hand-off summary). A restriction code, calling times, a delay, money, where a
 *    figure came from and whether an order is confirmed are facts: they are read from a feed or a
 *    ledger, or left unknown. `departs` is never fed into restriction or calling-point evaluation.
 *  - The hand-off's summary is built strictly from closed phrase tables, strict `HH:MM`, and verified
 *    `RouteContext` CRS codes. Nothing free-form that a passenger or a model wrote ever goes in it.
 */
import {
  evaluatePolicy,
  stationDisplayName,
  type PolicyContext,
  type PolicyLocale,
  type PolicyQuery,
  type PolicyResult,
} from "@open-gbr/rail-core";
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
type Topic = (typeof TOPICS)[number];
const DISRUPTIONS = ["cancelled", "delayed", "missed_connection", "stranded", "expired_by_delay"] as const;
type Disruption = (typeof DISRUPTIONS)[number];
const REASONS = ["disrupted", "abandoned", "voluntary"] as const;
type RefundReason = (typeof REASONS)[number];
const TICKET_TYPES = ["advance", "off_peak", "anytime", "season"] as const;
type TicketType = (typeof TICKET_TYPES)[number];

const CLOCK_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ClockTime = Schema.String.check(Schema.isPattern(CLOCK_TIME_RE));

export const POLICY_TOOL: ToolDefinition<typeof POLICY_TOOL_NAME> = {
  name: POLICY_TOOL_NAME,
  description:
    "What the National Rail Conditions of Travel say about one topic, with the clause cited. When it cannot settle the question it says so and gives a summary for station staff. It takes no restriction codes, fares or calling points; optional departs HH:MM is used only in the closed staff summary.",
  inputSchema: {
    type: "object",
    properties: {
      topic: { type: "string", enum: TOPICS },
      disruption: { type: "string", enum: DISRUPTIONS, description: "For topic disruption" },
      reason: { type: "string", enum: REASONS, description: "For topic refund" },
      ticketType: { type: "string", enum: TICKET_TYPES, description: "For restriction, disruption, refund and wrong_time, when the passenger said" },
      departs: {
        type: "string",
        pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$",
        description: "Optional 24-hour HH:MM train departure time mentioned by the passenger; included only in the closed staff summary",
      },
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
  readonly locale?: PolicyLocale;
}

const Asked = Schema.Struct({
  topic: Schema.Literals(TOPICS),
  disruption: Schema.optionalKey(Schema.Literals(DISRUPTIONS)),
  reason: Schema.optionalKey(Schema.Literals(REASONS)),
  ticketType: Schema.optionalKey(Schema.Literals(TICKET_TYPES)),
  departs: Schema.optionalKey(ClockTime),
});
type AskedPolicy = typeof Asked.Type;

interface SummaryLabels {
  readonly fallback: string;
  readonly topics: Readonly<Record<Topic, string>>;
  readonly tickets: Readonly<Record<TicketType, string>>;
  readonly disruptions: Readonly<Record<Disruption, string>>;
  readonly reasons: Readonly<Record<RefundReason, string>>;
  readonly train: (time: string) => string;
  readonly route: (from: string, to: string) => string;
}

const SUMMARY_LABELS: Readonly<Record<PolicyLocale, SummaryLabels>> = {
  "en-GB": {
    fallback: "Travel conditions question",
    topics: {
      restriction: "Time restriction check",
      split_ticket: "Split-ticket validity check",
      delay_compensation: "Delay compensation check",
      disruption: "Disruption rights",
      refund: "Refund eligibility",
      wrong_time: "Travelling on another train",
      railcard_not_carried: "Railcard not carried",
      no_ticket: "Boarding without a ticket",
      passenger_assist: "Passenger Assist",
      operator_easement: "Operator route easement",
    },
    tickets: {
      advance: "Advance ticket",
      off_peak: "Off-Peak ticket",
      anytime: "Anytime ticket",
      season: "Season ticket",
    },
    disruptions: {
      cancelled: "cancelled train",
      delayed: "delayed train",
      missed_connection: "missed connection",
      stranded: "stranded passenger",
      expired_by_delay: "ticket expired during delay",
    },
    reasons: {
      disrupted: "disrupted journey",
      abandoned: "abandoned journey",
      voluntary: "change of plans",
    },
    train: (time) => `${time} train`,
    route: (from, to) => `${from} to ${to}`,
  },
  "cy-GB": {
    fallback: "Cwestiwn am amodau teithio",
    topics: {
      restriction: "Gwirio cyfyngiad amser",
      split_ticket: "Gwirio dilysrwydd tocyn hollt",
      delay_compensation: "Gwirio iawndal am oedi",
      disruption: "Hawliau pan fo tarfu",
      refund: "Cymhwysedd am ad-daliad",
      wrong_time: "Teithio ar dr\u00ean arall",
      railcard_not_carried: "Cerdyn Rheilffordd heb ei gario",
      no_ticket: "Mynd ar y tr\u00ean heb docyn",
      passenger_assist: "Cymorth i Deithwyr",
      operator_easement: "Lliniariad llwybr gweithredwr",
    },
    tickets: {
      advance: "tocyn Ymlaen Llaw",
      off_peak: "tocyn Allfrig",
      anytime: "tocyn Unrhyw Amser",
      season: "tocyn Tymor",
    },
    disruptions: {
      cancelled: "tr\u00ean wedi\u2019i ganslo",
      delayed: "tr\u00ean yn hwyr",
      missed_connection: "cysylltiad a gollwyd",
      stranded: "teithiwr yn sownd",
      expired_by_delay: "tocyn wedi dod i ben oherwydd oedi",
    },
    reasons: {
      disrupted: "taith y tarfwyd arni",
      abandoned: "taith a adawyd",
      voluntary: "newid cynlluniau",
    },
    train: (time) => `tr\u00ean ${time}`,
    route: (from, to) => `${from} i ${to}`,
  },
};

/** Builds the closed-vocabulary hand-off sentence for station staff (zero free text). */
function summaryFor(asked: AskedPolicy | null, route: RouteContext | undefined, locale: PolicyLocale): string {
  const labels = SUMMARY_LABELS[locale];
  const heading = asked === null ? labels.fallback : labels.topics[asked.topic];
  const details: string[] = [];
  if (asked?.ticketType !== undefined) details.push(labels.tickets[asked.ticketType]);
  if (asked?.departs !== undefined) details.push(labels.train(asked.departs));
  if (asked?.disruption !== undefined) details.push(labels.disruptions[asked.disruption]);
  if (asked?.reason !== undefined) details.push(labels.reasons[asked.reason]);
  if (route?.from !== undefined && route.to !== undefined) {
    details.push(labels.route(stationDisplayName(route.from, locale), stationDisplayName(route.to, locale)));
  }
  return details.length === 0 ? `${heading}.` : `${heading} \u2014 ${details.join(", ")}.`;
}

/** The evaluator's query, or null when a word it needs was not said. A fact with no feed here is left out, so it abstains. */
function queryFor({ topic, disruption, reason, ticketType }: AskedPolicy, { route, today }: PolicyFacts): PolicyQuery | null {
  const station = route?.from ?? "ZZZ";
  switch (topic) {
    case "restriction":
      // No restriction code and no untrusted calling times: always abstains fail-closed here.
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

function contextFor(asked: AskedPolicy | null, { passenger, route, feedSources, board, locale }: PolicyFacts): PolicyContext {
  const lang: PolicyLocale = locale ?? "en-GB";
  const held = passenger?.tickets.find(({ utn }) => utn === route?.utn);
  // The vault holds access needs only while the passenger agrees to it.
  const assist = passenger?.assist;
  return {
    feedSources,
    locale: lang,
    conversationSummary: summaryFor(asked, route, lang),
    ...(held === undefined ? {} : { utn: held.utn }),
    ...(board === undefined ? {} : { darwin: board }),
    ...(assist == null ? {} : { assist: { consented: true, flags: assistFlags(assist) } }),
  };
}

/** `args` are untrusted. Anything but the closed words abstains. */
export const lookUpPolicy = (args: unknown, facts: PolicyFacts): Effect.Effect<PolicyResult> => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Asked)(args));
  return evaluatePolicy(asked === null ? null : queryFor(asked, facts), contextFor(asked, facts));
};
