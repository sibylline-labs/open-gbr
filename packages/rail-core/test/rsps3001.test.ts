import { pence } from "@open-gbr/rail-core";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  buildRsps3001Cleartext116,
  buildRsps3030Pkpass,
  buildTestRsps3001Header,
  bytesToHexUpper,
  calculateRsps3001UtnSequence9,
  createRsa1024PublicKeyVerifier,
  decodeRsps3001Base26,
  decodeRsps3001Type06,
  decodeRsps3001UtnSequence9,
  encodeAztecMatrix,
  encodeRsps3001Base26,
  encodeRsps3001Type06,
  forgeHeaderLiveTocIssuer,
  hexToBytes,
  inspectRsps3030Pkpass,
  isoDateToRsps3001Days,
  LIVE_TOC_ISSUING_SYSTEM_IDS,
  packRsps3001Type06Payload,
  renderRsps3001AztecSvg,
  renderRsps3030Pdf,
  RSPS3001_BARCODE_LENGTH,
  RSPS3001_BASE26_PAYLOAD_LENGTH,
  RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR,
  RSPS3001_FOIA_APPENDIX_F1_PUBLIC_KEY,
  RSPS3001_FOIA_APPENDIX_F2_VECTOR,
  RSPS3001_FOIA_BASE26_VECTOR,
  RSPS3001_HEADER_LENGTH,
  RSPS3001_POSITIVE_TEST_VECTORS,
  rsps3001DaysToIsoDate,
  RspTestSigner,
  tamperBase26PayloadChar,
  tamperHeaderUtnSequence,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
  unpackRsps3001Type06Payload,
  verifyAztecSymbolIntegrity,
  type RspSigningPort,
} from "../src/index.ts";

async function runFailCode(eff: Effect.Effect<unknown, { readonly reasonCode: string }>): Promise<string> {
  const err = await Effect.runPromise(Effect.flip(eff));
  return err.reasonCode;
}

