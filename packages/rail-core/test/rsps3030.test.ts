import { pence } from "@open-gbr/rail-core";
import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  buildRsps3030DisplayModel,
  buildRsps3030GoogleWalletPass,
  buildRsps3030Pkpass,
  encodeRsps3001Type06,
  formatRsps3030HeaderDate,
  formatRsps3030JourneySummary,
  formatRsps3030LongDate,
  parseGoogleServiceAccountKey,
  renderRsps3030Pdf,
  RSPS3001_POSITIVE_TEST_VECTORS,
  RspTestSigner,
  signGoogleWalletSaveJwt,
  TEST_ISSUING_SYSTEM_ID,
  type PkpassField,
  type GoogleWalletCardRow,
  type Rsps3030GoogleWalletPass,
  type Rsps3030RenderInput,
} from "../src/index.ts";

const encoded = await Effect.runPromise(
  encodeRsps3001Type06({
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    payload: RSPS3001_POSITIVE_TEST_VECTORS[0]!.payload,
    signer: new RspTestSigner(),
  }),
);

const WALK_UP: Rsps3030RenderInput = {
  barcode: encoded.barcode,
  utn: encoded.utn,
  issuingSystemId: "ZZ",
  originCrs: "PAD",
  destinationCrs: "CDF",
  originName: "London Paddington",
  destinationName: "Cardiff Central",
  originNlc: "3087",
  destinationNlc: "3899",
  ticketTypeCode: "SVR",
  ticketTypeName: "Off-Peak Return",
  routeDescription: "Any Permitted (00000)",
  travelClass: "first",
  passengerType: "adult",
  couponType: "outward",
  validFromDate: "2026-12-30",
  validUntilDate: "2027-01-02",
  purchaseDate: "2026-09-05",
  farePence: pence(17240),
  restrictionCode: "2V",
  railcardLabel: "Senior Railcard",
  purchaseReference: "NRS4567",
};
const LEG = { departureTime: "13:00", tocName: "Great Western Railway", fromName: "London Paddington", toName: "Cardiff Central" };
const ADVANCE = { ...WALK_UP, ticketTypeCode: "ADV", ticketTypeName: "Advance Single", couponType: "single", travelClass: "standard" } as const;
const ONE_LEG: Rsps3030RenderInput = { ...ADVANCE, itineraryLegs: [{ ...LEG, coach: "B", seat: "27B" }] };
const TWO_LEGS: Rsps3030RenderInput = {
  ...ADVANCE,
  passengerType: "child",
  itineraryLegs: [{ ...LEG, coach: "D", seat: "12B" }, { ...LEG, departureTime: "14:55" }],
};

