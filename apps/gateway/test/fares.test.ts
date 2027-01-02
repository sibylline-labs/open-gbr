/** What a ticket may be sold for, through the gateway, over the real journey service, Mandate verifier and ledger. */
import "@sibylline-labs/hera/testing/bun-preload";
import { expect, setSystemTime, test } from "bun:test";
import * as Effect from "effect/Effect";
import { createMemoryReplayStore, exportPublicJwk, generateP256KeyPair, signHttpRequest } from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import { pence } from "@open-gbr/rail-core";
import type { PlannableSearch } from "../../web/src/lib/journey-search.ts";
import type { JourneyResults } from "../../web/src/lib/journeys.ts";
import type { JourneyBinding } from "../src/index.ts";

const { Hera } = await import("@sibylline-labs/hera");
const { JourneyEntrypoint } = await import("../../journey/src/index.ts");
const { OPEN_GBR_DEFAULT_ORG_ID } = await import("../../tis/src/index.ts");
const { makeRealTisHarness } = await import("./support/tis.ts");
const { buildRailTicketScope, createGatewayFetch } = await import("../src/index.ts");
const { openCheckout } = await import("../src/checkout.ts");
const { toApiQuery } = await import("../../web/src/lib/journey-search.ts");
const { fareChoices } = await import("../../web/src/lib/journeys.ts");
const { issueRequest, toPassengerTrips, toTrip } = await import("../../web/src/lib/booking.ts");

const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const NOW = 1_767_000_000;
const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });

let proofs = 0;
const sign = (crsRoute: string, more: object = {}) =>
  auth.signRootProof({
    request_id: `req_fares_${++proofs}`,
    iat: NOW - 10,
    exp: NOW + 600,
    max_depth: 0,
    max_uses: 1,
    scopes: [buildRailTicketScope({ crsRoute, maxPence: pence(1_000_000) })],
    principal: { _tag: "member", member_id: "passenger" },
    ...more,
  });

function open() {
  const { tis, issueCalls } = makeRealTisHarness();
  const gateway = createGatewayFetch({
    now: NOW,
    expectedRpId: RP_ID,
    expectedOrigin: ORIGIN,
    replayStore: createMemoryReplayStore({ now: () => NOW }),
  });
  const env = {
    SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min",
    TIS_ATTESTATION_KEY: "test-tis-attestation-key",
    JOURNEY: Reflect.construct(JourneyEntrypoint, [{}, {}]) as JourneyBinding,
    TIS: tis,
  };
  const call = async (path: string, init: RequestInit = {}) => {
    const reply = await gateway(new Request(`https://gateway.test${path}`, init), env as never);
    return { status: reply.status, body: (await reply.json()) as any };
  };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { call, post, issueCalls, env };
}

const ISSUE = "/v1/tickets/issue";
const TRAIN = { from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "10:16" } as const;

// admits: integration: the journey service prices the fare, the gateway matches it and the ledger sells it, and a hole between them sells travel for a penny.
test("a price that no fare matches is refused over HTTP and MCP, and the ledger never hears of it", async () => {
  const { post, issueCalls } = open();
  const mandate = await sign("PAD-CDF");
  const refused = {
    "a penny": { farePence: 1 },
    "a penny under": { farePence: 6_019 },
    "one adult's fare for nine": { farePence: 6_020, adults: 9 },
    "a full fare with a Railcard on it": { farePence: 4_005 },
    "another ticket's price": { farePence: 6_020, ticketCode: "SDS" },
    "a standard price for first class": { farePence: 6_020, travelClass: "first" },
    "first class with no price": { travelClass: "first" },
    "a single's price for a return": { farePence: 6_020, couponType: "return" },
    "a return with no price": { couponType: "return" },
    "a single's price for a season ticket": { farePence: 6_020, couponType: "season" },
    "a fare barred on that train": { farePence: 6_020, departAfter: "08:18" },
  };
  for (const [label, ask] of Object.entries(refused)) {
    const body = { ...TRAIN, ...ask, mandate };
    const http = await post(ISSUE, body);
    const mcp = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rail_book_with_mandate", arguments: body } });
    expect([label, http.status, http.body.code, mcp.body.result?.structuredContent.error.code]).toEqual([label, 404, "no_such_fare", "no_such_fare"]);
  }
  expect(issueCalls).toEqual([]);

  const party = await post(ISSUE, { ...TRAIN, adults: 9, mandate });
  expect([party.status, party.body.data.farePence]).toEqual([200, 54_180]);
  // A price with no time is for whichever train sells it, here the 08:18 and not the cheapest.
  const { departAfter: _, ...anyTrain } = TRAIN;
  const split = await post(ISSUE, { ...anyTrain, farePence: 12_910, mandate: await sign("PAD-CDF") });
  expect([split.status, split.body.data.legs.length]).toEqual([200, 2]);
});

