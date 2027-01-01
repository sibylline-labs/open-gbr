/** What the wallet asks the gateway for when a passenger changes a ticket. */
import { afterEach, expect, spyOn, test } from "bun:test";
import { quoteChange } from "../src/lib/aftercare.ts";

const fetched = spyOn(globalThis, "fetch");
afterEach(() => void fetched.mockRestore());

const on = (dayOffset: number) =>
  ({ train: { departure: { time: "00:12", dayOffset } }, fare: { ticketCode: "SDS", travelClass: "standard" } }) as never;

// admits: boundary-io: the gateway looks for the train on the day it leaves, and a search late one night lists trains of the next.
test("asks for a train by the day it leaves", async () => {
  fetched.mockImplementation((async () => Response.json({ data: {} })) as never);
  const ticket = { payloadHex: "A", trip: {} } as never;
  await quoteChange(ticket, { date: "2027-01-31", selection: on(1), serviceId: undefined });
  await quoteChange(ticket, { date: "2027-01-31", selection: on(0), serviceId: undefined });
  const sent = fetched.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(sent.map(({ date }) => date)).toEqual(["2027-02-01", "2027-01-31"]);
  // Who is travelling is on the ledger, and the gateway refuses a request that says.
  expect(Object.keys(sent[0]).toSorted()).toEqual(["barcode233", "date", "departs", "ticketCode", "travelClass"]);
});
