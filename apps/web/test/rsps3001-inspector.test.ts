import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  inspectRsps3030Pkpass,
  RSPS3001_BARCODE_LENGTH,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  verifyAztecSymbolIntegrity,
  type Pence,
} from "@open-gbr/rail-core";
import {
  generateSpecimenPdf,
  generateSpecimenPkpass,
  inspectSpecimenTicket,
  type WebSpecimenTicketInput,
} from "../src/lib/eticket.ts";

const SAMPLE_INPUT: WebSpecimenTicketInput = {
  sequence9: "PADCDF001",
  originNlc: "1072",
  destinationNlc: "3899",
  originCrs: "PAD",
  destinationCrs: "CDF",
  originName: "London Paddington",
  destinationName: "Cardiff Central",
  ticketTypeCode: "SDS",
  ticketTypeName: "Anytime Day Single",
  travelClass: "standard",
  couponType: "outward",
  farePence: 11200 as Pence,
  validFromDate: "2027-01-12",
  departureTime: "09:18",
  restrictionCode: "YV",
};

describe("Real @open-gbr/rail-core RSPS3001 Aztec & RSPS3030 Specimen Fulfilment", () => {
  // admits: integration: proves apps/web delegates end-to-end RSA-1024 signing, SHA-256 sealing, ISO/IEC 24778 Full Aztec SVG rendering, PDF 1.4 vector generation, and .pkpass ZIP assembly directly to @open-gbr/rail-core.
  test("encodes, verifies, renders ISO/IEC 24778 Aztec SVG, and builds valid RSPS3030 PDF & .pkpass via @open-gbr/rail-core", async () => {
    const first = await inspectSpecimenTicket(SAMPLE_INPUT, "none");
    const second = await inspectSpecimenTicket(SAMPLE_INPUT, "none");

    expect(first.valid).toBe(true);
    expect(first.rejectionCode).toBeNull();
    expect(first.utn).toBe("ZZPADCDF001");
    expect(first.ubi).toBe("ZZPADCDF001O");
    expect(first.issuingSystemId).toBe(TEST_ISSUING_SYSTEM_ID);
    expect(first.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(first.barcode.length).toBe(RSPS3001_BARCODE_LENGTH);
    expect(first.barcode).toBe(second.barcode);
    expect(first.aztecSvg).not.toBeNull();
    expect(first.aztecSvg!).toContain("TEST / UNACCREDITED ISSUER");
    expect(first.aztecSvg!).toContain("#FC3AE5");
    expect(first.aztecIntegrityValid).toBe(true);

    // Pixel-level Reed-Solomon verification of the ISO/IEC 24778 Aztec matrix
    const pixelCheck = verifyAztecSymbolIntegrity(first.aztecSymbol);
    expect(pixelCheck.valid).toBe(true);
    expect(pixelCheck.decodedText).toBe(first.barcode);

    const fareRow = first.fields.find((f) => f.bitRange === "390..511");
    expect(fareRow?.decoded).toContain("£112.00");
    expect(fareRow?.decoded).toContain("11200p");

    // Downloadable RSPS3030 PDF 1.4 specimen
    const pdf = await generateSpecimenPdf(SAMPLE_INPUT);
    const pdfText = new TextDecoder().decode(pdf.bytes);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText).toContain("ZZPADCDF001");
    expect(pdfText).toContain("SPECIMEN");
    expect(pdfText).toContain("TEST / UNACCREDITED ISSUER");
    expect(pdf.byteLength).toBeGreaterThan(5_000);

    // Downloadable Apple Wallet .pkpass ZIP specimen verified with CRC-32 + SHA-1 manifest
    const pkpass = await generateSpecimenPkpass(SAMPLE_INPUT);
    const inspected = await Effect.runPromise(inspectRsps3030Pkpass(pkpass.bytes));
    expect(inspected.crcValid).toBe(true);
    expect(inspected.manifestValid).toBe(true);
    expect(inspected.passJson.barcode.format).toBe("PKBarcodeFormatAztec");
    expect(inspected.passJson.barcode.message).toBe(first.barcode);
    expect(inspected.passJson.organizationName).toContain("TEST / UNACCREDITED ISSUER");
  });

  // admits: algorithmic: verifies fail-closed barrier rejection on real Base26 ciphertext tamper, forged live TOC GW issuer, and header UTN mutation.
  test("fails closed on Base26 payload tamper, forged live TOC GW issuer, and header UTN mutation", async () => {
    const base26Tampered = await inspectSpecimenTicket(SAMPLE_INPUT, "mutate-base26");
    expect(base26Tampered.valid).toBe(false);
    expect(base26Tampered.rejectionCode).toBe("invalid_signature");
    expect(base26Tampered.aztecSvg).toBeNull();

    const forgedToc = await inspectSpecimenTicket(SAMPLE_INPUT, "forge-live-toc");
    expect(forgedToc.valid).toBe(false);
    expect(forgedToc.rejectionCode).toBe("live_toc_impersonation_forbidden");
    expect(forgedToc.issuingSystemId).toBe("GW");

    const headerUtnTampered = await inspectSpecimenTicket(SAMPLE_INPUT, "mutate-header-utn");
    expect(headerUtnTampered.valid).toBe(false);
    expect(headerUtnTampered.rejectionCode).toBe("header_payload_mismatch");
  });
});