// admits: integration: verifying a proof of possession spends it, so only the order of the two checks leaves the passenger able to buy.
test("a refused price does not spend the Mandate", async () => {
  const { post, issueCalls } = open();
  const leaf = await generateP256KeyPair();
  const mandate = await sign("PAD-CDF", { max_depth: 1, cnf: { jwk: await exportPublicJwk(leaf.publicKey) } });
  const body = JSON.stringify({ ...TRAIN, farePence: 6_020 });
  const { headers } = await signHttpRequest({ method: "POST", url: `https://gateway.test${ISSUE}` }, mandate, leaf.privateKey, { body, iat: NOW });
  expect((await post(ISSUE, JSON.stringify({ ...TRAIN, farePence: 1 }), headers)).status).toBe(404);
  expect((await post(ISSUE, body, headers)).status).toBe(200);
  expect(issueCalls).toHaveLength(1);
});

// admits: integration: the page picks the fare and writes the request, the gateway prices it again, and a party or Railcard lost between them refuses a real sale.
test("every fare the checkout page offers sells at the price it shows", async () => {
  const { call, post } = open();
  const base = { date: "2027-01-12", time: "08:00", adults: 1, children: 0, type: "single" } as const;
  const searches: readonly PlannableSearch[] = [
    { ...base, from: "PAD", to: "CDF" },
    { ...base, from: "PAD", to: "CDF", adults: 2, children: 1, railcard: "FAM" },
    { ...base, from: "PAD", to: "CDF", type: "open_return", railcard: "YNG" },
    { ...base, from: "PAD", to: "PNZ", type: "return", returnDate: "2027-01-14", adults: 3, railcard: "2TR" },
    // These trains have no split, nor any Off-Peak fare.
    { ...base, from: "PAD", to: "EDB", adults: 2 },
  ];
  const bands = new Set<string>();
  for (const search of searches) {
    const { data } = (await call(`/v1/journeys/search?${toApiQuery(search)}`)).body as { data: JourneyResults };
    const ways = { outward: data.journeys, return: data.returnJourneys ?? [] };
    for (const way of ["outward", "return"] as const) {
      for (const train of ways[way].slice(0, 2)) {
        for (const fare of fareChoices(train, search.type)) {
          const seats = { quiet: false, table: false, window: false, power: false };
          const trip = toTrip({ search, passengerName: "", seats, signer: "test" }, { train, fare }, way);
          const sold = await post(ISSUE, issueRequest(trip, await sign(`${trip.from}-${trip.to}`)));
          const shown = [trip.from, trip.to, trip.departure, fare.id];
          expect([...shown, sold.status, sold.body.data?.farePence]).toEqual([...shown, 200, fare.totalPence]);
          bands.add(fare.band);
        }
      }
    }
  }
  expect([...bands].toSorted()).toEqual(["advance", "anytime", "offPeak", "split"]);
});

