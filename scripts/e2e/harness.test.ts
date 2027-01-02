import { describe, expect, test } from "bun:test";
import { MiniflareCoreError } from "miniflare";
import { bindWithPortRetry, isAddressInUseError } from "./harness.ts";

describe("E2E harness port retry helpers", () => {
  // admits: algorithmic: classifies Miniflare and POSIX address-in-use errors without swallowing unrelated startup failures.
  test("isAddressInUseError matches only address-in-use failures", () => {
    expect(
      isAddressInUseError(
        new MiniflareCoreError("ERR_ADDRESS_IN_USE", "Address already in use (127.0.0.1:8787)."),
      ),
    ).toBe(true);
    expect(isAddressInUseError(Object.assign(new Error("listen failed"), { code: "EADDRINUSE" }))).toBe(true);
    expect(isAddressInUseError(new Error("Address already in use"))).toBe(true);
    expect(isAddressInUseError(new MiniflareCoreError("ERR_VALIDATION", "bad config"))).toBe(false);
    expect(isAddressInUseError(new Error("unexpected crash"))).toBe(false);
    expect(isAddressInUseError("ERR_ADDRESS_IN_USE")).toBe(false);
  });

  // admits: algorithmic: retries only on address-in-use collisions, allocates a fresh port each attempt, and fails closed on exhaustion or other errors.
  test("bindWithPortRetry retries collisions and fails fast on other errors", async () => {
    const ports = [41001, 41002, 41003];
    const seen: number[] = [];
    const result = await bindWithPortRetry(
      () => ports.shift()!,
      async (port) => {
        seen.push(port);
        if (seen.length < 3) {
          throw new MiniflareCoreError("ERR_ADDRESS_IN_USE", `Address already in use (127.0.0.1:${port}).`);
        }
        return port;
      },
      3,
    );
    expect(result).toBe(41003);
    expect(seen).toEqual([41001, 41002, 41003]);

    const otherCalls: number[] = [];
    await expect(
      bindWithPortRetry(
        () => 42001,
        async (port) => {
          otherCalls.push(port);
          throw new Error("boom");
        },
        3,
      ),
    ).rejects.toThrow("boom");
    expect(otherCalls).toEqual([42001]);

    let exhaustedCalls = 0;
    await expect(
      bindWithPortRetry(
        () => 43000 + exhaustedCalls,
        async (port) => {
          exhaustedCalls += 1;
          throw new MiniflareCoreError("ERR_ADDRESS_IN_USE", `Address already in use (127.0.0.1:${port}).`);
        },
        2,
      ),
    ).rejects.toThrow("Address already in use");
    expect(exhaustedCalls).toBe(2);
  });
});
