/**
 * Offers the passenger something to sign.
 *
 * Invariant: every amount, route, ticket and train in an offer comes from a tool's answer or the passenger's own vault.
 * A model's words are not an argument here. Its tool arguments are, and can only withhold an offer to buy or name a
 * Railcard. What a claim is worth is worked out again from the vault, whatever terms the tool was asked about.
 */
import { printScope } from "@sibylline-labs/mandate";
import { assessDelayRepay } from "@open-gbr/darwin-ingest/contract";
import { formatGbp, isPence } from "@open-gbr/rail-core";
import { Option, Schema } from "effect";
import type { MandateActionProposal, PassengerContext } from "./contract.ts";
import { asksToBuy, asksToClaim, legFare } from "./intent.ts";
import type { ToolAnswer } from "./tools.ts";

const MOST_CLAIMS = 3;

/** The ticket route sells one adult single at a time, so a price for anything else is not an offer. */
const OneAdultSingle = Schema.Struct({
  adults: Schema.optionalKey(Schema.Literal(1)),
  children: Schema.optionalKey(Schema.Literal(0)),
  ticketType: Schema.optionalKey(Schema.Literal("single")),
  throughOnly: Schema.optionalKey(Schema.Literal(false)),
  railcard: Schema.optionalKey(Schema.String),
  railcards: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(1))),
});

function toBuy(answer: ToolAnswer<"rail_search_split_tickets">, args: unknown): readonly MandateActionProposal[] {
  const searched = Option.getOrNull(Schema.decodeUnknownOption(OneAdultSingle)(args));
  if (!answer.ok || searched === null) return [];
  const { from, to, crsRoute, date, departureTime, totalPence, totalDisplay } = answer.data;
  return [
    {
      kind: "rail:ticket_issue",
      submitTo: "/api/tickets/issue",
      maxPence: totalPence,
      maxDisplay: totalDisplay,
      scope: printScope({
        domain: "rail",
        action: "ticket_issue",
        params: [
          ["crs_route", crsRoute],
          ["max_pence", String(totalPence)],
        ],
      }),
      from,
      to,
      crsRoute,
      date,
      departAfter: departureTime,
      railcard: searched.railcard ?? searched.railcards?.[0] ?? null,
    },
  ];
}

/** One offer for each late train the ticket could have been used on. Only the passenger knows which they took. */
function toClaim(answer: ToolAnswer<"rail_check_delay_repay">, passenger: PassengerContext): readonly MandateActionProposal[] {
  if (!answer.ok) return [];
  const { crs, source, generatedAt, services } = answer.data;
  const { tickets, delayRepayScheme: scheme } = passenger;
  const offers: MandateActionProposal[] = [];
  for (const service of services) {
    if (service.delay === null) continue;
    const ticket = tickets.find(
      ({ from, to, travelDate }) =>
        from === crs && to === service.alightingCrs && (source === "fixture" || travelDate === generatedAt.slice(0, 10)),
    );
    if (ticket === undefined || !isPence(ticket.farePence)) continue;
    const maxPence = ticket.farePence;
    const owed = assessDelayRepay(service.delay, { singleLegPence: legFare(ticket), isReturnTicket: ticket.isReturn, scheme });
    if (!owed.eligible) continue;
    // Half an odd fare is rounded up, so both halves can come to a penny more than was paid.
    const estimate = owed.refundPence > maxPence ? maxPence : owed.refundPence;
    offers.push({
      kind: "rail:delay_repay",
      submitTo: "/api/tickets/delay-repay",
      maxPence,
      maxDisplay: formatGbp(maxPence),
      scope: printScope({
        domain: "rail",
        action: "delay_repay",
        params: [
          ["max_pence", String(maxPence)],
          ["ticket_utn", ticket.utn],
        ],
      }),
      from: ticket.from,
      to: ticket.to,
      ticketUtn: ticket.utn,
      leg: "outward",
      serviceId: service.serviceId,
      scheduledDeparture: service.scheduledDeparture,
      delayMinutes: service.delay.minutes,
      estimatedRefundPence: estimate,
      estimatedRefundDisplay: formatGbp(estimate),
    });
    if (offers.length === MOST_CLAIMS) break;
  }
  return offers;
}

/** What the passenger may sign after one tool has answered. `question` is their own last message. */
export function proposalsFrom(
  question: string,
  args: unknown,
  answer: ToolAnswer,
  passenger: PassengerContext | null,
): readonly MandateActionProposal[] {
  if (answer.tool === "rail_search_split_tickets" && asksToBuy(question)) {
    return toBuy(answer as ToolAnswer<"rail_search_split_tickets">, args);
  }
  if (answer.tool === "rail_check_delay_repay" && passenger !== null && asksToClaim(question)) {
    return toClaim(answer as ToolAnswer<"rail_check_delay_repay">, passenger);
  }
  return [];
}
