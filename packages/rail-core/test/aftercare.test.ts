import { describe, expect, test } from "bun:test";
import { evaluateRefundability, pence, quoteTicketChange, type Refundability, type RefundabilityInput, usedOutwardPence } from "../src/index.ts";

const ask = (over: Partial<RefundabilityInput>): Refundability =>
  evaluateRefundability({
    band: "anytime",
    totalPence: pence(6020),
    alreadyPaidPence: pence(0),
    valid: false,
    circumstance: "passenger_choice",
    ...over,
  });
const paid = (gross: number, fee: number): Refundability => ({
  refundable: true,
  grossPence: pence(gross),
  adminFeePence: pence(fee),
  netPence: pence(gross - fee),
});

describe("aftercare fare rules", () => {
  // admits: algorithmic: band, waiver, fee cap, used leg and earlier payouts combine in integer arithmetic no type can check.
  test.each<[string, Partial<RefundabilityInput>, Refundability]>([
    ["anytime pays all but the default fee", {}, paid(6020, 500)],
    ["off-peak follows the same rule", { band: "offPeak" }, paid(6020, 500)],
    ["a fee over the £5 refund ceiling is cut to it", { adminFeePence: pence(2500) }, paid(6020, 500)],
    ["a £10 fee is cut to the £5 refund ceiling", { adminFeePence: pence(1000) }, paid(6020, 500)],
    ["a fee below the refund ceiling is kept", { adminFeePence: pence(300) }, paid(6020, 300)],
    ["disruption waives the fee", { circumstance: "disruption", adminFeePence: pence(1000) }, paid(6020, 0)],
    ["an abandoned journey waives it too", { circumstance: "abandoned_journey" }, paid(6020, 0)],
    ["advance pays nothing by choice", { band: "advance" }, { refundable: false, reason: "advance_not_refundable" }],
    ["advance pays in full on disruption", { band: "advance", circumstance: "disruption" }, paid(6020, 0)],
    ["an unrecorded band follows advance", { band: null }, { refundable: false, reason: "advance_not_refundable" }],
    ["an unknown band follows advance", { band: "season" as never }, { refundable: false, reason: "advance_not_refundable" }],
    ["an unknown circumstance waives nothing", { band: "advance", circumstance: "other" as never }, { refundable: false, reason: "advance_not_refundable" }],
    ["nothing by choice once the ticket is valid", { valid: true }, { refundable: false, reason: "ticket_already_valid" }],
    ["disruption still pays on the day", { valid: true, circumstance: "disruption" }, paid(6020, 0)],
    ["an unused return leg still pays on the day", { valid: true, usedLegPence: pence(4000) }, paid(2020, 500)],
    ["the used leg is kept back", { usedLegPence: pence(4000) }, paid(2020, 500)],
    ["a used leg worth the whole ticket leaves nothing", { usedLegPence: pence(7000) }, { refundable: false, reason: "nothing_to_refund" }],
    ["earlier payouts come off the cap", { circumstance: "disruption", alreadyPaidPence: pence(1505) }, paid(4515, 0)],
    ["the tighter of used leg and earlier payouts wins", { usedLegPence: pence(4000), alreadyPaidPence: pence(1505) }, paid(2020, 500)],
    ["a fully paid ticket has nothing left", { alreadyPaidPence: pence(6020) }, { refundable: false, reason: "nothing_to_refund" }],
    ["a fare no bigger than the fee has nothing left", { totalPence: pence(500) }, { refundable: false, reason: "nothing_to_refund" }],
  ])("refund: %s", (_name, over, expected) => {
    expect(ask(over)).toEqual(expected);
  });

  // admits: algorithmic: the difference must saturate at zero and the fee at its ceiling.
  test.each([
    ["dearer train", 2500, 4101, 500, { difference: 1601, fee: 500 }],
    ["cheaper train gives nothing back", 4101, 2500, 500, { difference: 0, fee: 500 }],
    ["fee over the ceiling", 2500, 2500, 1500, { difference: 0, fee: 1000 }],
  ])("change: %s", (_name, from, to, fee, want) => {
    const input = { oldFarePence: pence(from), newFarePence: pence(to), adminFeePence: pence(fee) };
    expect(quoteTicketChange({ ...input, departed: false, circumstance: "passenger_choice" })).toEqual({
      changeable: true,
      fareDifferencePence: pence(want.difference),
      adminFeePence: pence(want.fee),
      totalDuePence: pence(want.difference + want.fee),
    });
    expect(quoteTicketChange({ ...input, departed: false, circumstance: "disruption" })).toMatchObject({ adminFeePence: 0 });
    expect(quoteTicketChange({ ...input, departed: true, circumstance: "disruption" })).toEqual({
      changeable: false,
      reason: "already_departed",
    });
  });
});

// admits: algorithmic: a low figure for the used half refunds too much, and the product passes what a double holds exactly.
test("scales a used outward fare to the party, rounding against the refund", () => {
  const fares = { singlePence: pence(3_333), returnPence: pence(5_000) };
  expect(usedOutwardPence({ ...fares, paidPence: pence(5_000) })).toBe(pence(3_333));
  expect(usedOutwardPence({ ...fares, paidPence: pence(10_001) })).toBe(pence(6_667));
  expect(usedOutwardPence({ ...fares, paidPence: pence(3_300) })).toBe(pence(3_333));
  const most = pence(100_000_000);
  expect(usedOutwardPence({ paidPence: most, singlePence: pence(99_999_999), returnPence: most })).toBe(pence(99_999_999));
  expect(usedOutwardPence({ ...fares, returnPence: pence(0), paidPence: pence(700) })).toBe(pence(700));
});
