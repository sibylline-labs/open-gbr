import { afterEach, describe, expect, test } from "bun:test";
import type { RailReference } from "@open-gbr/live-rail";
import { keepReference, loadReference } from "../engine/feeds/reference.ts";
import { createEngineLogger } from "../engine/log.ts";

const LOGIN = { username: "me@example.org", password: "hunter2-hunter2" };
const FILES = {
  CORPUS: { TIPLOCDATA: [{ NLC: 870100, STANOX: "73000", TIPLOC: "PADTON", "3ALPHA": "PAD", UIC: " ", NLCDESC: "PADDINGTON", NLCDESC16: " " }] },
  SMART: { BERTHDATA: [{ TD: "D3", FROMBERTH: "0001", TOBERTH: "0003", STANOX: "73000", EVENT: "D", PLATFORM: "", STEPTYPE: "B", BERTHOFFSET: "+30" }] },
};
type FileName = keyof typeof FILES;

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** Answers as Network Rail does: a login at one address, and the file at another. */
function serve(reply: (type: FileName) => Response): { readonly address: string; readonly loginsSeenByStore: (string | null)[] } {
  const loginsSeenByStore: (string | null)[] = [];
  const store = Bun.serve({
    port: 0,
    fetch: (request) => {
      loginsSeenByStore.push(request.headers.get("authorization"));
      return reply(new URL(request.url).pathname.slice(1) as FileName);
    },
  });
  const portal = Bun.serve({
    port: 0,
    fetch: (request) =>
      request.headers.get("authorization") === `Basic ${btoa(`${LOGIN.username}:${LOGIN.password}`)}`
        ? Response.redirect(new URL(`/${new URL(request.url).searchParams.get("type")}`, store.url).href, 302)
        : Response.json({ message: "Unauthorized" }, { status: 401 }),
  });
  closers.push(() => void store.stop(true), () => void portal.stop(true));
  return { address: `${portal.url}files`, loginsSeenByStore };
}

describe("reference files", () => {
  // admits: boundary-io: the files come packed, from another address than the one that takes the login, and that one must not be sent it.
  test.each([
    ["a gzip file", (type: FileName) => new Response(Bun.gzipSync(JSON.stringify(FILES[type])))],
    ["a compressed reply", (type: FileName) => new Response(Bun.gzipSync(JSON.stringify(FILES[type])), { headers: { "content-encoding": "gzip" } })],
    ["plain JSON", (type: FileName) => Response.json(FILES[type])],
  ])("reads %s and keeps the login to Network Rail", async (_name, reply) => {
    const { address, loginsSeenByStore } = serve(reply);
    const reference = await loadReference(LOGIN, address);
    expect(reference.anchorOf("D3", "0001")).toEqual({ tiploc: "PADTON", platform: null });
    expect(loginsSeenByStore).toEqual([null, null]);
  });

  // admits: boundary-io: a sign-in page or an emptied file comes with a 200, and would take every train off the map.
  test.each([
    ["is refused", () => new Response("no", { status: 503 })],
    ["is a web page", () => new Response("<html></html>")],
    ["has no rows", () => Response.json({ TIPLOCDATA: [], BERTHDATA: [] })],
  ])("fails when a file %s", async (_name, reply) => {
    await expect(loadReference(LOGIN, serve(reply).address)).rejects.toThrow();
  });

  // admits: algorithmic: an outage must neither lose the reference in use nor stop the next day's from being fetched.
  test("tries sooner after a failure, daily after a success, and keeps what it had", async () => {
    const lines: string[] = [];
    const used: RailReference[] = [];
    const waits: number[] = [];
    const good = await loadReference(LOGIN, serve((type) => Response.json(FILES[type])).address);
    const outcomes = [null, null, good, null, good];
    const { promise: held, resolve: hold } = Promise.withResolvers<void>();
    const tried = keepReference({
      log: createEngineLogger((line) => void lines.push(line)),
      load: async () => {
        const outcome = outcomes.shift();
        if (!outcome) throw new Error(`refused ${LOGIN.password}`);
        return outcome;
      },
      use: (reference) => void used.push(reference),
      wait: async (ms) => {
        waits.push(ms);
        if (outcomes.length > 0) return;
        hold();
        await new Promise(() => {});
      },
    });
    await tried;
    await held;
    expect(waits.map((ms) => ms / 1_000)).toEqual([5, 10, 86_400, 5, 86_400]);
    expect(used).toEqual([good, good]);
    expect(lines.join()).toContain("live.reference_loaded");
    expect(lines.join()).not.toContain(LOGIN.password);
  });
});