// admits: integration: crosses JourneyEntrypoint, Mandate verification, and TisLedger to prove child-only pricing, multi-adult non-collision under one Mandate, and forged child fare refusal.
test("sells per-passenger adult and child tickets with distinct UTNs under one Mandate, and refuses forged child fares", async () => {
  const { post, issueCalls } = open();
  const mandate = await sign("PAD-CDF", { max_uses: 3 });

  // Zero passengers and forged child fare are refused before TIS.
  expect((await post(ISSUE, { ...TRAIN, adults: 0, children: 0, mandate })).status).toBe(400);
  expect((await post(ISSUE, { ...TRAIN, adults: 0, children: 1, farePence: 1, mandate })).status).toBe(404);
  expect(issueCalls).toHaveLength(0);

  const adult0 = await post(ISSUE, { ...TRAIN, adults: 1, children: 0, farePence: 6_020, passengerIndex: 0, mandate });
  const adult1 = await post(ISSUE, { ...TRAIN, adults: 1, children: 0, farePence: 6_020, passengerIndex: 1, mandate });
  const child = await post(ISSUE, { ...TRAIN, adults: 0, children: 1, farePence: 3_010, passengerIndex: 2, mandate });

  expect([adult0.status, adult1.status, child.status]).toEqual([200, 200, 200]);
  const utns = [adult0.body.data.eticket.utn, adult1.body.data.eticket.utn, child.body.data.eticket.utn];
  expect(new Set(utns).size).toBe(3);
  expect(adult0.body.data.eticket.rsps3030.pkpassPassJson.boardingPass.auxiliaryFields[0]?.label).toBe("ADULT");
  expect(adult1.body.data.eticket.rsps3030.pkpassPassJson.boardingPass.auxiliaryFields[0]?.label).toBe("ADULT");
  expect(child.body.data.eticket.rsps3030.pkpassPassJson.boardingPass.auxiliaryFields[0]?.label).toBe("CHILD");
  expect(child.body.data.farePence).toBe(3_010);
});

// admits: integration: proves every per-passenger trip emitted by checkout (including uncovered adults under YNG at 08:00 & 10:00, FAM children, and 2TR) sells at its exact unit price and sums to fare.totalPence.
test("every per-passenger trip from checkout sells at its exact unit fare and sums to the party total", async () => {
  const { call, post } = open();
  const base = { date: "2027-01-12", type: "single" } as const;
  const searches: readonly PlannableSearch[] = [
    { ...base, from: "PAD", to: "CDF", time: "08:00", adults: 2, children: 1, railcard: "YNG" },
    { ...base, from: "PAD", to: "CDF", time: "10:00", adults: 2, children: 1, railcard: "YNG" },
    { ...base, from: "PAD", to: "CDF", time: "08:00", adults: 2, children: 1, railcard: "FAM" },
    { ...base, from: "PAD", to: "PNZ", time: "10:00", adults: 3, children: 1, type: "open_return", railcard: "2TR" },
  ];
  for (const search of searches) {
    const { data } = (await call(`/v1/journeys/search?${toApiQuery(search)}`)).body as { data: JourneyResults };
    const train = data.journeys[0]!;
    for (const fare of fareChoices(train, search.type)) {
      const seats = { quiet: false, table: false, window: false, power: false };
      const trips = toPassengerTrips({ search, passengerName: "", seats, signer: "test" }, { train, fare }, "outward");
      const mandate = await sign(`${trips[0]!.from}-${trips[0]!.to}`, { max_uses: trips.length });
      let sumPence = 0;
      const utns = new Set<string>();
      for (const trip of trips) {
        const sold = await post(ISSUE, issueRequest(trip, mandate));
        const shown = [search.time, search.railcard, fare.id, trip.passengerIndex];
        expect([...shown, sold.status, sold.body.data?.farePence]).toEqual([...shown, 200, trip.farePence]);
        sumPence += sold.body.data.farePence;
        utns.add(sold.body.data.eticket.utn);
      }
      expect(utns.size).toBe(trips.length);
      expect(sumPence).toBe(fare.totalPence);
    }
  }
});

