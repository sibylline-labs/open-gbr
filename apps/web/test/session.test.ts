import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { accountQuery, sessionCheck } from "../src/lib/account.ts";

type Known = ReturnType<QueryClient["getQueryData"]>;
const passenger = (userId: string) => ({ userId, email: null, passkeys: [] });

const service = spyOn(globalThis, "fetch");
/** What the check says when `known` was the passenger and the service answers `now`. */
const ask = async (known: Known, now: Known) => {
  service.mockImplementation((async () => Response.json({ account: now })) as unknown as typeof fetch);
  const client = new QueryClient();
  client.setQueryData<unknown>(accountQuery.queryKey, known);
  return sessionCheck(client)();
};

describe("asking whether the same passenger is still signed in", () => {
  afterAll(() => void service.mockRestore());

  // admits: algorithmic: "nobody known" and "nobody signed in" compare as equal, which would send a passenger's needs on no evidence.
  test("says yes only for a passenger who was known and is still the one", async () => {
    expect(await ask(passenger("a"), passenger("a"))).toBe(true);
    expect(await ask(passenger("a"), passenger("b"))).toBe(false);
    expect(await ask(passenger("a"), null)).toBe(false);
    expect(await ask(null, null)).toBe(false);
    expect(await ask(undefined, null)).toBe(false);
  });
});
