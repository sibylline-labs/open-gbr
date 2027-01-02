import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createWireEncoder, scopeDelta, type LiveScope, type LiveSnapshot } from "@open-gbr/live-rail";
import type { ServerWebSocket } from "bun";
import { createLiveFeed, type LiveFeed, type LivePicture } from "../src/lib/live-feed.ts";
import { createLiveService } from "./live-service.ts";

const T0 = Date.UTC(2026, 11, 30, 12);
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  setSystemTime();
});

interface Server {
  readonly origin: string;
  /** Paths asked for, oldest first. */
  readonly asked: string[];
  readonly sockets: Set<ServerWebSocket<undefined>>;
}

/** Answers as the web Worker does. `snapshot` and `stream` say what each request gets. */
function serve(snapshot: () => Response | Promise<Response>, stream: "accept" | "refuse"): Server {
  const asked: string[] = [];
  const sockets = new Set<ServerWebSocket<undefined>>();
  const server = Bun.serve({
    port: 0,
    fetch(request, self) {
      const { pathname, search } = new URL(request.url);
      asked.push(pathname.replace("/api/live/", "") + search);
      if (!pathname.endsWith("/stream")) return snapshot();
      if (stream === "accept" && self.upgrade(request)) return undefined;
      return new Response(null, { status: 429, headers: { "x-live-fallback": "poll" } });
    },
    websocket: { open: (socket) => void sockets.add(socket), close: (socket) => void sockets.delete(socket), message() {} },
  });
  closers.push(() => void server.stop(true));
  return { origin: server.url.origin, asked, sockets };
}

function follow(origin: string, startReplay: Parameters<typeof createLiveFeed>[0]["startReplay"] = () => expect.unreachable()): {
  readonly feed: LiveFeed;
  readonly until: (is: (picture: LivePicture) => boolean) => Promise<LivePicture>;
} {
  const feed = createLiveFeed({ origin, startReplay });
  closers.push(feed.stop);
  feed.start();
  return {
    feed,
    until: (is) =>
      new Promise((resolve) => {
        const look = (): void => {
          if (!is(feed.getPicture())) return;
          forget();
          resolve(feed.getPicture());
        };
        const forget = feed.subscribe(look);
        look();
      }),
  };
}

const refusal = () => Response.json({ code: "live_ingest_disabled", detail: "Switched off" }, { status: 503 });

