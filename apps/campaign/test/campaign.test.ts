import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { ListSignatories, normalizePostcode, SendMpEmail, SignOpenLetter, UkPostcode } from "../src/contract.ts";
import { mailRoute } from "../src/mail.ts";
import {
  clearParliamentCache,
  isOfficialParliamentEmail,
  lookupMpByPostcode,
  type ParliamentFetcher,
} from "../src/parliament.ts";
import { buildMailtoHref, buildMpEmailTemplate } from "../../web/src/lib/open-letter.ts";

const sittingMpFetcher: ParliamentFetcher = async (input) => {
  const url = String(input);
  if (url.includes("/Constituency/Search")) {
    return Response.json({
      items: [
        {
          value: {
            id: 3987,
            name: "Cities of London and Westminster",
            currentRepresentation: {
              member: {
                value: {
                  id: 5257,
                  nameDisplayAs: "Rachel Blake",
                  nameFullTitle: "Rachel Blake MP",
                  latestParty: { name: "Labour (Co-op)", abbreviation: "Lab" },
                },
              },
            },
          },
        },
      ],
    });
  }
  if (url.includes("/Members/5257/Contact")) {
    return Response.json({
      value: [
        {
          type: "Constituency office",
          typeId: 4,
          email: "rachel.blake.casework@parliament.uk",
        },
        {
          type: "Parliamentary office",
          typeId: 1,
          line1: "House of Commons",
          line2: "London",
          postcode: "SW1A 0AA",
          phone: "0207 219 6543",
          email: "rachel.blake.mp@parliament.uk",
        },
      ],
    });
  }
  return new Response("not found", { status: 404 });
};

const vacantSeatFetcher: ParliamentFetcher = async () =>
  Response.json({
    items: [{ value: { id: 999, name: "Vacant Seat", currentRepresentation: null } }],
  });

describe("UK postcode normalisation and schema", () => {
  // admits: unit: malformed postcodes or missing spacing would hit members-api.parliament.uk with junk queries or fail exact matching.
  test("normalises valid UK postcodes and rejects invalid ones", () => {
    expect(normalizePostcode("sw1a1aa")).toBe("SW1A 1AA");
    expect(normalizePostcode("  cf10  1ep ")).toBe("CF10 1EP");
    expect(HeraSchema.decodeSync(UkPostcode, "sw1a1aa")).toBe("SW1A 1AA");
    expect(HeraSchema.decodeSync(UkPostcode, "GIR 0AA")).toBe("GIR 0AA");
    expect(() => HeraSchema.decodeSync(UkPostcode, "NOT-A-POSTCODE")).toThrow();
    expect(() => HeraSchema.decodeSync(UkPostcode, "12345")).toThrow();
  });
});

