import { describe, expect, test } from "bun:test";
import {
  buildTestRsps3001Header,
  calculateDelayRepay,
  findCheapestSplit,
  formatGbp,
  type Pence,
} from "../src/index.ts";

describe("rail-core", () => {
  // admits: pins Condition 19 split-ticketing DP savings across ordered calling points without floating-point drift.
  test("finds cheaper split itinerary across calling points (PAD -> BRI -> CDF)", () => {
    const result = findCheapestSplit(
      ["PAD", "RDG", "SWI", "BPW", "CDF"],
      [
        { from: "PAD", to: "CDF", farePence: 9250 as Pence, ticketType: "SVR" },
        { from: "PAD", to: "SWI", farePence: 3100 as Pence, ticketType: "ADV" },
        { from: "SWI", to: "CDF", farePence: 2450 as Pence, ticketType: "ADV" },
      ],
    );
    expect(result).not.toBeNull();
    expect(result!.legs).toHaveLength(2);
    expect(result!.totalPence).toBe(5550 as Pence);
    expect(result!.savingsPence).toBe(3700 as Pence);
    expect(formatGbp(result!.savingsPence)).toBe("£37.00");
  });

  // admits: verifies exact passenger-favouring integer rounding across all UK Delay Repay 15 bands.
  test("computes exact integer-pence Delay Repay across 15/30/60/120 min bands", () => {
    const fare = 4101 as Pence;
    expect(calculateDelayRepay({ delayMinutes: 14, singleLegPence: fare, isReturnTicket: false, scheme: "dr15" }).eligible).toBe(false);
    expect(calculateDelayRepay({ delayMinutes: 15, singleLegPence: fare, isReturnTicket: false, scheme: "dr15" }).refundPence).toBe(1026 as Pence);
    expect(calculateDelayRepay({ delayMinutes: 30, singleLegPence: fare, isReturnTicket: false, scheme: "dr15" }).refundPence).toBe(2051 as Pence);
    expect(calculateDelayRepay({ delayMinutes: 60, singleLegPence: fare, isReturnTicket: false, scheme: "dr15" }).refundPence).toBe(4101 as Pence);
    expect(calculateDelayRepay({ delayMinutes: 120, singleLegPence: fare, isReturnTicket: true, scheme: "dr15" }).refundPence).toBe(8202 as Pence);
  });

  // admits: prevents unaccredited test barcodes from emitting any live TOC IssuingSystemID or dropping the watermark.
  test("builds watermarked RSPS3001 Type 06 test header", () => {
    const hdr = buildTestRsps3001Header({ sequence9: "ab12cd349", couponType: "outward" });
    expect(hdr.barcodeType).toBe("06");
    expect(hdr.utn).toBe("ZZAB12CD349");
    expect(hdr.unaccreditedTestWatermark).toBe("TEST / UNACCREDITED ISSUER");
  });
});
