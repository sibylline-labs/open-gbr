/**
 * Clause index of the National Rail Conditions of Travel (edition of 30 July 2026), plus the
 * operator and Railcard terms a passenger answer can rest on. Summaries are our own paraphrase,
 * never the published text: https://www.nationalrail.co.uk/nrcot/
 */
export const NRCOT_EDITION = "2026-07-30";
export const NRCOT_URL = "https://www.nationalrail.co.uk/nrcot/";

export type PolicySource =
  | "NRCoT"
  | "RSPS5045"
  | "operator-delay-repay-scheme"
  | "railcard-terms";

export interface Citation {
  readonly source: PolicySource;
  readonly clause: string;
  readonly summary: string;
}

const nrcot = (clause: string, summary: string): Citation => ({ source: "NRCoT", clause, summary });

export const NRCOT_CLAUSES = {
  "6.1": nrcot("6.1", "Hold a valid ticket before boarding unless none could be bought at the station, a notice or staff member allowed it, or the ticket facilities were not accessible to you."),
  "8.2": nrcot("8.2", "A Railcard can carry its own restrictions, which apply to tickets bought with it."),
  "8.4": nrcot("8.4", "A Railcard ticket without the Railcard is treated as no valid ticket."),
  "8.5": nrcot("8.5", "If you forgot the Railcard, the operator refunds the extra fare or Penalty Fare, once in any 12 months."),
  "9.2": nrcot("9.2", "Without a valid ticket you can be charged the full single fare or a Penalty Fare, or be reported for prosecution."),
  "9.4": nrcot("9.4", "If a delayed or cancelled connection makes you miss your booked train, you may take the next one run by your ticket's operator."),
  "9.5": nrcot("9.5", "On a time-restricted ticket (such as Off-Peak) used at the wrong time you pay the difference to the cheapest valid fare. Advance tickets on the wrong train count as no ticket."),
  "10.1": nrcot("10.1", "A Penalty Fare may be charged where warning notices are displayed."),
  "11.2": nrcot("11.2", "If a delay makes your ticket expire mid-journey, you may still finish the journey."),
  "13.1": nrcot("13.1", "Without a stated route or operator, a ticket is valid on direct trains and on itineraries a journey planner shows for it, subject to time restrictions."),
  "14.1": nrcot("14.1", "Some tickets may not be combined with other tickets; their terms say so."),
  "14.2": nrcot("14.2", "Tickets may be combined if your trains call at the station where you change from one ticket to the next."),
  "14.3": nrcot("14.3", "With a Season, Zonal or other area ticket, the train need not call where that ticket ends and the other begins."),
  "14.4": nrcot("14.4", "A split at a pick-up-only call invalidates the ticket to that station; at a set-down-only call, the ticket from it."),
  "21.1": nrcot("21.1", "Disabled passengers and others needing extra help get assistance on request at no extra cost."),
  "21.2": nrcot("21.2", "Booking ahead is recommended (some operators ask for up to 2 hours), but staff still help if you have not booked."),
  "28.2": nrcot("28.2", "If disruption stops you completing your journey, operators provide another way where reasonably possible, or overnight accommodation if necessary."),
  "28.3": nrcot("28.3", "If your train is cancelled you may normally travel up to two trains before or after it with the same operator, or claim a full refund."),
  "28.4": nrcot("28.4", "If your train is likely to be more than 60 minutes late you may travel at a later date, under comparable restrictions."),
  "29.1": nrcot("29.1", "An unused ticket may be refunded by the retailer, unless its terms say otherwise, if you apply before it becomes valid."),
  "29.2": nrcot("29.2", "A voluntary refund may carry an administration charge of up to £5 per ticket."),
  "30.1": nrcot("30.1", "If your train is cancelled, delayed or rescheduled and you do not travel, or you turn back to where you started, you get a full refund with no fee. Season Tickets differ."),
  "30.2": nrcot("30.2", "Claim a disruption refund within 28 days of the intended travel date."),
  "32.1": nrcot("32.1", "Compensation is due for a delay of 60 minutes or more, whatever the cause, measured on arrival at your destination."),
  "33.1": nrcot("33.1", "Claim delay compensation within 28 days of completing the journey."),
  "33.3": nrcot("33.3", "At 60 minutes or more the minimum is 50% of the price of the single ticket or of the delayed portion of a return."),
} as const satisfies Record<string, Citation>;

export const OPERATOR_DELAY_REPAY: Citation = {
  source: "operator-delay-repay-scheme",
  clause: "Passenger's Charter",
  summary: "Delay Repay 15 and 30 minute bands are set by each operator's Passenger's Charter, above the industry minimum.",
};

export const RAILCARD_MINIMUM_FARE_TERMS: Citation = {
  source: "railcard-terms",
  clause: "Minimum fare and time restrictions",
  summary: "Some Railcards set a minimum fare or a start time on weekdays, with exceptions by card, date and ticket type.",
};
