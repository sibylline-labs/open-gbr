import { describe, expect, test } from "bun:test";
import { pence } from "@open-gbr/rail-core";
import { createPassengerAssistTwin } from "../../../packages/rail-twins/src/passenger-assist-twin.ts";
import { readQuestion } from "../../chat/src/intent.ts";
import type { MandateActionProposal } from "../../chat/src/contract.ts";
import { signForChatChange } from "../src/lib/aftercare.ts";
import { outwardTrains } from "../src/lib/assist.ts";
import { MAX_MESSAGES, messagesFor, newTurn, type Turn, withEvent } from "../src/lib/chat.ts";
import { quickQuestions, routeContext } from "../src/lib/chat-context.ts";
import type { Locale } from "../src/lib/i18n.ts";
import type { StoredTrip, WalletTicket } from "../src/lib/pwa-wallet.ts";

const turn = (question: string, text: string): Turn => ({ ...newTurn(question, question), text, state: "done" });
const TICKET = { utn: "ZZP3BJ5QF5U", trip: { from: "PAD", to: "CDF", date: "2027-01-12" } } as WalletTicket;
const SAVED = {
  railcards: [],
  assist: null,
  delayRepayScheme: "dr15" as const,
  tickets: [{ utn: TICKET.utn, from: "PAD", to: "CDF", travelDate: "2027-01-12", farePence: 6020, isReturn: false }],
};

const readAll = (
  path: string,
  search: Record<string, unknown>,
  locale: Locale,
  signedIn = false,
  pendingOrders: readonly { readonly reconcileKey: string }[] = [],
) => {
  const route = routeContext(path, search, [TICKET], pendingOrders);
  return quickQuestions(route, signedIn, locale).map(({ text, route: about }) => {
    const reading = readQuestion(text, about, signedIn ? SAVED : null);
    return "say" in reading
      ? reading.say
      : [reading.tool, reading.args["crs"] ?? reading.args["from"] ?? reading.args["utn"] ?? reading.args["reconcileKey"], reading.args["to"]];
  });
};