// admits: integration: drives the real gateway, journey entrypoint, Mandate verifier, and ledger harness with railcard NEW on PAD->CDF and PAD->SWI to prove splitTicket, groupPricing, and POST /v1/tickets/issue agree and reject undercharged fares with 404 no_such_fare.
test("refuses Network Railcard discounted prices outside London & South East over HTTP and MCP", async () => {
  const { call, post, issueCalls } = open();
  const cases = [
    { from: "PAD", to: "CDF", time: "10:00", departAfter: "10:16", fullPence: 6_020, badPence: 4_005 },
    { from: "PAD", to: "SWI", time: "10:00", departAfter: "10:00", fullPence: 3_670, badPence: 2_440 },
  ] as const;

  for (const c of cases) {
    const search = await call(
      `/v1/journeys/search?from=${c.from}&to=${c.to}&date=2027-01-12&time=${c.time}&limit=1&railcard=NEW`,
    );
    expect(search.status).toBe(200);
    const journey = search.body.data.journeys[0];
    expect(journey.splitTicket).toMatchObject({
      throughPence: c.fullPence,
      splitPence: c.fullPence,
    });
    expect(journey.groupPricing).toMatchObject({
      totalPence: c.fullPence,
      railcardApplied: false,
      railcardExclusion: "outside_railcard_area",
    });

    const mandate = await sign(`${c.from}-${c.to}`);
    const body = {
      from: c.from,
      to: c.to,
      date: "2027-01-12",
      departAfter: c.departAfter,
      railcard: "NEW",
      farePence: c.badPence,
      mandate,
    };
    const http = await post(ISSUE, body);
    const mcp = await post("/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "rail_book_with_mandate", arguments: body },
    });
    expect([`${c.from}->${c.to}`, http.status, http.body.code, mcp.body.result?.structuredContent.error.code]).toEqual([
      `${c.from}->${c.to}`,
      404,
      "no_such_fare",
      "no_such_fare",
    ]);
  }
  expect(issueCalls).toEqual([]);
});

// admits: integration: drives real JourneyEntrypoint and gateway handlers on PAD->EDB (2027-01-12), where splitTicket has no price, across MCP search, app checkout, no-price single sale, and change quote.
test("search, checkout, no-price sale, and change quote work on split-less PAD->EDB", async () => {
  const { post, env } = open();

  const search = await post("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "rail_search_split_tickets", arguments: { from: "PAD", to: "EDB", date: "2027-01-12" } },
  });
  expect(search.status).toBe(200);
  expect(search.body.result?.structuredContent).toMatchObject({
    from: "PAD",
    to: "EDB",
    departureTime: "07:28",
    operatorCode: "GR",
    boardAt: { crs: "KGX" },
    isSplit: false,
    splitStations: [],
    totalPence: 20_480,
    throughPence: 20_480,
    savingsPence: 0,
    legs: [{ from: "PAD", to: "EDB", farePence: 20_480, ticketType: "SOS", tocCode: "GR" }],
  });

  const opened: unknown[] = [];
  const checkout = await Effect.runPromise(
    openCheckout(
      {
        env: { OAUTH_ISSUER: ORIGIN, API_ORIGIN: "https://api.open-gbr.example" },
        clients: {
          darwin: undefined,
          journey: Hera.httpRpcClient(env.JOURNEY, { service: "journey", propagate: true }),
          tis: Hera.rpcClient(env.TIS, { service: "tis" }),
          registry: {
            openCheckout: (input: unknown) => {
              opened.push(input);
              return Effect.succeed({ intentId: "01JGBR0000000000000000000A", expiresAt: NOW + 600 });
            },
          } as never,
        },
      },
      new Request("https://api.open-gbr.example/v1/checkout/intents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "ticket",
          from: "PAD",
          to: "EDB",
          date: "2027-01-12",
          redirectUri: "https://app.example/callback",
        }),
      }),
      { clientId: "01JGBR0000000000000000000C" as never, passenger: "01JGBR0000000000000000000B" as never },
      Effect.void,
    ),
  );
  expect(checkout.maxPence).toBe(pence(20_480));
  expect(opened).toMatchObject([
    {
      maxPence: 20_480,
      order: {
        kind: "ticket",
        from: "PAD",
        to: "EDB",
        departs: "07:28",
        ticketBand: "anytime",
        legs: [{ from: "PAD", to: "EDB", farePence: 20_480, ticketType: "SOS", tocCode: "GR" }],
      },
    },
  ]);

  const issued = await post(ISSUE, { from: "PAD", to: "EDB", date: "2027-01-12", mandate: await sign("PAD-EDB") });
  expect([issued.status, issued.body.data?.farePence]).toEqual([200, 20_480]);
  expect(issued.body.data?.legs).toMatchObject([
    { from: "PAD", to: "EDB", farePence: 20_480, ticketType: "SOS", tocCode: "GR" },
  ]);

  try {
    setSystemTime(new Date("2027-01-10T09:00:00Z"));
    const quote = await post("/v1/tickets/change/quote", {
      barcode233: issued.body.data.eticket.barcode233,
      date: "2027-01-12",
      departs: "07:55",
      ticketCode: "SOS",
    });
    expect(quote.status).toBe(200);
    expect(quote.body.data).toMatchObject({ newFarePence: 20_480 });
  } finally {
    setSystemTime();
  }
});

