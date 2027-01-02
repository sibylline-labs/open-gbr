import { afterEach, describe, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import * as Schema from "effect/Schema";
import {
  applyDelta,
  CompactEnvelope,
  createLiveRail,
  createWireDecoder,
  LiveEnvelope,
  type LiveDelta,
  type LiveRail,
  type LiveSnapshot,
} from "@open-gbr/live-rail";
import { createIntake } from "../engine/intake.ts";
import { createEngineLogger } from "../engine/log.ts";
import { LiveAreaReply } from "../src/contract.ts";
import { serveEngine, type EngineLimits, type EngineServer } from "../engine/server.ts";

const T0 = Date.UTC(2027, 0, 12, 9, 0, 0);
const readArea = Schema.decodeUnknownSync(Schema.fromJsonString(LiveAreaReply));
const readEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(LiveEnvelope));
const readCompactEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(CompactEnvelope));

let clock = T0;
let engine: EngineServer;
let rail: LiveRail;
const lines: Record<string, unknown>[] = [];

function start(limits: Partial<EngineLimits> = {}): void {
  clock = T0;
  lines.length = 0;
  rail = createLiveRail({ mode: "simulated" });
  const log = createEngineLogger((line) => void lines.push(JSON.parse(line)));
  engine = serveEngine({ rail, log, port: 0, now: () => clock, limits });
}
afterEach(() => engine.stop());

const step = (from: string, to: string, headcode = "1A23"): void => {
  const CA_MSG = { time: String(clock), area_id: "D1", from, to, descr: headcode };
  rail.ingest({ feed: "td", receivedAt: clock, payload: [{ CA_MSG }], simulated: true });
};

const settle = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(5);
};

interface Viewer {
  readonly socket: WebSocket;
  readonly frames: (LiveSnapshot | LiveDelta)[];
}

async function watch(search = "", ip = "203.0.113.1"): Promise<Viewer> {
  const url = new URL(`/v1/live/stream${search}`, engine.url);
  url.protocol = "ws:";
  const socket = new WebSocket(url, { headers: { "cf-connecting-ip": ip } } as never);
  const frames: Viewer["frames"] = [];
  socket.addEventListener("message", (event) => void frames.push(readEnvelope(event.data)));
  await settle(() => frames.length > 0);
  return { socket, frames };
}

/** The browser's WebSocket hides why it was refused, so this asks for the upgrade by hand. */
function askToUpgrade(search = "", ip = "203.0.113.1") {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: Record<string, unknown> }>((resolve, reject) => {
    const headers = {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      "cf-connecting-ip": ip,
    };
    const asked = httpRequest(new URL(`/v1/live/stream${search}`, engine.url), { headers }, (reply) => {
      const chunks: Buffer[] = [];
      reply.on("data", (chunk: Buffer) => chunks.push(chunk));
      reply.on("end", () =>
        resolve({ status: reply.statusCode!, headers: reply.headers, body: JSON.parse(Buffer.concat(chunks).toString()) }),
      );
    });
    asked.on("upgrade", (_reply, socket) => {
      socket.destroy();
      resolve({ status: 101, headers: {}, body: {} });
    });
    asked.on("error", reject);
    asked.end();
  });
}

const get = (path: string): Promise<Response> => fetch(new URL(path, engine.url));

describe("connection caps", () => {
  // admits: integration: the cap, the refusal a proxy must pass on and the poll it points to only meet on a real socket.
  test("a viewer over the cap is sent to the cached snapshot, which still answers", async () => {
    start({ clients: 2 });
    const first = await watch("", "203.0.113.1");
    await watch("", "203.0.113.2");

    const refused = await askToUpgrade("", "203.0.113.3");
    expect(refused.status).toBe(429);
    expect(refused.headers["x-live-fallback"]).toBe("poll");
    expect(refused.headers["content-type"]).toContain("application/problem+json");
    expect(refused.body.code).toBe("live_stream_full");

    const snapshot = await get("/v1/live/snapshot");
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get("cache-control")).toBe("public, s-maxage=3");
    expect(readEnvelope(await snapshot.text()).kind).toBe("snapshot");

    engine.tick();
    engine.tick();
    expect(lines).toEqual([expect.objectContaining({ event: "live.streams_refused", refused: 1, viewers: 2 })]);

    first.socket.close();
    await settle(() => engine.viewers() === 1);
    expect((await askToUpgrade("", "203.0.113.3")).status).toBe(101);
  });

  // admits: boundary-io: one address filling the service is an abuse case the total cap does not see.
  test("one address is capped on its own, and gets its place back when it leaves", async () => {
    start({ perIp: 1 });
    const { socket } = await watch("", "203.0.113.1");
    expect((await askToUpgrade("", "203.0.113.1")).status).toBe(429);
    expect((await askToUpgrade("", "203.0.113.2")).status).toBe(101);
    socket.close();
    await settle(() => engine.viewers() === 0);
    expect((await askToUpgrade("", "203.0.113.1")).status).toBe(101);
  });

  // admits: boundary-io: slow readers hold their backlog in this process, which has 1 GiB for everyone.
  test("no new viewer is taken while the unread backlog is over its limit", async () => {
    start({ bufferedBytes: -1 });
    expect((await askToUpgrade()).status).toBe(429);
  });
});

