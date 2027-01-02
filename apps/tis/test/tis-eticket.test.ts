import "@sibylline-labs/hera/testing/bun-preload";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Effect } from "effect";
import {
  forgeHeaderLiveTocIssuer,
  inspectRsps3030Pkpass,
  RSPS3001_BARCODE_LENGTH,
  RspTestSigner,
  tamperBase26PayloadChar,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  verifyAztecSymbolIntegrity,
  pence,
} from "../../../packages/rail-core/src/index.ts";
import { createRailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import {
  fulfilIssuedEticket,
  makeTestSignerTisPortsLayer,
  verifyEticketBarcode,
} from "../src/eticket.ts";
import type { TisEnv, VerifiedSpendMandate } from "../src/tis-ledger.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { TisLedger } = await import("../src/index.ts");

function makeMandate(overrides?: Partial<VerifiedSpendMandate>): VerifiedSpendMandate {
  return {
    mandateId: "mnd_eticket_01",
    maxPence: 25_000,
    allowedOriginCrs: "PAD",
    allowedDestinationCrs: "CDF",
    ...overrides,
  };
}

describe("apps/tis RSPS3001 Type 06 & RSPS3030 eTicket fulfilment", () => {
  // admits: integration: issues a real ticket through SQLite TisLedger DO using RspTestSigner-backed RspSigningPort, fulfils identically across watermarked Aztec SVG, RSPS3030 PDF 1.4, and Apple Wallet .pkpass ZIP, and proves verifyEticketBarcode rejects tampered payloads and forged live TOC issuers.
  test("tis_ledger_issue_and_fulfil_eticket_end_to_end", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 10 });
    const signer = await Effect.runPromise(RspTestSigner.createEphemeral("zz-tis-test-01"));
    const portsLayer = makeTestSignerTisPortsLayer(twins, signer);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    const issued = await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-eticket-pad-cdf-01",
          sequence9: "C8F23B8HG",
          couponType: "outward",
          validDate: "2026-12-29",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "SWI",
              farePence: 3100,
              ticketType: "ADV",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
            {
              originCrs: "SWI",
              destinationCrs: "CDF",
              farePence: 2450,
              ticketType: "ADV",
              tocShares: [
                { tocCode: "GW", weight: 2 },
                { tocCode: "AW", weight: 1 },
              ],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );

    // Issued barcode MUST be a byte-accurate 233-char RSPS3001 Type 06 string under ZZ
    expect(issued.utn).toBe("ZZC8F23B8HG");
    expect(issued.barcode.issuingSystemId).toBe("ZZ");
    expect(issued.barcode.payload).toHaveLength(RSPS3001_BARCODE_LENGTH);
    expect(issued.barcode.payload.startsWith("06C8F23B8HG00ZZ")).toBe(true);
    expect(issued.barcode.signatureHex).toHaveLength(256); // 128-byte RSA-1024 block

    // Fulfil single sealed 233-char barcode across Aztec SVG, RSPS3030 PDF & .pkpass
    const bundle = await Effect.runPromise(
      fulfilIssuedEticket({
        barcode233: issued.barcode.payload,
        originCrs: "PAD",
        destinationCrs: "CDF",
        ticketTypeCode: "SVR",
        ticketTypeName: "Off-Peak Single (Split)",
        routeDescription: "Any Permitted (00000)",
        departureTime: "09:45",
        itineraryLegs: [
          {
            departureTime: "09:45",
            tocName: "Great Western Railway",
            fromName: "London Paddington",
            toName: "Cardiff Central",
            coach: "C",
            seat: "22A",
          },
        ],
        verifier: signer,
      }),
    );

    expect(bundle.utn).toBe("ZZC8F23B8HG");
    expect(bundle.barcode233).toBe(issued.barcode.payload);
    expect(bundle.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(bundle.decoded.payload.originNlc).toBe("1072");
    expect(bundle.decoded.payload.destinationNlc).toBe("3087");
    expect(bundle.decoded.payload.purchaseDetails?.purchasePricePence).toBe(pence(5550));

    // 1. Aztec SVG carries prominent watermark and pixel-verifiable ISO/IEC 24778 symbol
    expect(bundle.aztecSvg.svg).toContain(TEST_UNACCREDITED_WATERMARK_BANNER);
    const aztecCheck = verifyAztecSymbolIntegrity(bundle.aztecSvg.symbol);
    expect(aztecCheck.valid).toBe(true);
    expect(aztecCheck.decodedText).toBe(issued.barcode.payload);

    // 2. RSPS3030 PDF 1.4 carries watermark, SPECIMEN, UTN, £55.50 fare, and seat reservation
    const pdfText = new TextDecoder().decode(bundle.pdf.bytes);
    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText).toContain("SPECIMEN");
    expect(pdfText).toContain("TEST / UNACCREDITED ISSUER");
    expect(pdfText).toContain("ZZC8F23B8HG");
    expect(pdfText).toContain("55.50");
    expect(pdfText).toContain("Coach C Seat 22A");

    // 3. Apple Wallet .pkpass ZIP passes CRC-32 + SHA-1 manifest + exact same 233-char barcode (RSPS3001 §3.7.2)
    const pkpassCheck = await Effect.runPromise(inspectRsps3030Pkpass(bundle.pkpass.bytes));
    expect(pkpassCheck.crcValid).toBe(true);
    expect(pkpassCheck.manifestValid).toBe(true);
    expect(pkpassCheck.passJson.barcode.message).toBe(issued.barcode.payload);
    expect(pkpassCheck.passJson.barcode.altText).toBe("ZZC8F23B8HG");

    // 4. Direct verification passes on clean barcode and fails closed on tampered or forged TOC issuer
    const verified = await Effect.runPromise(
      verifyEticketBarcode({ barcode233: issued.barcode.payload, verifier: signer }),
    );
    expect(verified.utn).toBe("ZZC8F23B8HG");

    const tamperErr = await Effect.runPromise(
      Effect.flip(
        verifyEticketBarcode({
          barcode233: tamperBase26PayloadChar(issued.barcode.payload, 17),
          verifier: signer,
        }),
      ),
    );
    expect(tamperErr.reasonCode).toBe("invalid_signature");

    const forgedTocErr = await Effect.runPromise(
      Effect.flip(
        fulfilIssuedEticket({
          barcode233: forgeHeaderLiveTocIssuer(issued.barcode.payload, "GW"),
          originCrs: "PAD",
          destinationCrs: "CDF",
          verifier: signer,
        }),
      ),
    );
    expect(forgedTocErr.reasonCode).toBe("live_toc_impersonation_forbidden");
    expect(bundle.decoded.payload.hasDiscountCardNumber).toBe(false);
    expect(bundle.decoded.payload.discountStatusCode).toBe(0);
    expect(bundle.decoded.payload.purchaseDetails?.discounted).toBe(false);
  });

  // admits: integration: a ticket issued with a Railcard must encode discount status and flags in the signed RSPS3001 barcode, and unknown railcards must fail closed.
  test("tis_ledger_encodes_railcard_discount_and_rejects_unknown_railcard", async () => {
    const twins = createRailTwinSuite({ defaultRars2Capacity: 10 });
    const signer = await Effect.runPromise(RspTestSigner.createEphemeral("zz-tis-test-02"));
    const portsLayer = makeTestSignerTisPortsLayer(twins, signer);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    const issued = await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-eticket-railcard-01",
          sequence9: "D1F23B8HG",
          couponType: "single",
          validDate: "2026-12-29",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          party: { adults: 2, children: 1, railcard: "YNG" },
          seatReservation: { holdId: "hold-rc-01", trainKey: "GW:2026-12-29:09:45:PAD-CDF", seats: 3 },
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "CDF",
              farePence: 4000,
              ticketType: "SVR",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );

    const decoded = await Effect.runPromise(
      verifyEticketBarcode({ barcode233: issued.barcode.payload, verifier: signer }),
    );
    expect(decoded.payload.hasDiscountCardNumber).toBe(true);
    expect(decoded.payload.discountStatusCode).toBe(40);
    expect(decoded.payload.purchaseDetails?.discounted).toBe(true);
    expect(twins.rars2.allocatedSeats("GW:2026-12-29:09:45:PAD-CDF")).toBe(3);

    await expect(
      harness.instance.issueTicket(
        {
          quote: {
            reconcileKey: "rk-eticket-railcard-bad",
            sequence9: "E2F23B8HG",
            couponType: "single",
            validDate: "2026-12-29",
            fulfilmentMethod: "eticket",
            retailerId: "open-gbr-ref",
            isReturnTicket: false,
            delayRepayScheme: "dr15",
            party: { adults: 1, children: 0, railcard: "INVALID" },
            legs: [
              {
                originCrs: "PAD",
                destinationCrs: "CDF",
                farePence: 4000,
                ticketType: "SVR",
                tocShares: [{ tocCode: "GW", weight: 1 }],
              },
            ],
          },
          mandate: makeMandate({ maxPence: 10_000 }),
        },
        portsLayer,
      ),
    ).rejects.toThrow();
  });

  afterEach(() => void setSystemTime());

  // admits: integration: exercises real TisLedger SQLite DO, RspTestSigner RSA-1024 Type 06 encoding, PDF 1.4, and .pkpass round-trip across child passengerType, real Europe/London purchase date, and dual OUT/RET open-return barcodes sharing one UTN.
  test("tis_ledger_encodes_real_purchase_date_child_passenger_and_dual_return_barcodes", async () => {
    setSystemTime(new Date("2027-01-02T14:25:00Z"));
    const twins = createRailTwinSuite({ defaultRars2Capacity: 10 });
    const signer = await Effect.runPromise(RspTestSigner.createEphemeral("zz-tis-test-03"));
    const portsLayer = makeTestSignerTisPortsLayer(twins, signer);
    const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
      orgId: HeraTest.SAMPLE_IDS.orgId,
      env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
    });

    const issued = await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-eticket-child-return-01",
          sequence9: "K7M89P2QR",
          couponType: "return",
          validDate: "2027-01-12",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: true,
          delayRepayScheme: "dr15",
          ticketCode: "SVR",
          party: { adults: 0, children: 1, railcard: null },
          seatReservation: { holdId: "hold-child-ret-01", trainKey: "GW:2027-01-12:10:16:PAD-CDF", seats: 1 },
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "CDF",
              farePence: 6855,
              ticketType: "SVR",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );

    expect(issued.utn).toBe("ZZK7M89P2QR");
    expect(issued.returnBarcode).toBeDefined();

    // Idempotent replay restores BOTH outward and return barcodes from SQLite.
    const replayed = await harness.instance.issueTicket(
      {
        quote: {
          reconcileKey: "rk-eticket-child-return-01",
          sequence9: "K7M89P2QR",
          couponType: "return",
          validDate: "2027-01-12",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-ref",
          isReturnTicket: true,
          delayRepayScheme: "dr15",
          ticketCode: "SVR",
          party: { adults: 0, children: 1, railcard: null },
          seatReservation: { holdId: "hold-child-ret-01", trainKey: "GW:2027-01-12:10:16:PAD-CDF", seats: 1 },
          legs: [
            {
              originCrs: "PAD",
              destinationCrs: "CDF",
              farePence: 6855,
              ticketType: "SVR",
              tocShares: [{ tocCode: "GW", weight: 1 }],
            },
          ],
        },
        mandate: makeMandate({ maxPence: 10_000 }),
      },
      portsLayer,
    );
    expect(replayed.returnBarcode?.payload).toBe(issued.returnBarcode?.payload);

    const outDecoded = await Effect.runPromise(verifyEticketBarcode({ barcode233: issued.barcode.payload, verifier: signer }));
    const retDecoded = await Effect.runPromise(verifyEticketBarcode({ barcode233: issued.returnBarcode!.payload, verifier: signer }));

    expect(outDecoded.utn).toBe("ZZK7M89P2QR");
    expect(retDecoded.utn).toBe("ZZK7M89P2QR");
    expect(outDecoded.ubi).toBe("ZZK7M89P2QRO");
    expect(retDecoded.ubi).toBe("ZZK7M89P2QRR");
    expect(outDecoded.payload.couponType).toBe("outward");
    expect(retDecoded.payload.couponType).toBe("return");
    expect(outDecoded.payload.passengerType).toBe("child");
    expect(retDecoded.payload.passengerType).toBe("child");
    expect(outDecoded.payload.originNlc).toBe("1072");
    expect(outDecoded.payload.destinationNlc).toBe("3087");
    expect(retDecoded.payload.originNlc).toBe("3087");
    expect(retDecoded.payload.destinationNlc).toBe("1072");
    expect(outDecoded.startDateIso).toBe("2027-01-12");
    expect(outDecoded.purchaseDateIso).toBe("2027-01-02");
    expect(outDecoded.purchaseTimeHhmm).toBe("14:25");
    expect(retDecoded.purchaseDateIso).toBe("2027-01-02");

    // Fulfilled PDF & .pkpass print the real purchase date ("02 January 2027"), CHILD, and OUT:/RET: headers.
    const outBundle = await Effect.runPromise(
      fulfilIssuedEticket({
        barcode233: issued.barcode.payload,
        originCrs: "PAD",
        destinationCrs: "CDF",
        ticketTypeCode: "SVR",
        ticketTypeName: "OFF-PEAK R",
        routeDescription: "ANY PERMITTED",
        verifier: signer,
      }),
    );
    const retBundle = await Effect.runPromise(
      fulfilIssuedEticket({
        barcode233: issued.returnBarcode!.payload,
        originCrs: "CDF",
        destinationCrs: "PAD",
        ticketTypeCode: "SVR",
        ticketTypeName: "OFF-PEAK R",
        routeDescription: "ANY PERMITTED",
        verifier: signer,
      }),
    );

    expect(outBundle.pkpass.passJson.boardingPass.headerFields[0]?.value).toBe("OUT: PAD \u2013 CDF");
    expect(retBundle.pkpass.passJson.boardingPass.headerFields[0]?.value).toBe("RET: CDF \u2013 PAD");
    expect(outBundle.pkpass.passJson.boardingPass.auxiliaryFields[0]?.label).toBe("CHILD");
    expect(retBundle.pkpass.passJson.boardingPass.auxiliaryFields[0]?.label).toBe("CHILD");
    expect(outBundle.pkpass.passJson.boardingPass.backFields.find((f) => f.key === "ticketDetails")?.value).toContain("Purchased on 02 January 2027");
    expect(retBundle.pkpass.passJson.boardingPass.backFields.find((f) => f.key === "ticketDetails")?.value).toContain("Purchased on 02 January 2027");
    expect(new TextDecoder("latin1").decode(outBundle.pdf.bytes)).toContain("Purchased on 02 January 2027");
    expect(new TextDecoder("latin1").decode(retBundle.pdf.bytes)).toContain("RET: CDF");
  });
});