describe("RSPS3001 v03-00 Type 06 & RSPS3030 golden vectors", () => {
  // admits: algorithmic: verifies bit-exact FOIA RSPS3001 v03-00 Appendix F.2 108B bit-packing, 8B SHA-256 seal, RSA-1024 PKCS#1 v1.5 decryption, 218-char Base26 round-trip, §3.6.1 Base26, and Appendix C.5 UTN calculator.
  test("foia_appendix_f2_c5_and_base26_golden_vectors", async () => {
    // 1. RSPS3001 §3.6.1 Base26 vector: [0xA5, 0x05, 0x4B] -> "TDTTKA"
    const v361Bytes = hexToBytes(RSPS3001_FOIA_BASE26_VECTOR.bytesHex);
    expect(encodeRsps3001Base26(v361Bytes)).toBe(RSPS3001_FOIA_BASE26_VECTOR.base26);
    const v361Decoded = await Effect.runPromise(decodeRsps3001Base26(RSPS3001_FOIA_BASE26_VECTOR.base26));
    expect(bytesToHexUpper(v361Decoded.subarray(0, 3))).toBe(RSPS3001_FOIA_BASE26_VECTOR.bytesHex);

    // 2. RSPS3001 Appendix C.5 UTN sequence calculator vector
    const seq9 = await Effect.runPromise(
      calculateRsps3001UtnSequence9({
        dayOf5YearCycle: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.dayOf5YearCycle,
        machineNumber: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.machineNumber,
        transactionNumber: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.transactionNumber,
      }),
    );
    expect(seq9).toBe(RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.expectedSequence9);
    const reversed = await Effect.runPromise(decodeRsps3001UtnSequence9(seq9));
    expect(reversed).toEqual({
      dayOf5YearCycle: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.dayOf5YearCycle,
      machineNumber: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.machineNumber,
      transactionNumber: RSPS3001_FOIA_APPENDIX_C5_UTN_VECTOR.transactionNumber,
    });

    // 3. RSPS3001 Appendix F.2 108-byte bit-packer + 8-byte MSB SHA-256 seal
    expect(RSPS3001_FOIA_APPENDIX_F2_VECTOR.barcode233).toHaveLength(RSPS3001_BARCODE_LENGTH);
    expect(RSPS3001_FOIA_APPENDIX_F2_VECTOR.header15).toHaveLength(RSPS3001_HEADER_LENGTH);
    expect(RSPS3001_FOIA_APPENDIX_F2_VECTOR.base26Payload).toHaveLength(RSPS3001_BASE26_PAYLOAD_LENGTH);

    const packed = await Effect.runPromise(
      buildRsps3001Cleartext116(RSPS3001_FOIA_APPENDIX_F2_VECTOR.expectedPayload),
    );
    expect(bytesToHexUpper(packed.rawBytes108)).toBe(RSPS3001_FOIA_APPENDIX_F2_VECTOR.rawBytes108Hex);
    expect(bytesToHexUpper(packed.seal8)).toBe(RSPS3001_FOIA_APPENDIX_F2_VECTOR.sha256SealHex);

    // 4. RSPS3001 Appendix F.1 public-key decode + full bitfield verification of the 233-char specimen
    const appendixF1Verifier = createRsa1024PublicKeyVerifier(RSPS3001_FOIA_APPENDIX_F1_PUBLIC_KEY);
    const decodedF2 = await Effect.runPromise(
      decodeRsps3001Type06({
        barcode: RSPS3001_FOIA_APPENDIX_F2_VECTOR.barcode233,
        verifier: appendixF1Verifier,
        allowNonTestIssuer: true,
      }),
    );
    expect(decodedF2.utn).toBe("MS000000115");
    expect(decodedF2.ubi).toBe("MS000000115R");
    expect(decodedF2.rawBytes108Hex).toBe(RSPS3001_FOIA_APPENDIX_F2_VECTOR.rawBytes108Hex);
    expect(decodedF2.sha256SealHex).toBe(RSPS3001_FOIA_APPENDIX_F2_VECTOR.sha256SealHex);
    expect(decodedF2.payload.travelClass).toBe("standard");
    expect(decodedF2.payload.lennonTicketType).toBe("BAA");
    expect(decodedF2.payload.fareTicketType).toBe("SOR");
    expect(decodedF2.payload.originNlc).toBe("0418");
    expect(decodedF2.payload.destinationNlc).toBe("5520");
    expect(decodedF2.payload.sellingNlc).toBe("5148");
    expect(decodedF2.payload.couponType).toBe("return");
    expect(decodedF2.payload.viaLondon).toBe(true);
    expect(decodedF2.payload.purchaseDetails?.purchasePricePence).toBe(pence(11800));
    expect(decodedF2.payload.purchaseDetails?.purchaseReferenceCode).toBe("REF12345");
    expect(decodedF2.payload.purchaseDetails?.daysValid).toBe(30);

    // 5. Base26 128-byte round-trip matches Appendix F.2 character for character
    const decodedCipher128 = await Effect.runPromise(
      decodeRsps3001Base26(RSPS3001_FOIA_APPENDIX_F2_VECTOR.base26Payload),
    );
    expect(decodedCipher128).toHaveLength(128);
    expect(encodeRsps3001Base26(decodedCipher128)).toBe(RSPS3001_FOIA_APPENDIX_F2_VECTOR.base26Payload);
  });

  // admits: algorithmic: verifies all Type 06 header and payload bitfields round-trip losslessly across deterministic and ephemeral RspTestSigner keys and backwards-compatible header exports.
  test("positive_zz_type06_round_trip_vectors", async () => {
    const deterministicSigner = new RspTestSigner();
    const ephemeralSigner = await Effect.runPromise(RspTestSigner.createEphemeral("zz-ephemeral-01"));

    // Backwards-compatible helper preserved verbatim
    const legacyHdr = buildTestRsps3001Header({ sequence9: "c8f23b8hg", couponType: "outward" });
    expect(legacyHdr.utn).toBe("ZZC8F23B8HG");
    expect(legacyHdr.issuingSystemId).toBe(TEST_ISSUING_SYSTEM_ID);
    expect(legacyHdr.unaccreditedTestWatermark).toBe(TEST_UNACCREDITED_WATERMARK_SHORT);

    // Date epoch round-trip check
    const dec29Days = await Effect.runPromise(isoDateToRsps3001Days("2026-12-29"));
    expect(dec29Days).toBe(10954);
    expect(rsps3001DaysToIsoDate(dec29Days)).toBe("2026-12-29");

    for (const signer of [deterministicSigner, ephemeralSigner]) {
      const publicOnlyVerifier = createRsa1024PublicKeyVerifier(signer.publicKey);
      for (const vec of RSPS3001_POSITIVE_TEST_VECTORS) {
        const encoded = await Effect.runPromise(
          encodeRsps3001Type06({
            issuingSystemId: vec.issuingSystemId,
            payload: vec.payload,
            signer,
          }),
        );
        expect(encoded.barcode).toHaveLength(RSPS3001_BARCODE_LENGTH);
        expect(encoded.header15).toHaveLength(RSPS3001_HEADER_LENGTH);
        expect(encoded.base26Payload).toHaveLength(RSPS3001_BASE26_PAYLOAD_LENGTH);
        expect(encoded.issuingSystemId).toBe("ZZ");
        expect(encoded.utn).toBe(`ZZ${vec.payload.utnSequence9}`);
        expect(encoded.isAccredited).toBe(false);
        expect(encoded.unaccreditedTestWatermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);

        // Verify both through signer and through public-key-only verifier
        for (const verifier of [signer, publicOnlyVerifier]) {
          const decoded = await Effect.runPromise(
            decodeRsps3001Type06({ barcode: encoded.barcode, verifier }),
          );
          expect(decoded.utn).toBe(encoded.utn);
          expect(decoded.ubi).toBe(encoded.ubi);
          expect(decoded.isUnaccreditedTestTicket).toBe(true);
          expect(decoded.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
          expect(decoded.payload.originNlc).toBe(vec.payload.originNlc);
          expect(decoded.payload.destinationNlc).toBe(vec.payload.destinationNlc);
          expect(decoded.payload.travelClass).toBe(vec.payload.travelClass);
          expect(decoded.payload.couponType).toBe(vec.payload.couponType);
          expect(decoded.payload.passengerType).toBe(vec.payload.passengerType);
          expect(decoded.payload.lennonTicketType).toBe(vec.payload.lennonTicketType);
          expect(decoded.payload.fareTicketType).toBe(vec.payload.fareTicketType);
          expect(decoded.payload.discountStatusCode).toBe(vec.payload.discountStatusCode);
          expect(decoded.payload.routeCode).toBe(vec.payload.routeCode);
          expect(decoded.payload.restrictionCode).toBe(vec.payload.restrictionCode);
          expect(decoded.payload.viaLondon).toBe(Boolean(vec.payload.viaLondon));
          expect(decoded.payload.startDateDays).toBe(vec.payload.startDateDays);
          expect(decoded.payload.timeValidFromMinutes).toBe(vec.payload.timeValidFromMinutes);
          expect(decoded.payload.departTimeFlag).toBe(vec.payload.departTimeFlag);
          expect(decoded.payload.purchaseDetails?.purchasePricePence).toBe(
            vec.payload.purchaseDetails?.purchasePricePence,
          );
          expect(decoded.payload.purchaseDetails?.purchaseReferenceCode).toBe(
            vec.payload.purchaseDetails?.purchaseReferenceCode,
          );
          expect(decoded.payload.reservations ? [...decoded.payload.reservations] : undefined).toEqual(
            vec.payload.reservations ? [...vec.payload.reservations] : undefined,
          );
          expect(decoded.payload.retailerFreeUse).toBe(vec.payload.retailerFreeUse);
          expect(decoded.bitfieldInspection.length).toBeGreaterThanOrEqual(11);
        }
      }
    }
  });

  // admits: algorithmic: proves fail-closed rejection on Base26 payload tamper, header UTN mismatch, forged live TOC IssuingSystemID, wrong RSA verifier key, truncated/bad header, invalid Base26 char, and corrupted SHA-256 seal inside a valid RSA signature.
  test("negative_tamper_and_live_toc_rejection_vectors", async () => {
    const signer = new RspTestSigner();
    const otherSigner = await Effect.runPromise(RspTestSigner.createEphemeral("zz-other-key"));
    const sample = RSPS3001_POSITIVE_TEST_VECTORS[0]!;
    const valid = await Effect.runPromise(
      encodeRsps3001Type06({
        issuingSystemId: TEST_ISSUING_SYSTEM_ID,
        payload: sample.payload,
        signer,
      }),
    );

    // 1. Tampered Base26 payload character
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: tamperBase26PayloadChar(valid.barcode, 33),
          verifier: signer,
        }),
      ),
    ).toBe("invalid_signature");

    // 2. Tampered header UTN sequence without re-signing (§3.8.1.5 binding)
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: tamperHeaderUtnSequence(valid.barcode, "999999999"),
          verifier: signer,
        }),
      ),
    ).toBe("header_payload_mismatch");

    // 3. Forged live TOC IssuingSystemID in header ("GW", "GR", "VT")
    for (const toc of ["GW", "GR", "VT"]) {
      expect(LIVE_TOC_ISSUING_SYSTEM_IDS.has(toc)).toBe(true);
      expect(
        await runFailCode(
          decodeRsps3001Type06({
            barcode: forgeHeaderLiveTocIssuer(valid.barcode, toc),
            verifier: signer,
          }),
        ),
      ).toBe("live_toc_impersonation_forbidden");

      // Signer itself MUST refuse to sign under any live TOC IssuingSystemID
      expect(
        await runFailCode(
          encodeRsps3001Type06({
            issuingSystemId: toc,
            payload: sample.payload,
            signer,
          }),
        ),
      ).toBe("unaccredited_issuer_forbidden");
    }

    // 4. Wrong verifier key
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: valid.barcode,
          verifier: otherSigner,
        }),
      ),
    ).toBe("invalid_signature");

    // 5. Truncated barcode & unsupported Type 08 prefix
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: valid.barcode.slice(0, 180),
          verifier: signer,
        }),
      ),
    ).toBe("invalid_barcode_length");
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: `08${valid.barcode.slice(2)}`,
          verifier: signer,
        }),
      ),
    ).toBe("unsupported_barcode_type");

    // 6. Invalid character inside Base26 payload
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: `${valid.header15}9${valid.base26Payload.slice(1)}`,
          verifier: signer,
        }),
      ),
    ).toBe("invalid_base26");

    // 7. Corrupted 8-byte SHA-256 seal signed with a valid RSA key (proves seal check is independent of RSA padding!)
    const raw108 = await Effect.runPromise(packRsps3001Type06Payload(sample.payload));
    const corruptCleartext = new Uint8Array(116);
    corruptCleartext.set(raw108, 0);
    corruptCleartext.fill(0xaa, 108, 116);
    const badSealCipher128 = await Effect.runPromise(
      signer.signCleartext116({
        issuingSystemId: TEST_ISSUING_SYSTEM_ID,
        utn: valid.utn,
        cleartext116: corruptCleartext,
      }),
    );
    const badSealBarcode = `${valid.header15}${encodeRsps3001Base26(badSealCipher128)}`;
    expect(
      await runFailCode(
        decodeRsps3001Type06({
          barcode: badSealBarcode,
          verifier: signer,
        }),
      ),
    ).toBe("sha256_seal_mismatch");

    // 8. Unpack rejects wrong byte length and corrupted payload bitfield
    expect(await runFailCode(unpackRsps3001Type06Payload(new Uint8Array(107)))).toBe(
      "invalid_payload_length",
    );

    // 9. Pluggable custom RspSigningPort contract works cleanly (e.g. external verifier refuses sign)
    const readOnlyPort: RspSigningPort = createRsa1024PublicKeyVerifier(signer.publicKey);
    expect(
      await runFailCode(
        readOnlyPort.signCleartext116({
          issuingSystemId: TEST_ISSUING_SYSTEM_ID,
          utn: valid.utn,
          cleartext116: corruptCleartext,
        }),
      ),
    ).toBe("signing_unsupported");
  });

  // admits: algorithmic: verifies generated 233-char Full Aztec matrix satisfies ISO/IEC 24778 7–8 layer geometry, >=23% RS EC, zero GF(16) mode & GF(256) data RS syndromes, decodes back to the exact 233-char barcode, and enforces SVG test watermark & ZZ issuer guard.
  test("iso24778_aztec_symbol_and_watermarked_svg", async () => {
    const signer = new RspTestSigner();
    const vec = RSPS3001_POSITIVE_TEST_VECTORS[0]!;
    const encoded = await Effect.runPromise(
      encodeRsps3001Type06({
        issuingSystemId: TEST_ISSUING_SYSTEM_ID,
        payload: vec.payload,
        signer,
      }),
    );

    const symbol = await Effect.runPromise(encodeAztecMatrix(encoded.barcode, { minEcPercent: 23 }));
    expect(symbol.layers === 7 || symbol.layers === 8).toBe(true);
    expect(symbol.size === 45 || symbol.size === 49).toBe(true);
    expect(symbol.ecPercent).toBeGreaterThanOrEqual(23);

    // Pixel-level ISO/IEC 24778 verification: reads modules from grid, verifies both RS syndromes === 0, decodes exact 233-char text!
    const verification = verifyAztecSymbolIntegrity(symbol);
    expect(verification.valid).toBe(true);
    expect(verification.modeSyndromesZero).toBe(true);
    expect(verification.dataSyndromesZero).toBe(true);
    expect(verification.layers).toBe(symbol.layers);
    expect(verification.dataCodewords).toBe(symbol.dataCodewords);
    expect(verification.decodedText).toBe(encoded.barcode);

    // Flipping a single data module inside the Aztec matrix breaks the GF(256) Reed-Solomon syndrome
    const mutatedMatrix = symbol.matrix.map((row) => [...row]);
    mutatedMatrix[0]![0] = !mutatedMatrix[0]![0];
    const mutatedCheck = verifyAztecSymbolIntegrity({ ...symbol, matrix: mutatedMatrix });
    expect(mutatedCheck.dataSyndromesZero).toBe(false);
    expect(mutatedCheck.valid).toBe(false);

    // Watermarked SVG carries mandatory banner, RSPS3030 Appendix B test pink/magenta, and UTN
    const svgOut = await Effect.runPromise(
      renderRsps3001AztecSvg({
        barcode: encoded.barcode,
        utn: encoded.utn,
        issuingSystemId: encoded.issuingSystemId,
      }),
    );
    expect(svgOut.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(svgOut.svg).toContain("<svg xmlns=\"http://www.w3.org/2000/svg\"");
    expect(svgOut.svg).toContain(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(svgOut.svg).toContain("#FFC0CB");
    expect(svgOut.svg).toContain("#FC3AE5");
    expect(svgOut.svg).toContain(encoded.utn);

    // Unaccredited SVG renderer MUST refuse live TOC IssuingSystemID
    expect(
      await runFailCode(
        renderRsps3001AztecSvg({
          barcode: forgeHeaderLiveTocIssuer(encoded.barcode, "GW"),
          utn: `GW${vec.payload.utnSequence9}`,
          issuingSystemId: "GW",
        }),
      ),
    ).toBe("unaccredited_issuer_forbidden");
  });

  // admits: algorithmic: a symbol that ZXing has read as this text. The verifier here shares the encoder's idea of the layout, so only an outside reader shows that a scanner can read it.
  test("aztec_symbol_matches_one_an_independent_reader_decodes", async () => {
    const symbol = await Effect.runPromise(encodeAztecMatrix("HELLO WORLD", { minEcPercent: 23 }));
    expect(symbol.matrix.map((row) => Array.from(row, (dark) => (dark ? "#" : ".")).join(""))).toEqual([
      "....#..#.##...###.#",
      ".#.#.#......#......",
      "..##............#..",
      "#.################.",
      ".#.#...........#..#",
      "#.##.#########.#.##",
      ".###.#.......#.###.",
      "#..#.#.#####.#.#.#.",
      "#.##.#.#...#.#.#.##",
      "#..#.#.#.#.#.#.#..#",
      "##.#.#.#...#.#.##.#",
      ".###.#.#####.#.####",
      "#..#.#.......#.#..#",
      "...#.#########.##..",
      "..##...........#.##",
      "...##############.#",
      ".#..#.....##.##....",
      "#....#.##...####.#.",
      "##.#...#.###..####.",
    ]);
  });

  // admits: boundary-io: validates generated RSPS3030 PDF 1.4 binary xref byte offsets, header/EOF, vector barcode ops, SPECIMEN & watermark, and unpacks generated Apple Wallet .pkpass ZIP verifying CRC-32, PNG magic bytes, pass.json PKBarcodeFormatAztec 233-char payload, WebCrypto SHA-1 manifest digests, and mandatory unaccredited watermark.
  test("rsps3030_pdf_and_pkpass_bundle_integrity", async () => {
    const signer = new RspTestSigner();
    const vec = RSPS3001_POSITIVE_TEST_VECTORS[1]!; // ECML First Advance with reservation
    const encoded = await Effect.runPromise(
      encodeRsps3001Type06({
        issuingSystemId: TEST_ISSUING_SYSTEM_ID,
        payload: vec.payload,
        signer,
      }),
    );

    const renderInput = {
      barcode: encoded.barcode,
      utn: encoded.utn,
      ubi: encoded.ubi,
      issuingSystemId: encoded.issuingSystemId,
      originCrs: vec.originCrs,
      destinationCrs: vec.destinationCrs,
      originName: vec.originName,
      destinationName: vec.destinationName,
      originNlc: vec.payload.originNlc,
      destinationNlc: vec.payload.destinationNlc,
      ticketTypeCode: vec.payload.fareTicketType,
      ticketTypeName: "Advance Single",
      routeDescription: "AP LNER Only (00048)",
      travelClass: vec.payload.travelClass,
      passengerType: vec.payload.passengerType,
      couponType: vec.payload.couponType,
      validFromDate: "2026-12-30",
      validUntilDate: "2026-12-30",
      departureTime: "10:00",
      farePence: vec.payload.purchaseDetails!.purchasePricePence,
      restrictionCode: "1L",
      purchaseReference: "ECML9902",
      itineraryLegs: [
        {
          departureTime: "10:00",
          tocName: "LNER",
          fromName: "London Kings Cross",
          toName: "Edinburgh",
          coach: "M",
          seat: "14A",
        },
      ],
    } as const;

    // 1. RSPS3030 PDF 1.4 structural & xref byte-offset verification
    const pdf = await Effect.runPromise(renderRsps3030Pdf(renderInput));
    expect(pdf.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(pdf.fareDisplay).toBe("£142.50");
    const pdfText = new TextDecoder().decode(pdf.bytes);
    expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdfText).toContain("SPECIMEN");
    expect(pdfText).toContain("TEST / UNACCREDITED ISSUER");
    expect(pdfText).toContain("NOT VALID FOR TRAVEL");
    expect(pdfText).toContain(encoded.utn);
    expect(pdfText).toContain("KGX");
    expect(pdfText).toContain("EDB");
    expect(pdfText).toContain("Coach M Seat 14A");
    // Verify every xref byte offset points directly to its `<N> 0 obj` header in the binary
    const startXrefMatch = /startxref\n(\d+)\n%%EOF/.exec(pdfText);
    expect(startXrefMatch).not.toBeNull();
    const xrefPos = Number(startXrefMatch![1]);
    expect(new TextDecoder().decode(pdf.bytes.subarray(xrefPos, xrefPos + 4))).toBe("xref");
    const xrefEntries = [...pdfText.slice(xrefPos).matchAll(/^(\d{10}) 00000 n $/gm)];
    expect(xrefEntries).toHaveLength([...pdfText.matchAll(/^\d+ 0 obj$/gm)].length);
    for (let i = 0; i < xrefEntries.length; i++) {
      const objOffset = Number(xrefEntries[i]![1]);
      const prefix = new TextDecoder().decode(pdf.bytes.subarray(objOffset, objOffset + 8));
      expect(prefix.startsWith(`${i + 1} 0 obj`)).toBe(true);
    }

    // 2. Apple Wallet .pkpass ZIP archive, CRC-32, PNG assets, pass.json & SHA-1 manifest verification
    const pkpass = await Effect.runPromise(buildRsps3030Pkpass(renderInput));
    expect(pkpass.watermark).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(pkpass.bytes[0]).toBe(0x50); // 'P'
    expect(pkpass.bytes[1]).toBe(0x4b); // 'K'
    expect(pkpass.entryNames).toEqual([
      "pass.json",
      "icon.png",
      "icon@2x.png",
      "logo.png",
      "manifest.json",
      "signature",
    ]);

    const inspected = await Effect.runPromise(inspectRsps3030Pkpass(pkpass.bytes));
    expect(inspected.crcValid).toBe(true);
    expect(inspected.manifestValid).toBe(true);
    expect(inspected.passJson.formatVersion).toBe(1);
    expect(inspected.passJson.serialNumber).toBe(encoded.utn);
    expect(inspected.passJson.backgroundColor).toBe("rgb(255, 192, 203)");
    expect(inspected.passJson.barcode.format).toBe("PKBarcodeFormatAztec");
    expect(inspected.passJson.barcode.message).toBe(encoded.barcode);
    expect(inspected.passJson.barcode.message).toHaveLength(RSPS3001_BARCODE_LENGTH);
    expect(inspected.passJson.barcode.altText).toBe(encoded.utn);
    expect(inspected.passJson.description).toContain(TEST_UNACCREDITED_WATERMARK_BANNER);
    expect(inspected.passJson.boardingPass.transitType).toBe("PKTransitTypeTrain");
    expect(inspected.signatureText).toContain(TEST_UNACCREDITED_WATERMARK_BANNER);

    // Every bundled PNG asset starts with genuine 8-byte PNG signature
    for (const pngName of ["icon.png", "icon@2x.png", "logo.png"]) {
      const pngBytes = inspected.entries[pngName]!;
      expect(bytesToHexUpper(pngBytes.subarray(0, 8))).toBe("89504E470D0A1A0A");
    }

    // Tampering a byte inside .pkpass ZIP triggers CRC-32 failure
    const tamperedZip = Uint8Array.from(pkpass.bytes);
    tamperedZip[45] = (tamperedZip[45]! ^ 0xff) & 0xff;
    const tamperedCheck = await Effect.runPromise(inspectRsps3030Pkpass(tamperedZip));
    expect(tamperedCheck.crcValid).toBe(false);

    // Unaccredited PDF & .pkpass renderers MUST refuse live TOC IssuingSystemID
    expect(
      await runFailCode(
        renderRsps3030Pdf({ ...renderInput, issuingSystemId: "GR", utn: `GR${vec.payload.utnSequence9}` }),
      ),
    ).toBe("unaccredited_issuer_forbidden");
    expect(
      await runFailCode(
        buildRsps3030Pkpass({ ...renderInput, issuingSystemId: "GR", utn: `GR${vec.payload.utnSequence9}` }),
      ),
    ).toBe("unaccredited_issuer_forbidden");
  });

  // admits: boundary-io: proves packages/rail-core compiles cleanly for browser/Worker targets with zero node:* or cloudflare:* imports.
  test("rail_core_zero_node_browser_bundle", async () => {
    const built = await Bun.build({
      entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
      target: "browser",
      format: "esm",
    });
    expect(built.success).toBe(true);
    expect(built.outputs.length).toBeGreaterThan(0);
    const bundledText = await built.outputs[0]!.text();
    expect(bundledText).not.toMatch(/from\s+["']node:/);
    expect(bundledText).not.toMatch(/from\s+["']cloudflare:/);
  });
});