describe("broadcast", () => {
  // admits: integration: one frame a second whatever arrives is the cost ceiling, and only the socket shows what was sent.
  test("a hundred steps in one second reach a viewer as one delta", async () => {
    start();
    const viewer = await watch("?area=D1");
    for (let berth = 0; berth < 100; berth++) step(String(berth).padStart(4, "0"), String(berth + 1).padStart(4, "0"));
    clock += 1_000;
    engine.tick();
    await settle(() => viewer.frames.length > 1);
    await Bun.sleep(30);
    expect(viewer.frames.map(({ kind }) => kind)).toEqual(["snapshot", "delta"]);
    const occupied = viewer.frames[1]!.berths.filter(({ description }) => description !== null);
    expect(occupied.map(({ berth }) => berth)).toEqual(["0100"]);
  });

  // admits: integration: a viewer joining between two broadcasts must still hold an unbroken chain.
  test("a late viewer's snapshot and deltas join up, and match a fresh snapshot", async () => {
    start();
    step("0001", "0003");
    engine.tick();
    step("0003", "0005");
    const viewer = await watch("?area=D1");
    for (const [from, to] of [["0005", "0007"], ["0007", "0009"], ["0009", "0011"]] as const) {
      clock += 1_000;
      step(from, to);
      engine.tick();
    }
    await settle(() => viewer.frames.length === 4);
    const [snapshot, ...deltas] = viewer.frames as [LiveSnapshot, ...LiveDelta[]];
    const held = deltas.reduce<LiveSnapshot | null>((view, delta) => view && applyDelta(view, delta), snapshot);
    const fresh = readEnvelope(await (await get("/v1/live/snapshot?area=D1")).text());
    expect(held).toEqual(fresh as LiveSnapshot);
    expect(held?.berths.map(({ berth }) => berth)).toEqual(["0011"]);
  });

  // admits: integration: only a real socket shows that a compressed frame arrives whole, and holds what the plain one does.
  test("a viewer that asks for gzip is sent the same frames in fewer bytes", async () => {
    start();
    for (let berth = 0; berth < 40; berth++) step(String(berth).padStart(4, "0"), String(berth + 100).padStart(4, "0"), `1A${10 + berth}`);
    engine.tick();
    const plain = await watch("?area=D1");
    const url = new URL("/v1/live/stream?area=D1&frames=gzip", engine.url);
    url.protocol = "ws:";
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    const packed: Uint8Array<ArrayBuffer>[] = [];
    socket.addEventListener("message", ({ data }) => void packed.push(new Uint8Array(data as ArrayBuffer)));
    await settle(() => packed.length > 0);
    step("0100", "0101", "1A10");
    clock += 1_000;
    engine.tick();
    await settle(() => packed.length > 1 && plain.frames.length > 1);
    const unpacked = packed.map((bytes) => new TextDecoder().decode(Bun.gunzipSync(bytes)));
    expect(unpacked.map((text) => readEnvelope(text))).toEqual(plain.frames);
    expect(packed[0]!.length).toBeLessThan(unpacked[0]!.length / 5);
    expect((await get("/v1/live/snapshot?frames=gzip")).status).toBe(400);
  });

  // admits: boundary-io: shared compact topics must keep early and late joiners in sync over a real WebSocket.
  test("a viewer asking for gzip-compact gets identical hydrated frames, including when joining late", async () => {
    start();
    const watchCompact = async (search: string) => {
      const url = new URL(`/v1/live/stream${search}`, engine.url);
      url.protocol = "ws:";
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      const rawFrames: Uint8Array<ArrayBuffer>[] = [];
      socket.addEventListener("message", ({ data }) => void rawFrames.push(new Uint8Array(data as ArrayBuffer)));
      await settle(() => rawFrames.length > 0);
      return { socket, rawFrames };
    };
    for (let berth = 0; berth < 40; berth++) step(String(berth).padStart(4, "0"), String(berth + 100).padStart(4, "0"), `1A${10 + berth}`);
    engine.tick();
    const plain = await watch("?area=D1");
    const early = await watchCompact("?area=D1&frames=gzip-compact");

    step("0100", "0101", "1A10");
    clock += 1_000;
    engine.tick();
    await settle(() => early.rawFrames.length > 1 && plain.frames.length > 1);

    // Late joiner connects after tick 1; its opening snapshot must carry the full table for tick 2.
    const late = await watchCompact("?area=D1&frames=gzip-compact");
    step("0101", "0102", "1A10");
    step("0500", "0501", "2Z99");
    clock += 1_000;
    engine.tick();
    await settle(() => early.rawFrames.length > 2 && late.rawFrames.length > 1 && plain.frames.length > 2);

    const earlyDecoder = createWireDecoder();
    let earlyHeld: LiveSnapshot | null = null;
    for (const bytes of early.rawFrames) {
      earlyHeld = earlyDecoder.apply(earlyHeld, readCompactEnvelope(new TextDecoder().decode(Bun.gunzipSync(bytes))));
    }
    const lateDecoder = createWireDecoder();
    let lateHeld: LiveSnapshot | null = null;
    for (const bytes of late.rawFrames) {
      lateHeld = lateDecoder.apply(lateHeld, readCompactEnvelope(new TextDecoder().decode(Bun.gunzipSync(bytes))));
    }
    const fresh = readEnvelope(await (await get("/v1/live/snapshot?area=D1")).text()) as LiveSnapshot;
    expect(earlyHeld).toEqual(fresh);
    expect(lateHeld).toEqual(fresh);
    expect((await get("/v1/live/snapshot?frames=gzip-compact")).status).toBe(400);
    early.socket.close();
    late.socket.close();
    plain.socket.close();
  });

  // admits: boundary-io: a viewer of one area must not be sent another area's berths.
  test("each viewer hears only its own scope", async () => {
    start();
    const [area, elsewhere] = [await watch("?area=D1"), await watch("?area=Y9")];
    step("0001", "0003");
    engine.tick();
    await settle(() => area.frames.length > 1 && elsewhere.frames.length > 1);
    expect(area.frames[1]!.berths.map(({ berth }) => berth)).toEqual(["0003"]);
    expect(elsewhere.frames[1]!.berths).toHaveLength(0);
  });
});