const readPdf = async (input: Rsps3030RenderInput) => {
  const { bytes } = await Effect.runPromise(renderRsps3030Pdf(input));
  const source = new TextDecoder("latin1").decode(bytes);
  const shown = [...source.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(([, text]) =>
    text!
      .replace(/\\(\d{3})/g, (_, octal: string) => ({ "226": "\u2013", "227": "\u2014", "243": "£" })[octal] ?? "?")
      .replace(/\\([()\\])/g, "$1"),
  );
  return { source, shown };
};
const ticketName = (ticketTypeName: string, travelClass: "standard" | "first" = "standard") =>
  buildRsps3030DisplayModel({ ...WALK_UP, ticketTypeName, travelClass }).header.ticketType.value;
const pairs = (fields: readonly PkpassField[]) => fields.map(({ label, value }) => [label, value]);

describe("RSPS3030 v05-02 eTicket display", () => {
  // admits: algorithmic: the specification's date, direction and field rules (Appendix A and C) decide what a ticket says, and no type or renderer checks them.
  test("the display model follows the field rules of formats D01, D10 and D11", () => {
    expect(Array.from({ length: 12 }, (_, m) => formatRsps3030HeaderDate(`2026-${String(m + 1).padStart(2, "0")}-05`).slice(3, 6))).toEqual(
      ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    );
    expect(formatRsps3030LongDate("2026-12-30")).toBe("30 December 2026");
    expect((["outward", "return", "single"] as const).map((coupon) => formatRsps3030JourneySummary(coupon, "cdf", "PAD"))).toEqual([
      "OUT: CDF \u2013 PAD",
      "RET: CDF \u2013 PAD",
      "CDF \u2013 PAD",
    ]);

    const d01 = buildRsps3030DisplayModel(WALK_UP);
    expect(d01.format).toBe("D01");
    expect(d01.header).toMatchObject({
      startDate: "30 Dec 2026",
      journeySummary: "OUT: PAD \u2013 CDF",
      origin: { name: "LONDON PADDINGTON", crs: "PAD" },
      ticketType: { label: "TICKET TYPE", value: "Off-Peak Return 1ST" },
      route: { label: "ROUTE", value: "Any Permitted" },
      status: { label: "ADULT", value: "Senior Railcard" },
      columns: [{ label: "VALID UNTIL", value: "02 Jan 2027" }],
    });
    expect(d01.itinerary).toBeNull();
    expect(d01.ticketDetails.facts.map(({ value }) => value)).toEqual([encoded.utn, "£172.40", "05 September 2026", "N/A"]);
    expect(d01.colours).toMatchObject({ background: "#FFC0CB", border: "#8C8C8C", barcode: "#FC3AE5" });

    const d10 = buildRsps3030DisplayModel(ONE_LEG);
    expect(d10.format).toBe("D10");
    expect(d10.header.columns.map(({ value }) => value)).toEqual(["13:00", "B", "27B"]);
    expect(d10.itinerary?.heading).toBe("Itinerary - Mandatory Reservations 30 December:");
    // E0016 prints nothing where reservations are mandatory, whatever the restriction code.
    expect(d10.ticketDetails.restriction).toBeNull();
    expect(d10.ticketDetails.facts.at(-1)?.value).toBe("NRS4567");

    const d11 = buildRsps3030DisplayModel(TWO_LEGS);
    expect(d11.format).toBe("D11");
    expect(d11.header.status.label).toBe("CHILD");
    expect(d11.header.columns).toEqual([
      { label: "DEPART", value: "13:00" },
      { label: "RESERVATIONS", value: "See Itinerary" },
    ]);
    expect(d11.itinerary?.legs.map(({ seat }) => seat)).toEqual(["Coach D Seat 12B", "No specific seat"]);

    // Reserved on a train, but without a place on it.
    expect(buildRsps3030DisplayModel({ ...ADVANCE, departureTime: "13:00" }).header.columns.map(({ value }) => value)).toEqual(["13:00", "*", "***"]);
  });

  // admits: boundary-io: the PDF and pass bytes are what passengers get; every block, link and colour has to survive into both, and the price must stay out of both headers.
  test("the PDF and the Apple Wallet pass carry every block of the model", async () => {
    for (const input of [WALK_UP, ONE_LEG, TWO_LEGS]) {
      const model = buildRsps3030DisplayModel(input);
      const { header, itinerary, contact } = model;
      const { source, shown } = await readPdf(input);
      const detailsAt = shown.indexOf("Ticket Details:");
      const front = shown.slice(0, detailsAt);
      const back = shown.slice(detailsAt).join(" ");
      expect(front).toEqual(
        expect.arrayContaining([header.startDate, header.journeySummary, "PAD", "CDF", header.utn, "SPECIMEN", ...header.columns.flatMap(({ label, value }) => [label, value])]),
      );
      expect(front.join(" ")).not.toContain("£");
      if (itinerary) expect(front).toEqual(expect.arrayContaining([itinerary.heading, ...itinerary.legs.map(({ seat }) => seat)]));
      for (const text of ["Price £172.40", "Purchased on 05 September 2026", `Ticket Number ${header.utn}`, "National Rail Conditions", "refund information", contact.name]) {
        expect(back).toContain(text);
      }
      for (const uri of ["moneyback", "NRCOT"]) expect(source).toContain(`/URI (https://www.nationalrail.co.uk/${uri})`);
      expect(source.includes("/URI (https://nre.co.uk/2V)")).toBe(model.format === "D01");
      expect(source).toContain("1.000 0.753 0.796 rg");
      expect(source).toContain("0.988 0.227 0.898 rg");

      const { passJson } = await Effect.runPromise(buildRsps3030Pkpass(input));
      const { headerFields, primaryFields, secondaryFields, auxiliaryFields, backFields } = passJson.boardingPass;
      expect(passJson.logoText).toBe("30 Dec 2026");
      expect(pairs(headerFields)).toEqual([[undefined, header.journeySummary]]);
      expect(pairs(primaryFields)).toEqual([["LONDON PADDINGTON", "PAD"], ["CARDIFF CENTRAL", "CDF"]]);
      expect(pairs(secondaryFields)).toEqual(pairsOf([header.ticketType, header.route]));
      expect(pairs(auxiliaryFields)).toEqual(pairsOf([header.status, ...header.columns]));
      const reverse = backFields.map(({ value }) => value).join("\n");
      for (const text of ["Price £172.40", "disruption can be found here", "Conditions of Travel and CIV", "For refund information", "NRS Booking Reference", contact.name]) {
        expect(reverse).toContain(text);
      }
      expect(backFields.find(({ key }) => key === "ticketDetails")?.attributedValue).toContain("<a href='https://www.nationalrail.co.uk/moneyback'>here</a>");
    }
  });

  // admits: algorithmic: the fares feed names tickets and routes in capitals, and Fields 00211 and E0039 print them in title case with codes and class markers handled cleanly; no type tells the two apart.
  test("ticket names and route descriptions from the fares feed print in title case", () => {
    expect(["ADVANCE SINGLE", "SUPER OFF-PEAK S", "ANYTIME 1ST R", "SVR", "Off-Peak Return"].map((name) => ticketName(name))).toEqual([
      "Advance Single",
      "Super Off-Peak S",
      "Anytime 1ST R",
      "SVR",
      "Off-Peak Return",
    ]);
    expect(ticketName("ADVANCE SINGLE", "first")).toBe("Advance Single 1ST");
    expect(ticketName("FIRST ADVANCE S", "first")).toBe("First Advance S");
    expect(
      ["ANY PERMITTED", "+ANY PERMITTED", "VIA YORK", "VIA NEWPORT", "Any Permitted (00000)"].map(
        (routeDescription) => buildRsps3030DisplayModel({ ...WALK_UP, routeDescription }).header.route.value,
      ),
    ).toEqual(["Any Permitted", "+Any Permitted", "Via York", "Via Newport", "Any Permitted"]);
  });

  // admits: algorithmic: section 6.1 moves Ticket Details to a second page from six legs, which no shorter journey reaches.
  test("a journey of six legs puts its ticket details on a second page", async () => {
    const legs = Array.from({ length: 6 }, () => LEG);
    expect((await readPdf({ ...ADVANCE, itineraryLegs: legs.slice(1) })).source).toContain("/Count 1 ");
    expect((await readPdf({ ...ADVANCE, itineraryLegs: legs })).source).toContain("/Count 2 ");
  });
});

const google = (input: Rsps3030RenderInput, issuerId?: string): Promise<Rsps3030GoogleWalletPass> =>
  Effect.runPromise(buildRsps3030GoogleWalletPass(input, issuerId ? { issuerId } : {}));

const text = (value: string) => ({ defaultValue: { language: "en-GB", value } });
const readJwtPart = (part: string): unknown => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** What each row of the card shows, read through the class's field paths as Google does. */
const cardRows = ({ transitClass, transitObject }: Rsps3030GoogleWalletPass) =>
  transitClass.classTemplateInfo.cardTemplateOverride.cardRowTemplateInfos.map((row: GoogleWalletCardRow) =>
    Object.values("twoItems" in row ? row.twoItems : row.threeItems).map(({ firstValue }) => {
      const id = /^object\.textModulesData\['([\w-]+)'\]$/.exec(firstValue.fields[0].fieldPath)?.[1];
      const found = transitObject.textModulesData.find((module) => module.id === id);
      return [found?.localizedHeader?.defaultValue.value, found?.localizedBody.defaultValue.value];
    }),
  );
const moduleBody = ({ transitObject }: Rsps3030GoogleWalletPass, id: string) =>
  transitObject.textModulesData.find((module) => module.id === id)?.localizedBody.defaultValue.value;

describe("RSPS3030 v05-02 section 5 Google Wallet pass", () => {
  // admits: algorithmic: the rows of section 5.3 hang on string field paths into another object, which no type checks.
  test("formats D01, D10 and D11 fill the two rows of the card", async () => {
    const [d01, d10, d11] = [await google(WALK_UP), await google(ONE_LEG), await google(TWO_LEGS)];
    const advanceRow = [["TICKET TYPE", "Advance Single"], ["VALID FROM", "30 Dec 2026"], ["ROUTE", "Any Permitted"]];
    expect(cardRows(d01)).toEqual([
      [["TICKET TYPE", "Off-Peak Return 1ST"], ["VALID FROM", "30 Dec 2026"], ["ROUTE", "Any Permitted"]],
      [["ADULT", "Senior Railcard"], ["VALID UNTIL", "02 Jan 2027"]],
    ]);
    expect(cardRows(d10)).toEqual([advanceRow, [["ADULT", "Senior Railcard"], ["DEPART", "13:00"], ["COACH/SEAT", "B/27B"]]]);
    expect(cardRows(d11)).toEqual([advanceRow, [["CHILD", "Senior Railcard"], ["DEPART", "13:00"], ["RESERVATIONS", "See Itinerary"]]]);
    const { railcardLabel: _card, ...noRailcard } = ADVANCE;
    expect(cardRows(await google({ ...noRailcard, departureTime: "13:00" }))[1]).toEqual([["ADULT", "\u2013"], ["DEPART", "13:00"], ["COACH/SEAT", "*/***"]]);

    for (const pass of [d01, d10, d11]) {
      const { transitClass, transitObject } = pass;
      expect(transitClass).toMatchObject({ transitType: "RAIL", issuerName: "Open GBR TEST", id: transitObject.classId });
      expect(transitObject).toMatchObject({
        hexBackgroundColor: "#FFC0CB",
        barcode: { type: "AZTEC", value: encoded.barcode, alternateText: encoded.utn },
        validTimeInterval: { start: { date: "2026-12-30T00:00:00" }, end: { date: "2027-01-03T04:29:59" } },
      });
      expect(moduleBody(pass, "testNotice")).toContain("NOT VALID FOR TRAVEL");
      expect(JSON.stringify(pass)).not.toContain("SPECIMEN");
      expect(["ticketNumber", "price", "purchasedOn"].map((id) => moduleBody(pass, id))).toEqual([
        `Ticket Number ${encoded.utn}`,
        "Price £172.40",
        "Purchased on 05 September 2026",
      ]);
      // Every link the details name exists, but for the parts this ticket does not have.
      const named = JSON.stringify(transitClass.classTemplateInfo.detailsTemplateOverride);
      for (const { id } of transitObject.linksModuleData.uris) expect(named).toContain(`uris['${id}']`);
    }
    expect(d01.transitObject.linksModuleData.uris.map(({ uri }) => uri)).toEqual([
      "https://nre.co.uk/2V",
      "https://www.nationalrail.co.uk/moneyback",
      "https://www.nationalrail.co.uk/NRCOT",
    ]);
    // Reservations are mandatory on an Advance ticket, so field E0016 prints nothing.
    expect(d10.transitObject.linksModuleData.uris.map(({ id }) => id)).toEqual(["compensation", "conditions"]);
  });

  // admits: algorithmic: the three-way choice of section 5.2 (accreditation test 8.2.15) and dates across midnight.
  test("the itinerary follows methods A, B and C of section 5.2", async () => {
    const fareOnly = [
      { originStationCode: "PAD", originName: text("LONDON PADDINGTON"), destinationStationCode: "CDF", destinationName: text("CARDIFF CENTRAL") },
    ];

    const a = await google(WALK_UP);
    expect(a.transitObject.ticketLegs).toEqual(fareOnly as never);
    expect(a.transitClass.enableSingleLegItinerary).toBe(false);
    expect(moduleBody(a, "itinerary")).toBeUndefined();

    const change = { name: "Bristol Parkway", crs: "BPW" };
    const b = await google({
      ...ADVANCE,
      itineraryLegs: [
        { ...LEG, departureTime: "22:45", arrivalTime: "00:10", toName: change.name, fromCrs: "PAD", toCrs: change.crs, coach: "D", seat: "12B" },
        { ...LEG, departureTime: "00:25", arrivalTime: "01:05", fromName: change.name, fromCrs: change.crs, toCrs: "CDF" },
      ],
    });
    expect(b.transitObject.ticketLegs).toEqual([
      {
        originStationCode: "PAD",
        originName: text("London Paddington"),
        departureDateTime: "2026-12-30T22:45:00",
        transitOperatorName: text("Great Western Railway"),
        ticketSeat: { seatAssignment: text("Coach D Seat 12B") },
        destinationStationCode: "BPW",
        destinationName: text("Bristol Parkway"),
        arrivalDateTime: "2026-12-31T00:10:00",
      },
      {
        originStationCode: "BPW",
        originName: text("Bristol Parkway"),
        departureDateTime: "2026-12-31T00:25:00",
        transitOperatorName: text("Great Western Railway"),
        ticketSeat: { seatAssignment: text("No specific seat") },
        destinationStationCode: "CDF",
        destinationName: text("Cardiff Central"),
        arrivalDateTime: "2026-12-31T01:05:00",
      },
    ] as never);
    expect(b.transitClass.enableSingleLegItinerary).toBe(true);
    expect(moduleBody(b, "itinerary")).toBeUndefined();

    // The fare is from London Terminals, and the train from one of them.
    const c = await google({ ...ONE_LEG, originCrs: "LON", originName: "London Terminals" });
    expect(c.transitObject.ticketLegs).toEqual([{ ...fareOnly[0]!, originStationCode: "LON", originName: text("LONDON TERMINALS") }] as never);
    expect(c.transitObject.textModulesData.find(({ id }) => id === "itinerary")).toEqual({
      id: "itinerary",
      localizedHeader: text("Itinerary - Mandatory Reservations 30 December:"),
      localizedBody: text("13:00 Great Western Railway\r\nFrom London Paddington\r\nTo Cardiff Central\r\nCoach B Seat 27B"),
    } as never);
    expect(new Set([a, b, c].map(({ transitObject }) => transitObject.id)).size).toBe(3);
  });

  // admits: boundary-io: Google alone reads the save link, so its header, claims and signature have to verify against the public key here.
  test("the save link is an RS256 token over the pass, and only for a real issuer", async () => {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const { privateKey, publicKey } = await crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    );
    const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const keyFile = {
      client_email: "wallet@example.iam.gserviceaccount.com",
      private_key: `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`,
      private_key_id: "key-1",
    };
    const serviceAccount = await Effect.runPromise(parseGoogleServiceAccountKey(JSON.stringify(keyFile)));
    const pass = await google(ONE_LEG, "3388000000012345678");
    const { jwt, saveUrl } = await Effect.runPromise(signGoogleWalletSaveJwt({ pass, serviceAccount, issuedAtSeconds: 1_798_600_000 }));
    expect(saveUrl).toBe(`https://pay.google.com/gp/v/save/${jwt}`);

    const [header, claims, signature] = jwt.split(".") as [string, string, string];
    expect(jwt).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(readJwtPart(header)).toEqual({ alg: "RS256", typ: "JWT", kid: "key-1" });
    expect(readJwtPart(claims)).toEqual({
      iss: keyFile.client_email,
      aud: "google",
      typ: "savetowallet",
      iat: 1_798_600_000,
      origins: [],
      payload: { transitClasses: [pass.transitClass], transitObjects: [pass.transitObject] },
    });
    const signed = new TextEncoder().encode(`${header}.${claims}`);
    expect(await crypto.subtle.verify(algorithm.name, publicKey, Buffer.from(signature, "base64url"), signed)).toBe(true);

    const unissued = await google(ONE_LEG);
    const refused = await Effect.runPromise(Effect.flip(signGoogleWalletSaveJwt({ pass: unissued, serviceAccount, issuedAtSeconds: 0 })));
    expect(refused.reasonCode).toBe("google_wallet_issuer_missing");
    const badKey = await Effect.runPromise(Effect.flip(parseGoogleServiceAccountKey('{"client_email":"a@b","private_key":"hunter2"}')));
    expect(JSON.stringify(badKey)).not.toContain("hunter2");
  });
});

const pairsOf = (captions: readonly { readonly label: string; readonly value: string }[]) => captions.map(({ label, value }) => [label, value]);
