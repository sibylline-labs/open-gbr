import { afterEach, describe, expect, test } from "bun:test";
import { confirmEmailVerification, startEmailVerification } from "../src/lib/open-letter.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A web Worker that issues one attempt on `start` and records what `confirm` is sent. */
function worker() {
  const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ path, body });
    return Response.json({ data: path.endsWith("/start") ? { attempt: "01MB959S7D07GWEDBPK8V7J5T3" } : { token: "t" } });
  }) as typeof fetch;
  return sent;
}

describe("open letter email verification", () => {
  // admits: boundary-io: a confirm that leaves out the attempt start issued is refused by the campaign Worker, and nothing else here would notice.
  test.each(["participate", "withdraw"] as const)("confirms a %s code with the attempt that start returned", async (purpose) => {
    const sent = worker();
    const started = await startEmailVerification("ada@example.com", purpose);
    await confirmEmailVerification("ada@example.com", "123456", purpose, started.attempt);
    expect(sent.map((s) => s.path)).toEqual(["/api/open-letter/verify/start", "/api/open-letter/verify/confirm"]);
    expect(sent[1]!.body).toEqual({ email: "ada@example.com", code: "123456", purpose, attempt: started.attempt });
  });
});