describe("intake", () => {
  // admits: integration: a feed that changes its layout stops moving trains without failing, and this line is the only sign.
  test("reports what it could not read once, with a count and no contents", () => {
    start();
    const intake = createIntake(rail, createEngineLogger((line) => void lines.push(JSON.parse(line))));
    for (let i = 0; i < 3; i++) intake.take({ feed: "td", receivedAt: T0, payload: [{ XX_MSG: { secret: "contents" } }] });
    intake.report();
    intake.report();
    const reports = lines.filter(({ event }) => event === "live.frames_refused");
    expect(reports).toEqual([expect.objectContaining({ feed: "td", count: 3 })]);
    expect(JSON.stringify(reports)).not.toContain("contents");
  });
});

describe("reads", () => {
  // admits: boundary-io: provenance has to travel on every reply, and the route decides what a miss looks like.
  test("areas, trains and health carry their provenance, and a miss is a problem document", async () => {
    start();
    step("0001", "0003");
    const area = readArea(await (await get("/v1/live/areas/D1")).text());
    expect(area.schematic.nodes.map(({ berth }) => berth).toSorted()).toEqual(["0001", "0003"]);
    expect(area.feed.mode).toBe("simulated");

    const id = [...rail.state.trains.keys()][0]!;
    const train = await (await get(`/v1/live/trains/${encodeURIComponent(id)}`)).json();
    expect(train).toMatchObject({ id, headcode: "1A23", feed: { mode: "simulated" } });

    const health = await get("/v1/live/health");
    expect(await health.json()).toMatchObject({ at: T0, feed: { mode: "simulated", health: "unavailable" } });

    for (const path of ["/v1/live/areas/ZZ", "/v1/live/trains/none", "/v1/live/else"]) {
      const missing = await get(path);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("content-type")).toContain("application/problem+json");
    }
  });

  // admits: boundary-io: the query is public input and its refusal is part of the contract.
  test.each(["?area=D1&train=x", "?area=d1", "?bbox=1,2,3", "?bbox=2,52,1,53", "?bbox=10,10,11,11", "?zoom=4", "?frames=zip"])(
    "refuses %s on both the snapshot and the stream",
    async (search) => {
      start();
      expect((await get(`/v1/live/snapshot${search}`)).status).toBe(400);
      expect((await askToUpgrade(search)).status).toBe(400);
    },
  );
});
