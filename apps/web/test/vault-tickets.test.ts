import { describe, expect, test } from "bun:test";
import { pence } from "@open-gbr/rail-core";
import type { StoredTrip, WalletTicket } from "../src/lib/pwa-wallet.ts";
import { fromSaved, IMPORT_BATCH, mergeTickets, toSaved, unsavedBatches } from "../src/lib/vault-tickets.ts";

const trip: StoredTrip = {
  from: "PAD",
  to: "CDF",
  date: "2027-01-12",
  departure: "10:00",
  arrival: "12:05",
  farePence: pence(4520),
  ticketCode: "SOS",
  ticketName: "Anytime Single",
  travelClass: "standard",
  couponType: "single",
  adults: 1,
  children: 0,
  passengerName: "Ada",
  seats: { quiet: true, table: false, window: false, power: false },
  signer: "vault",
};
const ticket = (utn: string, savedAtIso = "2027-01-01T10:00:00.000Z"): WalletTicket => ({
  utn,
  corridorLabel: "PAD -> CDF",
  fareDisplay: "£45.20",
  watermark: "TEST",
  payloadHex: "ab".repeat(116),
  savedAtIso,
  trip,
});

describe("moving a ticket between the wallet and the vault", () => {
  // admits: algorithmic: the vault stores columns and a notes string, so every wallet field must come back through them.
  test("keeps every field through a round trip", () => {
    const original = ticket("ABCDEFGH123");
    const withBasket: WalletTicket = { ...original, basketId: "basket-1" };
    const row = toSaved(withBasket)!;
    expect(row).toMatchObject({ utn: "ABCDEFGH123", originCrs: "PAD", destCrs: "CDF", travelDate: "2027-01-12", farePence: 4520 });
    expect(fromSaved(row)).toEqual(withBasket);
    const ended: WalletTicket = { ...original, ended: { how: "refunded", paidBackPence: pence(4020) } };
    const endedRow = toSaved(ended)!;
    expect(endedRow.ended).toEqual({ how: "refunded", paidBackPence: 4020 });
    expect(JSON.parse(endedRow.meta)).not.toHaveProperty("ended");
    expect(fromSaved(endedRow)).toEqual(ended);
    // An ended claim hidden inside meta text is ignored unless the vault row carries ended.
    expect(fromSaved({ ...toSaved(original)!, meta: JSON.stringify({ ...JSON.parse(toSaved(original)!.meta), ended: { how: "ended" } }) })).toEqual(original);
  });

  // admits: algorithmic: merge must upgrade a live device copy to ended from the vault, and never revert an ended device copy back to live.
  test("merges ended state monotonically in either direction", () => {
    const live = ticket("AAAAAAAAAA1", "2027-01-02T00:00:00.000Z");
    const changed: NonNullable<WalletTicket["ended"]> = { how: "changed", replacedBy: "BBBBBBBBBB2" };
    const endedOnVault: WalletTicket = { ...live, savedAtIso: "2027-01-05T00:00:00.000Z", ended: changed };
    expect(mergeTickets([live], [endedOnVault])).toEqual([{ ...live, ended: changed }]);

    const endedOnDevice: WalletTicket = { ...live, ended: { how: "refunded", paidBackPence: pence(4020) } };
    expect(mergeTickets([endedOnDevice], [live])).toEqual([endedOnDevice]);
  });

  // admits: algorithmic: a ticket the vault cannot hold must be left out, not sent to be refused with the rest of its batch.
  test("leaves out a specimen and a ticket whose number is not a UTN", () => {
    const { trip: _trip, ...specimen } = ticket("ABCDEFGH123");
    expect(toSaved(specimen)).toBeNull();
    expect(toSaved(ticket("short"))).toBeNull();
    expect(fromSaved({ ...toSaved(ticket("ABCDEFGH123"))!, meta: "not json" })).toBeNull();
  });

  // admits: algorithmic: batches and the merge decide what is sent and what is shown.
  test("batches only what the vault lacks, and shows each ticket once, newest first", () => {
    const device = Array.from({ length: 14 }, (_, i) => ticket(`TKT${String(i).padStart(8, "0")}`));
    const batches = unsavedBatches(device, new Set(["TKT00000000"]));
    expect(batches.map((batch) => batch.length)).toEqual([IMPORT_BATCH, 1]);
    expect(batches.flat().some(({ utn }) => utn === "TKT00000000")).toBe(false);
    const merged = mergeTickets([ticket("AAAAAAAAAA1", "2027-01-02T00:00:00.000Z")], [
      ticket("AAAAAAAAAA1", "2027-01-05T00:00:00.000Z"),
      ticket("BBBBBBBBBB2", "2027-01-03T00:00:00.000Z"),
    ]);
    expect(merged.map(({ utn }) => utn)).toEqual(["BBBBBBBBBB2", "AAAAAAAAAA1"]);
    expect(merged[1]?.savedAtIso).toBe("2027-01-02T00:00:00.000Z");
  });

  // admits: algorithmic: tickets bought together share a basketId and must list in chronological travel order while separate purchases remain newest first.
  test("orders tickets bought in the same basket by travel time, and other purchases newest first", () => {
    const outward: WalletTicket = {
      ...ticket("OUTWARD0001", "2027-01-02T10:00:00.000Z"),
      basketId: "ret-1",
      trip: { ...trip, from: "PAD", to: "PNZ", date: "2027-01-12", departure: "10:00" },
    };
    const inbound: WalletTicket = {
      ...ticket("INBOUND0001", "2027-01-02T10:00:01.000Z"),
      basketId: "ret-1",
      trip: { ...trip, from: "PNZ", to: "PAD", date: "2027-01-12", departure: "16:00" },
    };
    const olderSingle = ticket("OLDER000001", "2027-01-01T10:00:00.000Z");
    const newerSingle = ticket("NEWER000001", "2027-01-03T10:00:00.000Z");
    // Input arrives newest-first (as saveOfflineTicket stores it).
    expect(mergeTickets([newerSingle, inbound, outward, olderSingle], []).map(({ utn }) => utn)).toEqual([
      "NEWER000001",
      "OUTWARD0001",
      "INBOUND0001",
      "OLDER000001",
    ]);
    // Split across device and vault, the basket still orders outward before return.
    expect(mergeTickets([inbound], [outward, olderSingle]).map(({ utn }) => utn)).toEqual([
      "OUTWARD0001",
      "INBOUND0001",
      "OLDER000001",
    ]);
  });

  // admits: algorithmic: verifies meta JSON round-trip of dual OUT/RET barcodes and deterministic multi-passenger basket ordering.
  test("keeps returnPayloadHex through vault round trip and orders multi-passenger basket cleanly", () => {
    const returnHex = "cd".repeat(116);
    const withReturn: WalletTicket = {
      ...ticket("RETPAIR0001", "2027-01-02T10:00:00.000Z"),
      basketId: "party-1",
      returnPayloadHex: returnHex,
      trip: { ...trip, couponType: "return", passengerIndex: 0, routeDescription: "Any Permitted" },
    };
    const row = toSaved(withReturn)!;
    expect(fromSaved(row)).toEqual(withReturn);

    const adult2: WalletTicket = {
      ...ticket("RETPAIR0002", "2027-01-02T10:00:01.000Z"),
      basketId: "party-1",
      returnPayloadHex: returnHex,
      trip: { ...trip, couponType: "return", passengerIndex: 1 },
    };
    const child: WalletTicket = {
      ...ticket("RETPAIR0003", "2027-01-02T10:00:02.000Z"),
      basketId: "party-1",
      returnPayloadHex: returnHex,
      trip: { ...trip, couponType: "return", adults: 0, children: 1, passengerIndex: 2 },
    };
    expect(mergeTickets([child, adult2, withReturn], []).map(({ utn }) => utn)).toEqual([
      "RETPAIR0001",
      "RETPAIR0002",
      "RETPAIR0003",
    ]);
  });
});
