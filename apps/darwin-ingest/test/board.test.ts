import { describe, expect, test } from "bun:test";
import { toDelayEvents, toDepartureBoard } from "../src/board.ts";
import type { LdbwsBoard, LdbwsService } from "../src/ldbws.ts";

const service = (over: Partial<LdbwsService>): LdbwsService => ({
  serviceID: "svc1",
  std: "23:50",
  etd: "On time",
  ...over,
});
const call = (crs: string, st: string, et: string) => ({ crs, st, et });
const board = (services: ReadonlyArray<LdbwsService>, generatedAt = "2026-12-31T23:40:00.0000000+00:00"): LdbwsBoard => ({
  generatedAt,
  locationName: "London Paddington",
  crs: "PAD",
  trainServices: services,
});
const only = (raw: LdbwsService, to?: string) => toDepartureBoard(board([raw]), "live", to).services[0]!;
const id = (etd: string, generatedAt: string) =>
  toDelayEvents(toDepartureBoard(board([service({ etd })], generatedAt), "live"))[0]?.eventId;

describe("departure board", () => {
  // admits: algorithmic: clock text wraps at midnight and carries Darwin's uncertainty mark, which no type can see.
  test("measures delay across midnight, and never reports an early train as late", () => {
    expect(only(service({ etd: "00:10*" })).delay).toEqual({ minutes: 20, basis: "departure" });
    expect(only(service({ std: "00:05", etd: "23:59" })).delay).toEqual({ minutes: 0, basis: "departure" });
  });

  // admits: algorithmic: the arrival delay at the passenger's own stop decides compensation, including on a divided portion.
  test("prefers the arrival delay at the requested station, then the through train's last stop", () => {
    const raw = service({
      etd: "23:55",
      subsequentCallingPoints: [
        { callingPoint: [call("RDG", "00:15", "00:45"), call("SWA", "03:00", "04:00")] },
        { callingPoint: [call("RDG", "00:15", "00:45"), call("CMN", "04:00", "06:00")] },
      ],
    });
    expect(only(raw).delay).toEqual({ minutes: 60, basis: "arrival" });
    expect(only(raw, "RDG").delay).toEqual({ minutes: 30, basis: "arrival" });
    expect(only(raw, "CMN").delay).toEqual({ minutes: 120, basis: "arrival" });
  });

  // admits: algorithmic: treating "no estimate" or a cancellation as zero delay would tell a passenger they are owed nothing.
  test("leaves the delay unknown when Darwin has no estimate or the stop is cancelled", () => {
    expect(only(service({ etd: "Delayed" }))).toMatchObject({ cancelled: false, delay: null });
    const skipped = service({
      etd: "00:30",
      subsequentCallingPoints: [{ callingPoint: [{ ...call("RDG", "00:15", "Cancelled"), isCancelled: true }] }],
    });
    expect(only(skipped, "RDG")).toMatchObject({ cancelled: true, delay: null });
  });

  // admits: algorithmic: repeated polls must reuse an event id within a band, change it on escalation, and date it by departure.
  test("keeps an event id stable within a band and across midnight", () => {
    const before = id("00:07", "2026-12-31T23:40:00.0000000+00:00");
    expect(before).toBe("live/2026-12-31/PAD/svc1/15");
    expect(id("00:15", "2027-01-01T00:05:00.0000000+00:00")).toBe(before);
    expect(id("00:20", "2027-01-01T00:05:00.0000000+00:00")).toBe("live/2026-12-31/PAD/svc1/30");
    expect(id("00:04", "2026-12-31T23:40:00.0000000+00:00")).toBeUndefined();
  });
});
