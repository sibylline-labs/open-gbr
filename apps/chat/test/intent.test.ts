import { describe, expect, test } from "bun:test";
import { readQuestion, type Reading, selectTicket, tripIn } from "../src/intent.ts";

const ticket = { utn: "ZZ123456789", from: "PAD", to: "CDF", travelDate: "2027-01-12", farePence: 6_020, isReturn: false };
const passenger = { railcards: ["YNG"], tickets: [ticket], delayRepayScheme: "dr30", assist: null } as const;

describe("a question read without a model", () => {
  // admits: algorithmic: station names run into the words around them, and the intents overlap ("ticket", "delay", "cheap").
  test("becomes one tool and its arguments", () => {
    const cases: readonly [string, Reading][] = [
      ["What's the cheapest ticket from Cardiff to London Paddington?", { tool: "rail_search_split_tickets", args: { from: "CDF", to: "PAD" } }],
      ["I want to go from Bristol Temple Meads to Reading, can I buy a ticket", { tool: "rail_search_split_tickets", args: { from: "BRI", to: "RDG" } }],
      ["PAD to CDF", { tool: "rail_search_split_tickets", args: { from: "PAD", to: "CDF" } }],
      ["how much is a ticket from PAD to CDF", { tool: "rail_get_fares", args: { from: "PAD", to: "CDF" } }],
      ["next trains from Reading", { tool: "rail_live_departures", args: { crs: "RDG", rows: 5 } }],
      ["is anything delayed from PAD to CDF?", { tool: "rail_live_departures", args: { crs: "PAD", to: "CDF", rows: 5 } }],
      ["show the signals in area D1", { tool: "rail_live_signals", args: { areaId: "D1" } }],
      ["where are the trains in area D1", { tool: "rail_live_trains", args: { area: "D1" } }],
      ["what is the station code for Swansea?", { tool: "rail_search_stations", args: { q: "Swansea", limit: 5 } }],
      ["I need a wheelchair ramp", { say: "assist" }],
      ["buy me a ticket", { say: "whichStations" }],
      ["claim delay repay", { say: "whichTicket" }],
      ["tell me a joke", { say: "help" }],
      ["can I get a refund on my advance ticket?", { tool: "rail_lookup_policy", args: { topic: "refund", reason: "voluntary", ticketType: "advance" } }],
      ["can I get a refund for my delayed train?", { say: "whichTicket" }],
      ["am I entitled to a refund? My train was 45 minutes late", { say: "whichTicket" }],
      ["is my off-peak ticket valid on the 17:00?", { tool: "rail_lookup_policy", args: { topic: "restriction", ticketType: "off_peak", departs: "17:00" } }],
      ["o Llundain Paddington i Caerdydd Canolog", { tool: "rail_search_split_tickets", args: { from: "PAD", to: "CDF" } }],
      ["tocyn rhataf o Caerdydd Canolog i Llundain Paddington", { tool: "rail_search_split_tickets", args: { from: "CDF", to: "PAD" } }],
      [`is this real? ${"A1B".repeat(78).slice(0, 233)}`, { tool: "rail_inspect_eticket", args: { barcode: "A1B".repeat(78).slice(0, 233) } }],
    ];
    for (const [question, reading] of cases) expect([question, readQuestion(question, undefined, null)]).toEqual([question, reading]);
  });

  // admits: algorithmic: typing help or unrecognized short text on a page with a route must return help overview instead of running a split fare search.
  test("returns help overview for help/cymorth and unrecognized short text even when the page carries a journey", () => {
    const route = { page: "results" as const, from: "PAD", to: "CDF", date: "2027-01-12" };
    for (const text of ["help", "Help?", "cymorth", "what can you do?", "hello", "tell me a joke"]) {
      expect([text, readQuestion(text, route, null)]).toEqual([text, { say: "help" }]);
    }
    expect(readQuestion("PAD to CDF", route, null)).toEqual({
      tool: "rail_search_split_tickets",
      args: { from: "PAD", to: "CDF", date: "2027-01-12" },
    });
  });

  // admits: algorithmic: each join costs a look through every station, so a message of nothing else must stop early.
  test("stops looking for a journey after a few joins", () => {
    const journey = "Cardiff to Reading";
    expect(tripIn(`${"foo i ".repeat(3)}${journey}`, undefined)).toEqual({ from: "CDF", to: "RDG" });
    expect(tripIn(`${"foo i ".repeat(300)}${journey}`, undefined)).toEqual({ from: null, to: null });
  });

  // admits: algorithmic: what the page shows and what the vault holds fill in only what the question left out.
  test("takes the rest from the page and the passenger's own tickets", () => {
    const route = { page: "results", from: "EUS", to: "MAN", date: "2027-01-13" } as const;
    expect(readQuestion("can I split this?", route, passenger)).toEqual({
      tool: "rail_search_split_tickets",
      args: { from: "EUS", to: "MAN", date: "2027-01-13", railcard: "YNG" },
    });
    expect(readQuestion("next trains from Reading", route, null)).toEqual({ tool: "rail_live_departures", args: { crs: "RDG", rows: 5 } });
    expect(readQuestion("I want my money back, it was late", undefined, passenger)).toEqual({
      tool: "rail_check_delay_repay",
      args: { crs: "PAD", to: "CDF", farePence: 6_020, ticket: "single", scheme: "dr30" },
    });
    const back = { ...passenger, tickets: [{ ...ticket, farePence: 6_021, isReturn: true }] };
    expect(readQuestion("I want my money back, it was late", undefined, back)).toMatchObject({ args: { farePence: 3_011, ticket: "return" } });
  });
});

