import { describe, expect, test } from "bun:test";
import { readQuestion, type Reading, tripIn } from "../src/intent.ts";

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
      ["is my off-peak ticket valid on the 17:00?", { tool: "rail_lookup_policy", args: { topic: "restriction" } }],
      ["o Llundain Paddington i Caerdydd Canolog", { tool: "rail_search_split_tickets", args: { from: "PAD", to: "CDF" } }],
      [`is this real? ${"A1B".repeat(78).slice(0, 233)}`, { tool: "rail_inspect_eticket", args: { barcode: "A1B".repeat(78).slice(0, 233) } }],
    ];
    for (const [question, reading] of cases) expect([question, readQuestion(question, undefined, null)]).toEqual([question, reading]);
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