describe("the live feed client", () => {
  // admits: boundary-io: a real socket and real JSON carry the deltas, and one that goes missing must not leave the picture quietly wrong.
  test("holds what the service holds, and starts again when it misses a delta", async () => {
    const service = createLiveService(T0, "live");
    const encoder = createWireEncoder();
    const server = serve(() => Response.json(service.snapshot()), "accept");
    const { feed, until } = follow(server.origin);
    const send = (ms: number): void => {
      const text = JSON.stringify(encoder.delta(scopeDelta(service.advance(ms), { kind: "gb" })));
      for (const socket of server.sockets) socket.send(text);
    };
    await until(({ snapshot }) => snapshot !== null);
    while (server.sockets.size === 0) await Bun.sleep(5);
    // The mock HTTP snapshot carries no compact dictionary; send a compact snapshot on socket open as the engine does.
    for (const socket of server.sockets) socket.send(JSON.stringify(encoder.snapshot(service.snapshot())));
    await until(({ link }) => link === "stream");
    for (let i = 0; i < 5; i++) send(60_000);
    const { snapshot } = await until((picture) => picture.snapshot?.seq === service.snapshot().seq);
    expect(snapshot!.trains).toEqual(service.snapshot().trains);
    expect(feed.getPicture().link).toBe("stream");
    expect(feed.now()).toBeGreaterThanOrEqual(service.now());

    service.advance(60_000);
    send(60_000);
    const again = await until((picture) => picture.snapshot?.seq === service.snapshot().seq);
    expect(again.snapshot!.trains).toEqual(service.snapshot().trains);
    expect(server.asked).toEqual(["snapshot", "stream?frames=gzip-compact", "snapshot"]);
  });

  // admits: boundary-io: frames unpack out of step with their arrival, and one applied early would be taken for a gap.
  test("reads packed frames in the order they came, large and small", async () => {
    const service = createLiveService(T0, "live");
    const encoder = createWireEncoder();
    const server = serve(() => Response.json(service.snapshot()), "accept");
    const { until } = follow(server.origin);
    while (server.sockets.size === 0) await Bun.sleep(5);
    const [socket] = server.sockets;
    socket!.send(Bun.gzipSync(JSON.stringify(encoder.snapshot(service.snapshot()))));
    for (let i = 0; i < 20; i++) {
      socket!.send(Bun.gzipSync(JSON.stringify(encoder.delta(scopeDelta(service.advance(i % 2 === 0 ? 60_000 : 1_000), { kind: "gb" })))));
    }
    const { snapshot, link } = await until((picture) => picture.snapshot?.seq === service.snapshot().seq);
    expect({ link, trains: snapshot!.trains }).toEqual({ link: "stream", trains: service.snapshot().trains });
    expect(server.asked).toEqual(["snapshot", "stream?frames=gzip-compact"]);
  });

  // admits: boundary-io: each move of the map opens a new stream, and must neither blank the map nor fetch the same trains twice.
  test("moves to another part of the map without losing the picture or asking for a snapshot", async () => {
    const service = createLiveService(T0, "live");
    const encoder = createWireEncoder();
    const box: LiveScope = { kind: "bbox", west: -1.5, south: 51, east: 0, north: 52 };
    const server = serve(() => Response.json(service.snapshot()), "accept");
    const { feed, until } = follow(server.origin);
    while (server.sockets.size === 0) await Bun.sleep(5);
    const [first] = server.sockets;
    first!.send(JSON.stringify(encoder.snapshot(service.snapshot())));
    const before = await until(({ link }) => link === "stream");
    const links = new Set<string>();
    feed.subscribe(() => void links.add(feed.getPicture().link));

    feed.setScope(box);
    expect(feed.getPicture()).toBe(before);
    while (server.sockets.has(first!) || server.sockets.size === 0) await Bun.sleep(5);
    const boxEncoder = createWireEncoder();
    for (const socket of server.sockets) socket.send(JSON.stringify(boxEncoder.snapshot(service.snapshot(box))));
    const { snapshot } = await until((picture) => picture.snapshot?.scope.kind === "bbox");
    expect(snapshot!.trains.length).toBeWithin(1, before.snapshot!.trains.length);
    expect([...links]).toEqual(["stream"]);
    expect(server.asked).toEqual(["snapshot", "stream?frames=gzip-compact", "stream?bbox=-1.5,51,0,52&frames=gzip-compact"]);

    // A signalling area is another drawing altogether, so nothing is carried over to it.
    feed.setScope({ kind: "area", area: "D1" });
    expect(feed.getPicture()).toEqual({ snapshot: null, link: "connecting" });
  });

  // admits: boundary-io: a refused upgrade reaches a browser as a socket that never opens, with no status to read.
  test("asks again every few seconds when the socket is refused", async () => {
    const service = createLiveService(T0, "live");
    const server = serve(() => {
      service.advance(1_000);
      return Response.json(service.snapshot());
    }, "refuse");
    const { until } = follow(server.origin);
    const first = await until(({ snapshot }) => snapshot !== null);
    const second = await until(({ snapshot }) => snapshot !== first.snapshot);
    expect(second.link).toBe("poll");
    expect(server.asked).toEqual(["snapshot", "stream?frames=gzip-compact", "snapshot"]);
  }, 10_000);

  // admits: boundary-io: the replay may stand in only for a service that has never answered, whether it refuses or sends something unreadable.
  test.each([
    ["is switched off", refusal],
    ["sends something else", () => Response.json({ kind: "snapshot", trains: "none" })],
  ])("plays the replay when the service %s", async (_, reply) => {
    const server = serve(reply, "refuse");
    const replayed = createLiveService(T0, "simulated").snapshot();
    const scopes: LiveScope[] = [];
    let isStopped = false;
    const { feed, until } = follow(server.origin, (scope, onSnapshot) => {
      scopes.push(scope);
      queueMicrotask(() => onSnapshot(replayed));
      return { setScope: (next) => void scopes.push(next), readTrain: async () => null, readArea: async () => null, stop: () => void (isStopped = true) };
    });
    const { snapshot, link } = await until((picture) => picture.snapshot !== null);
    expect({ link, mode: snapshot!.feed.mode }).toEqual({ link: "replay", mode: "simulated" });
    feed.setScope({ kind: "area", area: "Y8" });
    expect(scopes).toEqual([{ kind: "gb" }, { kind: "area", area: "Y8" }]);
    feed.stop();
    expect(isStopped).toBe(true);
  });

  // admits: boundary-io: once real trains have been shown, an outage must leave them there to go stale, never swap in invented ones.
  test("keeps the last real picture when the service goes away", async () => {
    const service = createLiveService(T0, "live");
    let isUp = true;
    const server = serve(() => (isUp ? Response.json(service.snapshot()) : refusal()), "accept");
    const { feed, until } = follow(server.origin);
    while (server.sockets.size === 0) await Bun.sleep(5);
    isUp = false;
    for (const socket of server.sockets) socket.close();
    const { snapshot } = await until(({ link }) => link === "lost");
    expect(snapshot!.trains).toEqual((service.snapshot() satisfies LiveSnapshot).trains);

    // Nor when the page leaves the feed and comes back to it, or asks for a place it has not seen.
    feed.stop();
    feed.start();
    expect((await until(({ link }) => link === "lost")).snapshot).toBe(snapshot);
    feed.setScope({ kind: "area", area: "Y8" });
    expect(await until(({ link }) => link === "lost")).toEqual({ snapshot: null, link: "lost" });
  }, 10_000);

  // admits: boundary-io: a service that takes the request and never answers looks, to a browser, like one that is only slow.
  test("does not go on connecting when a service it knows stops answering", async () => {
    const service = createLiveService(T0, "live");
    const held = Promise.withResolvers<Response>();
    let isHung = false;
    const server = serve(() => (isHung ? held.promise : Response.json(service.snapshot())), "accept");
    const { feed, until } = follow(server.origin);
    const { snapshot } = await until((picture) => picture.snapshot !== null);
    isHung = true;
    feed.stop();
    feed.start();
    expect(feed.getPicture().link).toBe("connecting");
    expect(await until(({ link }) => link === "lost")).toEqual({ snapshot, link: "lost" });
    held.resolve(refusal());
  }, 10_000);

  // admits: boundary-io: the page has two clocks and the service a third, and data must never look newer than it is, nor good data old.
  test("ages the picture by the service's clock, whatever the device's says", async () => {
    // The service is two hours ahead of this device.
    const service = createLiveService(Math.ceil(Date.now() / 1_000) * 1_000 + 2 * 3_600_000, "live");
    const ahead = createLiveService(service.now() + 3_600_000, "simulated").snapshot();
    let isUp = false;
    const server = serve(() => (isUp ? Response.json(service.snapshot()) : refusal()), "refuse");
    const { feed, until } = follow(server.origin, (_, onSnapshot) => {
      queueMicrotask(() => onSnapshot(ahead));
      return { setScope() {}, readTrain: async () => null, readArea: async () => null, stop() {} };
    });
    await until(({ link }) => link === "replay");
    const age = () => feed.now() - service.now();
    expect(age()).toBeGreaterThanOrEqual(3_600_000);

    // The replay's clock goes with the replay.
    isUp = true;
    feed.stop();
    feed.start();
    await until(({ link }) => link === "poll");
    expect(age()).toBeWithin(0, 5_000);

    // Out of sight, or asleep, for ten minutes, and the service has gone.
    isUp = false;
    feed.stop();
    setSystemTime(Date.now() + 600_000);
    feed.start();
    await until(({ link }) => link === "lost");
    expect(age()).toBeWithin(600_000, 605_000);
  }, 10_000);

  // admits: boundary-io: an unknown place index on a compact stream must close and resync from a fresh snapshot instead of throwing or blanking the map.
  test("resyncs from a fresh snapshot when a compact delta references an unknown place index", async () => {
    const service = createLiveService(T0, "live");
    const encoder = createWireEncoder();
    const server = serve(() => Response.json(service.snapshot()), "accept");
    const { until } = follow(server.origin);
    while (server.sockets.size === 0) await Bun.sleep(5);
    const [socket] = server.sockets;
    const snap = encoder.snapshot(service.snapshot());
    socket!.send(JSON.stringify(snap));
    await until(({ link }) => link === "stream");
    socket!.send(
      JSON.stringify({
        kind: "delta",
        v: 1,
        at: snap.at + 1_000,
        base: snap.seq,
        seq: snap.seq + 1,
        scope: snap.scope,
        feed: snap.feed,
        trains: [{ id: "bad", headcode: "1Z99", berths: [], segment: { from: [999, snap.at + 1_000] } }],
      }),
    );
    await until(() => server.asked.filter((path) => path === "snapshot").length >= 2);
    expect(server.asked.slice(0, 3)).toEqual(["snapshot", "stream?frames=gzip-compact", "snapshot"]);
  }, 10_000);
});
