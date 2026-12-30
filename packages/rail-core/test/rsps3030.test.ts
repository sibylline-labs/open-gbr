import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  buildRsps3030DisplayModel,
  buildRsps3030Pkpass,
  encodeRsps3001Type06,
  formatRsps3030HeaderDate,
  formatRsps3030JourneySummary,
  formatRsps3030LongDate,
  renderRsps3030Pdf,
  RSPS3001_POSITIVE_TEST_VECTORS,
  RspTestSigner,
  TEST_ISSUING_SYSTEM_ID,
  type Minted,
  type Pence,
  type PkpassField,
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
  farePence: 17240 as Minted<Pence>,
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
      { label: "RESERVATIONS", value: "See itinerary" },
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

  // admits: algorithmic: section 6.1 moves Ticket Details to a second page from six legs, which no shorter journey reaches.
  test("a journey of six legs puts its ticket details on a second page", async () => {
    const legs = Array.from({ length: 6 }, () => LEG);
    expect((await readPdf({ ...ADVANCE, itineraryLegs: legs.slice(1) })).source).toContain("/Count 1 ");
    expect((await readPdf({ ...ADVANCE, itineraryLegs: legs })).source).toContain("/Count 2 ");
  });
});

const pairsOf = (captions: readonly { readonly label: string; readonly value: string }[]) => captions.map(({ label, value }) => [label, value]);