const disruption = (kind: string) => ({ tool: "rail_lookup_policy", args: { topic: "disruption", disruption: kind, ticketType: "anytime" } });

describe("a rights question read without a model", () => {
  // admits: algorithmic: cancelling a ticket and a cancelled train share a word and have opposite answers, and rule words turn up in journey searches.
  test("tells a change of mind from a fault of the railway, and leaves a journey search alone", () => {
    const refund = { tool: "rail_lookup_policy", args: { topic: "refund", reason: "voluntary" } } as const;
    const cases: readonly [string, object][] = [
      ["Can I cancel my advance ticket?", { ...refund, args: { ...refund.args, ticketType: "advance" } }],
      ["Can I cancel my booking?", refund],
      ["Am I allowed to cancel my ticket?", refund],
      ["Can I cancel my train ticket?", refund],
      ["Can I get a refund if my train is cancelled?", disruption("cancelled")],
      ["What happens if they cancelled my train?", disruption("cancelled")],
      ["Can I cancel because the train is late?", disruption("delayed")],
      ["I missed my connection", { args: { topic: "disruption", disruption: "missed_connection" } }],
      ["I missed my connection on my advance ticket", { args: { disruption: "missed_connection", ticketType: "advance" } }],
      ["Show me an off-peak train from PAD to CDF", { tool: "rail_live_departures" }],
      ["Can I get a split ticket at 11:00 from PAD to CDF?", { tool: "rail_search_split_tickets" }],
      ["Can I split my ticket at Reading?", { args: { topic: "split_ticket" } }],
      ["Can I use my off-peak ticket on the 17:00 train?", { args: { topic: "restriction" } }],
    ];
    for (const [question, reading] of cases) expect([question, readQuestion(question, undefined, null)]).toMatchObject([question, reading]);
  });
});

