import { describe, expect, test } from "bun:test";
import { HeraDst } from "@sibylline-labs/hera/testing/dst";
import { makeRars2QuotaDstSuite } from "../src/index.ts";

describe("rail-twins DST", () => {
  // admits: proves RARS2 seat quota twin never oversells or leaks holds across 250 fault-injected schedules.
  test("rars2 seat quota never oversells under crashes, duplicates and retries (250 seeds)", () => {
    const report = HeraDst.run(makeRars2QuotaDstSuite(8), {
      seeds: { start: 1, count: 250 },
    });
    HeraDst.assertPassed(report);
    expect(report.status).toBe("pass");
    expect(report.seedsRun).toBe(250);
  });
});
