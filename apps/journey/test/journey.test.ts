import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { HeraRpcResult, HttpRpcReply } from "@sibylline-labs/hera";

// Loaded after the preload has registered its `cloudflare:workers` stub.
const { JourneyEntrypoint } = await import("../src/index.ts");

/** Calls the Worker the way the gateway does: over its service-binding entrypoint. */
async function get(path: string) {
  const entrypoint = Reflect.construct(JourneyEntrypoint, [{}, {}]) as InstanceType<
    typeof JourneyEntrypoint
  >;
  const result: HeraRpcResult<HttpRpcReply> = await entrypoint.handle({
    url: `https://journey.test${path}`,
    method: "GET",
    headers: [],
    body: null,
  });
  if (!result.ok) throw new Error("the entrypoint refused the call");
  const { status, headers, body } = result.value;
  return new Response(body, { status, headers: headers.map(([name, value]) => [name, value]) });
}

describe("journey worker", () => {
  // admits: integration: feed text to HTTP body crosses the parsers, dataset, planner, fares, split-ticket optimizer and routes.
  test("answers a search with a two-train itinerary, integer-pence fares and £0-fee split discovery", async () => {
    const response = await get("/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&departAfter=08:00");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      from: { crs: "KGX", name: "LONDON KINGS CROSS" },
      journeys: [
        {
          departure: { time: "08:30", dayOffset: 0 },
          arrival: { time: "11:11", dayOffset: 0 },
          durationMinutes: 161,
          changes: 1,
          legs: [
            { toc: "GR", to: { crs: "YRK" }, arrival: { time: "10:16" } },
            { toc: "XC", from: { crs: "YRK" }, departure: { time: "10:26" } },
          ],
          splitTicket: {
            throughPence: 19990,
            splitPence: 19390,
            savingsPence: 600,
            bookingFeePence: 0,
            isSplit: true,
            splitStations: ["YRK"],
          },
        },
      ],
      fares: [
        { amountPence: 9190, display: "£91.90", restriction: { code: "9D" } },
        { amountPence: 19990, display: "£199.90", restriction: null },
        { amountPence: 31680 },
      ],
    });
  });

  // admits: integration: verifies Condition 19 non-stop exclusion and £0-fee split savings across stopping vs express ECML trains.
  test("returns Condition 19 split savings only when the train calls at the split station", async () => {
    const response = await get("/v1/journeys/search?from=KGX&to=EDB&date=2027-01-12&departAfter=08:00&limit=2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      journeys: Array<{
        departure: { time: string };
        splitTicket: {
          throughPence: number;
          splitPence: number;
          savingsPence: number;
          bookingFeePence: number;
          isSplit: boolean;
          splitStations: string[];
        };
      }>;
    };
    expect(body.journeys).toHaveLength(2);
    // 08:03 stops at PBO -> splits at PBO saving £12.80 with £0 booking fee.
    expect(body.journeys[0]).toMatchObject({
      departure: { time: "08:03" },
      splitTicket: {
        throughPence: 20480,
        splitPence: 19200,
        savingsPence: 1280,
        bookingFeePence: 0,
        isSplit: true,
        splitStations: ["PBO"],
      },
    });
    // 08:30 passes PBO non-stop -> Condition 19 forbids splitting at PBO.
    expect(body.journeys[1]).toMatchObject({
      departure: { time: "08:30" },
      splitTicket: {
        throughPence: 20480,
        splitPence: 20480,
        savingsPence: 0,
        bookingFeePence: 0,
        isSplit: false,
        splitStations: [],
      },
    });
  });

  // admits: integration: verifies 16-25 Railcard discount and £12 morning minimum + Jul/Aug exemption over /v1/fares and /v1/journeys/search.
  test("applies Railcard discounts with £12 morning minimum and July/August exemption on routes", async () => {
    // January 08:30 departure on £15.40 CDF->BPW SDS: 33.4% off = 1025p -> clamped to £12.00 (1200p).
    const janMorning = await get(
      "/v1/fares?from=CDF&to=BPW&date=2027-01-12&railcard=16-25&departAt=08:30",
    );
    expect(janMorning.status).toBe(200);
    const janBody = (await janMorning.json()) as {
      fares: Array<{
        ticket: { code: string };
        amountPence: number;
        railcard: { minimumFareApplied: boolean; julyAugustExempt: boolean };
      }>;
    };
    const janSds = janBody.fares.find((f) => f.ticket.code === "SDS");
    expect(janSds).toMatchObject({
      amountPence: 1200,
      railcard: { minimumFareApplied: true, julyAugustExempt: false },
    });

    // July 08:30 departure on the same £15.40 fare: July/August exemption lifts £12 minimum -> 1025p!
    const julMorning = await get(
      "/v1/fares?from=CDF&to=BPW&date=2027-07-13&railcard=YNG&departAt=08:30",
    );
    expect(julMorning.status).toBe(200);
    const julBody = (await julMorning.json()) as {
      fares: Array<{
        ticket: { code: string };
        amountPence: number;
        railcard: { minimumFareApplied: boolean; julyAugustExempt: boolean };
      }>;
    };
    const julSds = julBody.fares.find((f) => f.ticket.code === "SDS");
    expect(julSds).toMatchObject({
      amountPence: 1025,
      railcard: { minimumFareApplied: false, julyAugustExempt: true },
    });
  });

  // admits: integration: refusals must be problem+json from the route layer, not a 200 with no journeys.
  test.each([
    ["/v1/journeys/search?from=KGX&to=ZZZ&date=2027-01-12", 404],
    ["/v1/journeys/search?from=KGX&to=DHM&date=2027-02-30", 400],
    ["/v1/fares?from=KGX&to=DHM&date=2027-01-12&railcard=BAD", 400],
    ["/v1/fares?from=KGX&to=DHM&date=2027-01-12&unknown=1", 400],
  ])("refuses %s", async (path, status) => {
    const response = await get(path);
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
  });
});