describe("aftercare questions read without a model", () => {
  // admits: algorithmic: overlapping phrases across "cancel", "refund", "assist", "order", "ticket" in EN/CY require deterministic disambiguation.
  test("routes Assist status, Slide 11 order status, refund quote, and change quote questions without breaking policy or booking intents", () => {
    const orderKey = "sale:0123456789abcdef0123456789abcdef";
    const route = { page: "tickets" as const, from: "PAD", to: "CDF", date: "2027-01-12", utn: ticket.utn, orderKey };
    const cases: readonly [string, typeof route | undefined, typeof passenger | null, Reading][] = [
      ["Check my Passenger Assist status", route, passenger, { tool: "rail_get_assist_status", args: { utn: ticket.utn } }],
      ["Gwirio statws fy Nghymorth i Deithwyr", route, passenger, { tool: "rail_get_assist_status", args: { utn: ticket.utn } }],
      ["Has my assistance been confirmed?", undefined, null, { say: "whichTicket" }],
      ["I paid, where is my ticket?", route, null, { tool: "rail_check_order_status", args: { reconcileKey: orderKey } }],
      [`Check order ${orderKey}`, undefined, null, { tool: "rail_check_order_status", args: { reconcileKey: orderKey } }],
      ["Where is my ticket? I paid", undefined, null, { say: "whichOrder" }],
      ["Refund my ticket", route, passenger, { tool: "rail_quote_refund", args: { utn: ticket.utn } }],
      ["Refund my ticket, outward used", route, passenger, { tool: "rail_quote_refund", args: { utn: ticket.utn, outwardUsed: true } }],
      ["Ad-daliad ar fy nhocyn", route, passenger, { tool: "rail_quote_refund", args: { utn: ticket.utn } }],
      ["Change my ticket to 12:00 on 2027-01-13", route, passenger, { tool: "rail_quote_change", args: { utn: ticket.utn, date: "2027-01-13", departs: "12:00" } }],
      ["Newid fy nhocyn", route, passenger, { tool: "rail_quote_change", args: { utn: ticket.utn } }],
      ["Change my ticket", undefined, null, { say: "whichTicket" }],
    ];
    for (const [question, ctx, holder, reading] of cases) {
      expect([question, readQuestion(question, ctx, holder)]).toEqual([question, reading]);
    }
  });

  // admits: algorithmic: sub-16-char order keys and multi-ticket corridor/UTN selectors must fail closed for Aftercare while keeping Delay Repay behavior intact.
  test("rejects sub-16-char order keys and resolves explicit UTN or corridor over page context without breaking Delay Repay", () => {
    const secondTicket = { utn: "ZZ222222222", from: "EDB", to: "KGX", travelDate: "2027-01-14", farePence: 12_000, isReturn: false };
    const twoTickets = { ...passenger, tickets: [ticket, secondTicket] };
    const pageOnFirst = { page: "tickets" as const, from: "PAD", to: "CDF", date: "2027-01-12", utn: ticket.utn };

    // 15-char key fails OrderKey ({16,256}), so it must not call rail_check_order_status.
    expect(readQuestion("Check order sale:0123456789", undefined, null)).toEqual({ say: "whichOrder" });
    expect(readQuestion("Check order sale:0123456789a", undefined, null)).toEqual({
      tool: "rail_check_order_status",
      args: { reconcileKey: "sale:0123456789a" },
    });

    // Explicit station corridor or UTN beats route.utn on /tickets.
    expect(readQuestion("Refund my ticket from Edinburgh to London Kings Cross", pageOnFirst, twoTickets)).toEqual({
      tool: "rail_quote_refund",
      args: { utn: secondTicket.utn },
    });
    expect(readQuestion(`Refund ticket ${secondTicket.utn}`, pageOnFirst, twoTickets)).toEqual({
      tool: "rail_quote_refund",
      args: { utn: secondTicket.utn },
    });

    // Unmatched explicit corridor or UTN fails closed for Aftercare instead of falling back to another ticket.
    expect(readQuestion("Refund my ticket from Edinburgh to London Kings Cross", pageOnFirst, passenger)).toEqual({
      say: "whichTicket",
    });
    expect(readQuestion("Refund ticket ZZ999999999", pageOnFirst, passenger)).toEqual({ say: "whichTicket" });
    expect(readQuestion("Check my Passenger Assist status for ZZ999999999", pageOnFirst, passenger)).toEqual({
      say: "whichTicket",
    });

    // Delay Repay keeps resolving the passenger's own single ticket even if an unowned UTN is typed.
    expect(readQuestion("claim £900 compensation for UTN ZZ999999999, my train was late", undefined, passenger)).toEqual({
      tool: "rail_check_delay_repay",
      args: { crs: "PAD", to: "CDF", farePence: 6_020, ticket: "single", scheme: "dr30" },
    });
  });

  // admits: algorithmic: priorTurns strict-mode stop-fallback vs non-strict fallthrough and single-station uniqueness cannot be proven by types or lint.
  test("selects tickets across priorTurns while stopping fallback on unmatched explicit selectors in strict mode", () => {
    const secondTicket = { utn: "ZZ222222222", from: "EDB", to: "KGX", travelDate: "2027-01-14", farePence: 12_000, isReturn: false };
    const thirdTicket = { utn: "ZZ333333333", from: "PAD", to: "BRI", travelDate: "2027-01-15", farePence: 4_500, isReturn: false };
    const route = { page: "tickets" as const, from: "PAD", to: "CDF", utn: ticket.utn };

    // Matched explicit selector in priorTurns wins over route.utn.
    expect(selectTicket([ticket, secondTicket], "What about 15:00?", route, { priorTurns: ["Change my ticket from Edinburgh to London Kings Cross"] })).toBe(secondTicket);
    expect(selectTicket([ticket, secondTicket], "What about 15:00?", route, { priorTurns: [`Change ticket ${secondTicket.utn}`] })).toBe(secondTicket);

    // Unmatched explicit UTN or corridor in priorTurns stops fallback in strict mode, even with a sole ticket and route.utn.
    expect(selectTicket([ticket], "What about 15:00?", route, { priorTurns: ["Change ticket ZZ999999999"] })).toBeUndefined();
    expect(selectTicket([ticket], "What about 15:00?", route, { priorTurns: ["Change from Edinburgh to London Kings Cross"] })).toBeUndefined();
    expect(
      selectTicket([ticket, secondTicket], "What about 15:00?", route, { priorTurns: ["Change ticket ZZ999999999", `Change ticket ${secondTicket.utn}`] }),
    ).toBeUndefined();

    // Non-strict mode skips unmatched explicit selectors and falls through to later turns or route/sole fallbacks.
    expect(selectTicket([ticket], "claim for ZZ999999999", undefined, { strict: false })).toBe(ticket);
    expect(selectTicket([ticket, secondTicket], "What about 15:00?", route, { priorTurns: ["from ZZ999999999", `ticket ${secondTicket.utn}`], strict: false })).toBe(secondTicket);

    // Unique single-station match wins; ambiguous single-station falls through to route/sole fallback.
    expect(selectTicket([ticket, thirdTicket], "my ticket to Bristol", route)).toBe(thirdTicket);
    expect(selectTicket([ticket, thirdTicket], "my ticket from Paddington", route)).toBe(ticket);
  });

  // admits: algorithmic: pins sold-vs-diverted corridor precedence in selectTicket and diverted board station selection in readQuestion.
  test("matches diverted tickets by boarding or alighting terminal and queries Delay Repay on the diverted board", () => {
    const divertedOrigin = { utn: "ZZDIVERT001", from: "PAD", to: "BGN", boardAt: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: false };
    const divertedDest = { utn: "ZZDIVERT002", from: "BGN", to: "PAD", alightAt: "EUS", travelDate: "2027-01-12", farePence: 6_020, isReturn: false };
    const ordinaryEus = { utn: "ZZORD000001", from: "EUS", to: "BGN", travelDate: "2027-01-12", farePence: 5_000, isReturn: false };
    const holder = { railcards: [], tickets: [divertedOrigin, divertedDest], delayRepayScheme: "dr15", assist: null } as const;

    // Asking about EUS to BGN selects the diverted PAD->BGN ticket and checks the EUS->BGN board.
    expect(readQuestion("My train from London Euston to Bridgend was late, claim delay repay", undefined, holder)).toEqual({
      tool: "rail_check_delay_repay",
      args: { crs: "EUS", to: "BGN", farePence: 6_020, ticket: "single", scheme: "dr15" },
    });
    // Asking about BGN to EUS selects the diverted BGN->PAD ticket and checks the BGN->EUS board.
    expect(readQuestion("Claim delay repay from Bridgend to London Euston", undefined, holder)).toEqual({
      tool: "rail_check_delay_repay",
      args: { crs: "BGN", to: "EUS", farePence: 6_020, ticket: "single", scheme: "dr15" },
    });
    // An exact sold corridor wins over a diverted corridor when the passenger holds both.
    expect(selectTicket([divertedOrigin, ordinaryEus], "delay repay from London Euston to Bridgend", undefined)).toBe(ordinaryEus);
  });
});