// admits: integration: crosses JourneyEntrypoint, booking.ts, TisEntrypoint.issue, TisLedger.ticketRecord, and RSPS3001 barcode verification to prove omitted ticketCode/travelClass persist resolved FOS/first and departAfter without farePence selects the first train.
test("records resolved FOS/first on unannotated first-class issue and honours departAfter as the first train without farePence", async () => {
  const { post, env } = open();

  const firstClass = await post(ISSUE, {
    from: "PAD",
    to: "PNZ",
    farePence: 30_380,
    mandate: await sign("PAD-PNZ"),
  });
  expect(firstClass.status).toBe(200);
  const firstBarcode: string = firstClass.body.data.eticket.barcode233;
  const firstRecord = await env.TIS.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, firstBarcode);
  expect(firstRecord.ok && firstRecord.value).toMatchObject({
    ticketCode: "FOS",
    travelClass: "first",
  });
  const firstDecoded = await env.TIS.verifyEticket(firstBarcode);
  expect(firstDecoded.ok && firstDecoded.value.payload).toMatchObject({
    travelClass: "first",
    fareTicketType: "FOS",
    lennonTicketType: "FOS",
  });

  // With departAfter and no farePence, findFare selects the first train from 08:00 (08:18 split at £129.10).
  const firstFromEight = await post(ISSUE, {
    from: "PAD",
    to: "CDF",
    date: "2027-01-12",
    departAfter: "08:00",
    mandate: await sign("PAD-CDF"),
  });
  expect(firstFromEight.status).toBe(200);
  expect(firstFromEight.body.data.farePence).toBe(12_910);
  expect(firstFromEight.body.data.legs).toHaveLength(2);
  const peakRecord = await env.TIS.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, firstFromEight.body.data.eticket.barcode233);
  expect(peakRecord.ok && peakRecord.value).toMatchObject({
    departureTime: "08:18",
    travelClass: "standard",
  });

  // Omitting both departAfter and farePence still picks the cheapest of the day's first few (10:16 at £60.20).
  const cheapest = await post(ISSUE, {
    from: "PAD",
    to: "CDF",
    date: "2027-01-12",
    mandate: await sign("PAD-CDF"),
  });
  expect(cheapest.status).toBe(200);
  expect(cheapest.body.data.farePence).toBe(6_020);
  const cheapestRecord = await env.TIS.ticketRecord(OPEN_GBR_DEFAULT_ORG_ID, cheapest.body.data.eticket.barcode233);
  expect(cheapestRecord.ok && cheapestRecord.value).toMatchObject({
    departureTime: "10:16",
    ticketCode: "SSS",
    travelClass: "standard",
  });
});
