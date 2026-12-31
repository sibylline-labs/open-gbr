import { expect, test } from "bun:test";
import type { TicketOption } from "@open-gbr/rail-core";
import { advanceNeedsQuota, type Train } from "../src/lib/journeys.ts";

const train = (...options: readonly Pick<TicketOption, "band" | "travelClass" | "kind">[]) =>
  ({ ticketOptions: options }) as unknown as Train;

// admits: algorithmic: the same empty cell means "ask RARS2" or "never sold here" depending on trip, class and what else was returned.
test("an absent Advance needs quota access only where the train sells singles in that class", () => {
  const walkUp = train({ band: "anytime", travelClass: "standard", kind: "single" }, { band: "anytime", travelClass: "first", kind: "return" });
  expect(advanceNeedsQuota(walkUp, "single", "standard")).toBe(true);
  expect(advanceNeedsQuota(walkUp, "return", "standard")).toBe(true);
  expect(advanceNeedsQuota(walkUp, "open_return", "standard")).toBe(false);
  expect(advanceNeedsQuota(walkUp, "single", "first")).toBe(false);
  // Returned but barred on this train, so quota is not what is missing.
  const barred = train({ band: "anytime", travelClass: "standard", kind: "single" }, { band: "advance", travelClass: "standard", kind: "single" });
  expect(advanceNeedsQuota(barred, "single", "standard")).toBe(false);
});
