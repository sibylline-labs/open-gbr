import { describe, expect, test } from "bun:test";
import type { Pence } from "@open-gbr/rail-core";
import { encodeAndInspectRsps3001, type Rsps3001TicketInput } from "../src/lib/rsps3001-inspector.ts";

const SAMPLE_INPUT: Rsps3001TicketInput = {
  sequence9: "CDF2PAD01",
  originNlc: "3899",
  destinationNlc: "3087",
  originCrs: "CDF",
  destinationCrs: "PAD",
  travelClass: "standard",
  couponType: "outward",
  farePence: 5260 as Pence,
  validDaysSinceEpoch: 10955,
};

describe("RSPS3001 Type 06 Aztec Inspector", () => {
  // admits: algorithmic: verifies bit-packing round-trip, integer-pence fare decoding, ZZ test watermark, and deterministic 27x27 bullseye matrix.
  test("packs and decodes RSPS3001 Type 06 payload with ZZ watermark and deterministic Aztec matrix", () => {
    const first = encodeAndInspectRsps3001(SAMPLE_INPUT);
    const second = encodeAndInspectRsps3001(SAMPLE_INPUT);

    expect(first.valid).toBe(true);
    expect(first.rejectionReasons).toHaveLength(0);
    expect(first.utn).toBe("ZZCDF2PAD01");
    expect(first.issuingSystemId).toBe("ZZ");
    expect(first.watermark).toBe("TEST / UNACCREDITED ISSUER");
    expect(first.payloadHex).toBe(second.payloadHex);
    expect(first.macHex).toBe(second.macHex);
    expect(first.matrixSize).toBe(27);
    expect(first.matrix).toHaveLength(27);
    // Concentric Aztec bullseye center cell must be dark
    expect(first.matrix[13]?.[13]).toBe(true);
    expect(first.matrix[12]?.[12]).toBe(false);
    expect(first.matrix[11]?.[11]).toBe(true);

    const fareRow = first.fields.find((f) => f.field === "Fare (Minted<Pence>)");
    expect(fareRow?.decoded).toContain("£52.60");
    expect(fareRow?.decoded).toContain("5260p");
  });

  // admits: algorithmic: verifies barrier verifier fails closed when class bits, live TOC issuer ID, or destination NLC are tampered after signing.
  test("rejects forged live TOC IssuingSystemID, Standard-to-First escalation, and destination tampering", () => {
    const escalated = encodeAndInspectRsps3001(SAMPLE_INPUT, { escalateClassToFirst: true });
    expect(escalated.valid).toBe(false);
    expect(escalated.rejectionReasons.some((r) => r.includes("rsps3001_mac_mismatch"))).toBe(true);
    expect(escalated.fields.some((f) => f.field === "Travel Class" && f.tampered)).toBe(true);

    const forgedToc = encodeAndInspectRsps3001(SAMPLE_INPUT, { forgeLiveTocIssuer: "GW" });
    expect(forgedToc.valid).toBe(false);
    expect(forgedToc.rejectionReasons.some((r) => r.includes("rsps3001_live_toc_impersonation"))).toBe(true);
    expect(forgedToc.rejectionReasons.some((r) => r.includes("rsps3001_watermark_stripped"))).toBe(true);

    const destMutated = encodeAndInspectRsps3001(SAMPLE_INPUT, { mutateDestinationNlc: "9328" });
    expect(destMutated.valid).toBe(false);
    expect(destMutated.fields.some((f) => f.field === "Destination NLC" && f.tampered)).toBe(true);
  });
});
