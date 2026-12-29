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
  // admits: integration: feed text to HTTP body crosses the parsers, dataset, planner, fares and routes.
  test("answers a search with a two-train itinerary and integer-pence fares", async () => {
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
        },
      ],
      fares: [
        { amountPence: 9190, display: "£91.90", restriction: { code: "9D" } },
        { amountPence: 19990, display: "£199.90", restriction: null },
        { amountPence: 31680 },
      ],
    });
  });

  // admits: integration: refusals must be problem+json from the route layer, not a 200 with no journeys.
  test.each([
    ["/v1/journeys/search?from=KGX&to=ZZZ&date=2027-01-12", 404],
    ["/v1/journeys/search?from=KGX&to=DHM&date=2027-02-30", 400],
    ["/v1/fares?from=KGX&to=DHM&date=2027-01-12&railcard=YNG", 400],
  ])("refuses %s", async (path, status) => {
    const response = await get(path);
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
  });
});