describe("what the page asks the concierge", () => {
  // admits: algorithmic: the window is cut from the front, skips answers with no words and has to end on the passenger, or the Worker refuses it.
  test("the window keeps the latest whole exchanges, opening and ending on the passenger", () => {
    const long = Array.from({ length: 15 }, (_, at) => turn(`q${at}`, `a${at}`));
    const sent = messagesFor([...long, turn("lost", "  ")], "now");
    expect(sent).toHaveLength(MAX_MESSAGES - 1);
    expect(sent.map(({ role }) => role)).toEqual(sent.map((_, at) => (at % 2 === 0 ? "user" : "assistant")));
    expect(sent.at(-1)).toEqual({ role: "user", content: "now" });
    expect(sent.at(-2)).toEqual({ role: "assistant", content: "a14" });
    expect(sent.some(({ content }) => content === "lost")).toBe(false);
    expect(messagesFor([turn("q", "x".repeat(2_500))], "now")[1]!.content).toHaveLength(2_000);
  });

  // admits: algorithmic: two searches can come to one fare on different trains, and only the departure tells the offers apart.
  test("each offer to buy keeps the train of its own search when two come to one fare", () => {
    const search = { from: "PAD", to: "CDF", date: "2027-01-12", crsRoute: "PAD-CDF", totalPence: 11_200 };
    const trains = ["09:15", "11:15"] as const;
    const looked = trains.reduce((now, departureTime) => {
      const id = departureTime;
      const called = withEvent(now, { type: "tool_call", id, tool: "rail_search_split_tickets" });
      const result = { type: "tool_result", id, tool: "rail_search_split_tickets", ok: true, provenance: "timetable", data: { ...search, departureTime } };
      return withEvent(called, result as never);
    }, newTurn("t", "Buy"));
    const offered = trains.reduce((now, departAfter) => {
      const proposal = { ...search, kind: "rail:ticket_issue", maxPence: search.totalPence, departAfter } as unknown as MandateActionProposal;
      return withEvent(now, { type: "action_proposal", proposal });
    }, looked);
    expect(offered.items.flatMap((item) => (item.kind === "offer" ? [item.quote?.departureTime] : []))).toEqual([...trains]);
  });

  // admits: integration: the address of a city search and the tickets of the wallet hold what the concierge must not be told.
  test("a city search and a refunded ticket are left out of what the concierge is told", () => {
    const search = { from: "GRP:LONDON", to: "CDF", date: "2027-01-12" };
    expect(routeContext("/results", search, [])).toEqual({ page: "results", to: "CDF", date: "2027-01-12" });
    const refunded = { ...TICKET, ended: { how: "refunded" } } as WalletTicket;
    expect(routeContext("/tickets", {}, [refunded])).toEqual({ page: "tickets" });
  });

  for (const locale of ["en-GB", "cy-GB"] as const) {
    // admits: integration: the page writes the question and another Worker's rules read it, in two languages; one they cannot read answers "help".
    test(`every quick question in ${locale} is read as the look-up it promises`, () => {
      const search = { from: "PAD", to: "CDF", date: "2027-01-12" };
      const split = ["rail_search_split_tickets", "PAD", "CDF"];
      const late = ["rail_live_departures", "PAD", "CDF"];
      const next = ["rail_live_departures", "PAD", undefined];
      expect(readAll("/results", search, locale)).toEqual([split, split, late]);
      expect(readAll("/checkout", search, locale)).toEqual([split, split, late]);
      expect(readAll("/", {}, locale)).toEqual([split, next, "assist"]);
      expect(readAll("/live", { station: "PAD", to: "CDF" }, locale)).toEqual([next, late, "assist"]);
      expect(readAll("/tickets", {}, locale)).toEqual([late, "assist"]);
      expect(readAll("/tickets", {}, locale, true)).toEqual([
        ["rail_check_delay_repay", "PAD", "CDF"],
        ["rail_get_assist_status", TICKET.utn, undefined],
        ["rail_quote_refund", TICKET.utn, undefined],
        ["rail_quote_change", TICKET.utn, undefined],
      ]);
      const orderKey = "sale:0123456789abcdef0123456789abcdef";
      expect(readAll("/support", {}, locale, false, [{ reconcileKey: orderKey }])[0]).toEqual([
        "rail_check_order_status",
        orderKey,
        undefined,
      ]);
    });
  }

  // admits: integration: page context builder must expose only reconcileKey (never pickupSecret) to the concierge.
  test("attaches only reconcileKey (never pickupSecret) from pending orders to routeContext", () => {
    const orderKey = "sale:0123456789abcdef0123456789abcdef";
    const pending = [{ reconcileKey: orderKey, pickupSecret: "SUPER_SECRET_PICKUP_TOKEN_DO_NOT_SEND_12345" }] as never;
    const ctx = routeContext("/tickets", {}, [TICKET], pending);
    expect(ctx).toMatchObject({ page: "tickets", utn: TICKET.utn, orderKey });
    expect(JSON.stringify(ctx)).not.toContain("SUPER_SECRET_PICKUP_TOKEN");
    expect(JSON.stringify(ctx)).not.toContain("pickupSecret");
  });

  // admits: integration: crosses aftercare.ts, booking.ts, assist.ts, and createPassengerAssistTwin to prove chat-changed tickets preserve real operator legs and restrictionCode.
  test("signForChatChange preserves replacement legs (acknowledged by Passenger Assist twin) and restrictionCode", async () => {
    const kept = new Map<string, string>();
    const prevWindow = Reflect.get(globalThis, "window");
    const prevFetch = globalThis.fetch;
    Reflect.set(globalThis, "window", {
      location: { hostname: "localhost", origin: "http://localhost" },
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            ticket: {
              utn: "ZZCHGD12345",
              barcode233: "2".repeat(233),
              watermarkBanner: "TEST / UNACCREDITED ISSUER",
              farePence: 6_520,
              fareDisplay: "£65.20",
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    try {
      const oldTrip: StoredTrip = {
        from: "PAD",
        to: "CDF",
        date: "2027-01-12",
        departure: "10:16",
        arrival: "12:10",
        farePence: pence(6_020),
        ticketCode: "SOS",
        ticketName: "Off-Peak Single",
        travelClass: "standard",
        couponType: "single",
        restrictionCode: "YU",
        adults: 1,
        children: 0,
        passengerName: "",
        seats: { quiet: false, table: false, window: false, power: false },
        signer: "test",
      };
      const oldTicket = {
        utn: "ZZOLD123456",
        corridorLabel: "PAD -> CDF",
        fareDisplay: "£60.20",
        watermark: "TEST",
        payloadHex: "1".repeat(233),
        savedAtIso: "2027-01-02T00:00:00Z",
        trip: oldTrip,
      };
      const send = await signForChatChange(
        oldTicket,
        {
          date: "2027-01-13",
          departs: "12:18",
          arrives: "14:06",
          ticketCode: "SOS",
          ticketName: "Off-Peak Single",
          travelClass: "standard",
          newFarePence: pence(6_520),
          serviceId: null,
          restrictionCode: "B1",
          legs: [{ from: "PAD", to: "CDF", operator: "GW", departs: "12:18", arrives: "14:06" }],
        },
        pence(1_000),
        "test",
        () => true,
      );
      let savedTicket: WalletTicket | undefined;
      const created = await send(async (next) => {
        savedTicket = next;
        kept.set("open-gbr:offline-tickets:v1", JSON.stringify([next]));
      });
      expect(savedTicket).toBeDefined();
      expect(created.trip?.restrictionCode).toBe("B1");
      expect(created.trip?.legs).toHaveLength(1);
      const trains = outwardTrains(created.trip!);
      expect(trains).toEqual([{ from: "PAD", to: "CDF", operator: "GW", departs: "12:18" }]);

      // Prove the Passenger Assist twin actually acknowledges the chat-changed ticket's operator (unlike UNKNOWN_OPERATOR "ZZ").
      const twin = createPassengerAssistTwin();
      const requestId = "11111111-2222-4333-8444-555555555555";
      const booked = twin.book(
        {
          requestId,
          revision: 1,
          date: "2027-01-13",
          trains: [...trains],
          needs: { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false },
          notes: "",
        },
        0,
      );
      expect(booked.ok).toBe(true);
      const afterAck = twin.lookup(requestId, 10_000);
      expect(afterAck.ok).toBe(true);
      if (afterAck.ok && afterAck.value !== null) {
        expect(afterAck.value.acknowledged).toEqual([true]);
      } else {
        throw new Error("expected AssistAnswer from twin");
      }
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
      else Reflect.set(globalThis, "window", prevWindow);
    }
  });

  // admits: boundary-io: verifies the HTTP POST body sent by signForChatChange to /api/tickets/change forwards old-ticket diverted boardAt/alightAt while keeping replacement train legs on the new WalletTicket.
  test("signForChatChange forwards diverted boardAt and alightAt on /api/tickets/change without overwriting replacement legs", async () => {
    const kept = new Map<string, string>();
    const postedBodies: Array<Record<string, unknown>> = [];
    const prevWindow = Reflect.get(globalThis, "window");
    const prevFetch = globalThis.fetch;
    Reflect.set(globalThis, "window", {
      location: { hostname: "localhost", origin: "http://localhost" },
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      postedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          data: {
            ticket: {
              utn: "ZZDIVCHG001",
              barcode233: "3".repeat(233),
              watermarkBanner: "TEST / UNACCREDITED ISSUER",
              farePence: 5_460,
              fareDisplay: "£54.60",
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      const oldTrip: StoredTrip = {
        from: "PAD",
        to: "BGN",
        date: "2027-01-12",
        departure: "10:03",
        arrival: "13:57",
        farePence: pence(5_460),
        ticketCode: "ADV",
        ticketName: "Advance Single",
        travelClass: "standard",
        couponType: "single",
        legs: [{ departureTime: "10:36", tocName: "Great Western Railway", fromName: "London Euston", toName: "Bridgend", fromCrs: "EUS", toCrs: "BGN", arrivalTime: "13:57" }],
        adults: 1,
        children: 0,
        passengerName: "",
        seats: { quiet: false, table: false, window: false, power: false },
        signer: "test",
      };
      const oldTicket = {
        utn: "ZZDIVOLD001",
        corridorLabel: "PAD -> BGN",
        fareDisplay: "£54.60",
        watermark: "TEST",
        payloadHex: "1".repeat(233),
        savedAtIso: "2027-01-02T00:00:00Z",
        trip: oldTrip,
      };
      const send = await signForChatChange(
        oldTicket,
        {
          date: "2027-01-19",
          departs: "10:48",
          arrives: "12:58",
          ticketCode: "ADV",
          ticketName: "Advance Single",
          travelClass: "standard",
          newFarePence: pence(5_460),
          serviceId: "DIVERTED_EUS_BGN_1036",
          boardAt: "EUS",
          legs: [{ from: "PAD", to: "BGN", operator: "GW", departs: "10:48", arrives: "12:58" }],
        },
        pence(0),
        "test",
        () => true,
      );
      const created = await send(async (next) => {
        kept.set("open-gbr:offline-tickets:v1", JSON.stringify([next]));
      });
      expect(postedBodies[0]).toMatchObject({
        barcode233: oldTicket.payloadHex,
        date: "2027-01-19",
        departs: "10:48",
        serviceId: "DIVERTED_EUS_BGN_1036",
        boardAt: "EUS",
      });
      expect(postedBodies[0]).not.toHaveProperty("alightAt");
      expect(created.trip?.legs).toMatchObject([{ fromCrs: "PAD", toCrs: "BGN", departureTime: "10:48" }]);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
      else Reflect.set(globalThis, "window", prevWindow);
    }
  });
});