describe("UK Parliament Members API lookup", () => {
  afterEach(() => clearParliamentCache());

  // admits: unit: Parliament API returns multiple contact entries (social, constituency, parliamentary); picking the wrong entry or accepting a non-@parliament.uk address breaks direct dispatch security.
  test("resolves sitting MP and prefers official @parliament.uk email", async () => {
    const mp = await Effect.runPromise(
      lookupMpByPostcode(HeraSchema.decodeSync(UkPostcode, "SW1A 1AA"), { fetcher: sittingMpFetcher }),
    );
    expect(mp.vacant).toBe(false);
    expect(mp.constituencyName).toBe("Cities of London and Westminster");
    expect(mp.email).toBe("rachel.blake.mp@parliament.uk");
    expect(isOfficialParliamentEmail(mp.email)).toBe(true);
    expect(isOfficialParliamentEmail("attacker@example.com")).toBe(false);

    const template = buildMpEmailTemplate({
      mp,
      senderName: "Alex Rivera",
      postalAddress: "10 Downing Road",
    });
    expect(template.body).toContain("Dear Rachel Blake MP,");
    expect(template.body).toContain("10 Downing Road, SW1A 1AA");
    expect(template.body).toContain("DFTO 069/25");

    const href = buildMailtoHref({ to: mp.email!, subject: template.subject, body: template.body });
    expect(href.startsWith("mailto:rachel.blake.mp%40parliament.uk?")).toBe(true);
    expect(href).not.toContain("+");
  });

  // admits: unit: vacant seats (by-elections) omit currentRepresentation.member and must return vacant=true instead of crashing.
  test("handles vacant parliamentary seats cleanly", async () => {
    const mp = await Effect.runPromise(
      lookupMpByPostcode(HeraSchema.decodeSync(UkPostcode, "E1 6AN"), { fetcher: vacantSeatFetcher }),
    );
    expect(mp.vacant).toBe(true);
    expect(mp.email).toBeNull();
    expect(mp.constituencyName).toBe("Vacant Seat");
  });

  // admits: unit: dev OTP bypass must never activate on a non-loopback origin even if CAMPAIGN_ALLOW_DEV_OTP is accidentally set.
  test("mailRoute refuses dev OTP on non-loopback origin", () => {
    expect(
      mailRoute(
        { EMAIL_FROM: "", PASSKEY_ORIGIN: "https://opengbr.sibylline.group", CAMPAIGN_ALLOW_DEV_OTP: "true" },
        undefined,
      ),
    ).toBeNull();
    expect(
      mailRoute(
        { EMAIL_FROM: "", PASSKEY_ORIGIN: "http://localhost:8787", CAMPAIGN_ALLOW_DEV_OTP: "true" },
        undefined,
      ),
    ).toEqual({ via: "caller" });
  });
});

describe("campaign text validation", () => {
  const token = "a".repeat(43);
  const validSign = {
    token,
    displayName: "Sioned Davies",
    roleOrOrg: "Commuter",
    constituencyName: "Caerdydd Canolog",
    mpName: "Jo Stevens",
  };
  const validEmail = {
    token,
    postcode: "SW1A 1AA",
    senderName: "André Müller",
    postalAddress: "10 Downing Road",
    subject: "Open rail ticketing",
    body: "Dear MP,\r\n\tPlease support open rail retail ticketing across Great Britain.\nThank you.",
  };

  // admits: boundary-io: campaign names and letters are shown publicly or emailed to MPs, so control characters and bidi overrides must be refused even as the sole non-whitespace character.
  test("refuses control characters and bidi overrides while accepting ordinary names and letters", () => {
    const single = ["\u0000", "\u001B", "\u0085", "\u202E"];
    const lineBad = [...single, ...single.map((ch) => ` ${ch} `), ...single.map((ch) => `a${ch}b`), "   "];
    for (const bad of lineBad) {
      expect(() => HeraSchema.decodeSync(SignOpenLetter, { ...validSign, constituencyName: bad })).toThrow();
      expect(() => HeraSchema.decodeSync(SignOpenLetter, { ...validSign, mpName: bad })).toThrow();
    }
    for (const ch of single) {
      expect(() => HeraSchema.decodeSync(ListSignatories, { search: `a${ch}b` })).toThrow();
      expect(() => HeraSchema.decodeSync(SignOpenLetter, { ...validSign, roleOrOrg: `a${ch}b` })).toThrow();
      expect(() => HeraSchema.decodeSync(SignOpenLetter, { ...validSign, displayName: `a${ch}b` })).toThrow();
      expect(() => HeraSchema.decodeSync(SendMpEmail, { ...validEmail, senderName: `a${ch}b` })).toThrow();
      expect(() => HeraSchema.decodeSync(SendMpEmail, { ...validEmail, postalAddress: `10${ch}Rd` })).toThrow();
      expect(() => HeraSchema.decodeSync(SendMpEmail, { ...validEmail, subject: `ab${ch}cd` })).toThrow();
      expect(() => HeraSchema.decodeSync(SendMpEmail, { ...validEmail, body: `${"x".repeat(20)}${ch}${"y".repeat(20)}` })).toThrow();
    }
    expect(HeraSchema.decodeSync(SignOpenLetter, validSign).displayName).toBe("Sioned Davies");
    expect(HeraSchema.decodeSync(SendMpEmail, validEmail).senderName).toBe("André Müller");
  });
});
