import { describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import {
  applyDelta,
  CompactEnvelope,
  createWireDecoder,
  LiveEnvelope,
  type LiveDelta,
  type LiveSnapshot,
} from "../../packages/live-rail/src/index.ts";
import { LiveAreaReply, LiveHealthReply, LiveTrainReply } from "../../apps/live-ingest/src/contract.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { INTERNAL_GATEWAY, insideGateway, internalGateway } from "./support/drivers.ts";

const readEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(LiveEnvelope));
const readCompactEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(CompactEnvelope));
const decodeEnvelope = Schema.decodeUnknownSync(LiveEnvelope);

async function mcpCall(
  gateway: ReturnType<typeof insideGateway>,
  id: number,
  method: string,
  params?: unknown,
): Promise<{ readonly status: number; readonly body: any }> {
  const res = await gateway.fetch("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const boot = (settings: Record<string, string> = {}): Promise<TopologyHandle> =>
  startTopology({
    workers: [
      { appDir: "apps/gateway", secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b" } },
      { appDir: "apps/live-ingest", vars: settings },
    ],
    drivers: [internalGateway],
  });

/** Collects what a viewer is sent through the gateway until `count` frames have come. */
async function watch(topology: TopologyHandle, search: string, count: number) {
  const url = new URL(`/v1/live/stream${search}`, topology.url);
  url.protocol = "ws:";
  const headers = { "MF-Route-Override": INTERNAL_GATEWAY, "cf-connecting-ip": "203.0.113.9" };
  const socket = new WebSocket(url, { headers } as never);
  socket.binaryType = "arraybuffer";
  const frames: (LiveSnapshot | LiveDelta)[] = [];
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  socket.addEventListener("message", ({ data }) => {
    frames.push(readEnvelope(typeof data === "string" ? data : new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(data)))));
    if (frames.length === count) resolve();
  });
  socket.addEventListener("close", () => reject(new Error(`the stream closed after ${frames.length} frames`)));
  await promise;
  return { socket, frames };
}

describe("live engine container behind the gateway in workerd", () => {
  // admits: integration: only real workerd with the built image shows that an upgrade, a stream and a cached read survive gateway -> Worker -> Durable Object -> container.
  test("streams, reads and refuses through every hop", async () => {
    const topology = await boot();
    try {
      const gateway = insideGateway(topology);
      const snapshotReply = await gateway.fetch("/v1/live/snapshot");
      expect(snapshotReply.status).toBe(200);
      expect(snapshotReply.headers.get("cache-control")).toBe("public, s-maxage=3");
      const national = readEnvelope(await snapshotReply.text());
      expect(national.trains.length).toBeGreaterThan(20);
      expect(national.feed).toMatchObject({ mode: "simulated", health: "fresh" });

      const area = national.trains.flatMap(({ berths }) => berths)[0]!.area;
      const started = performance.now();
      const { socket, frames } = await watch(topology, `?area=${area}`, 4);
      const [first, ...deltas] = frames as [LiveSnapshot, ...LiveDelta[]];
      expect(first.kind).toBe("snapshot");
      expect(first.berths.length).toBeGreaterThan(0);
      expect(deltas.reduce<LiveSnapshot | null>((view, delta) => view && applyDelta(view, delta), first)).not.toBeNull();
      expect(performance.now() - started).toBeGreaterThan(1_900);

      // What the page asks for: one part of the map, packed.
      const { from } = national.trains.find(({ segment }) => segment !== null)!.segment!;
      const box = [from.lon - 0.1, from.lat - 0.1, from.lon + 0.1, from.lat + 0.1].map((degrees) => degrees.toFixed(4)).join(",");
      const { socket: mapSocket, frames: packed } = await watch(topology, `?bbox=${box}&frames=gzip`, 3);
      const [part, ...moves] = packed as [LiveSnapshot, ...LiveDelta[]];
      expect(part.scope.kind).toBe("bbox");
      expect(part.trains.length).toBeWithin(1, national.trains.length);
      expect(moves.reduce<LiveSnapshot | null>((view, delta) => view && applyDelta(view, delta), part)).not.toBeNull();
      mapSocket.close();

      // Compact dictionary-encoded packed stream through every hop.
      const compactUrl = new URL(`/v1/live/stream?bbox=${box}&frames=gzip-compact`, topology.url);
      compactUrl.protocol = "ws:";
      const compactSocket = new WebSocket(compactUrl, {
        headers: { "MF-Route-Override": INTERNAL_GATEWAY, "cf-connecting-ip": "203.0.113.9" },
      } as never);
      compactSocket.binaryType = "arraybuffer";
      const compactFrames: ReturnType<typeof readCompactEnvelope>[] = [];
      const compactDone = Promise.withResolvers<void>();
      compactSocket.addEventListener("message", ({ data }) => {
        const text = typeof data === "string" ? data : new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(data)));
        compactFrames.push(readCompactEnvelope(text));
        if (compactFrames.length === 3) compactDone.resolve();
      });
      compactSocket.addEventListener("close", () =>
        compactDone.reject(new Error(`the compact stream closed after ${compactFrames.length} frames`)),
      );
      await compactDone.promise;
      const decoder = createWireDecoder();
      const compactHeld = compactFrames.reduce<LiveSnapshot | null>((view, frame) => decoder.apply(view, frame), null);
      expect(compactHeld).not.toBeNull();
      expect(compactHeld!.scope.kind).toBe("bbox");
      expect(compactHeld!.trains.length).toBeWithin(1, national.trains.length);
      compactSocket.close();

      const diagram = Schema.decodeUnknownSync(LiveAreaReply)(await (await gateway.fetch(`/v1/live/areas/${area}`)).json());
      expect(diagram.schematic.nodes.length).toBeGreaterThan(1);
      const train = await gateway.fetch(`/v1/live/trains/${encodeURIComponent(national.trains[0]!.id)}`);
      expect(Schema.decodeUnknownSync(LiveTrainReply)(await train.json()).calls.length).toBeGreaterThan(1);

      // Streamable HTTP /mcp live tools and resource against the real live-ingest container.
      const mcpHealth = await mcpCall(gateway, 1, "resources/read", { uri: "open-gbr://live/health" });
      expect(mcpHealth.status).toBe(200);
      expect(Schema.decodeUnknownSync(LiveHealthReply)(JSON.parse(mcpHealth.body.result.contents[0].text)).feed).toMatchObject({
        mode: "simulated",
        health: "fresh",
      });

      const mcpNational = await mcpCall(gateway, 2, "tools/call", { name: "rail_live_trains", arguments: {} });
      expect(mcpNational.body.result.isError).toBe(false);
      expect(decodeEnvelope(mcpNational.body.result.structuredContent).trains.length).toBeGreaterThan(20);

      const mcpArea = await mcpCall(gateway, 3, "tools/call", { name: "rail_live_trains", arguments: { area } });
      expect(mcpArea.body.result.isError).toBe(false);
      const areaSnap = decodeEnvelope(mcpArea.body.result.structuredContent);
      expect(areaSnap.scope).toEqual({ kind: "area", area });
      expect(areaSnap.berths.length).toBeGreaterThan(0);

      const mcpBbox = await mcpCall(gateway, 4, "tools/call", { name: "rail_live_trains", arguments: { bbox: box } });
      expect(mcpBbox.body.result.isError).toBe(false);
      expect(decodeEnvelope(mcpBbox.body.result.structuredContent).scope.kind).toBe("bbox");

      const mcpDetail = await mcpCall(gateway, 5, "tools/call", {
        name: "rail_live_train_detail",
        arguments: { train: national.trains[0]!.id },
      });
      expect(mcpDetail.body.result.isError).toBe(false);
      expect(Schema.decodeUnknownSync(LiveTrainReply)(mcpDetail.body.result.structuredContent).calls.length).toBeGreaterThan(1);

      const mcpSignals = await mcpCall(gateway, 6, "tools/call", {
        name: "rail_live_signals",
        arguments: { areaId: area },
      });
      expect(mcpSignals.body.result.isError).toBe(false);
      expect(Schema.decodeUnknownSync(LiveAreaReply)(mcpSignals.body.result.structuredContent).schematic.nodes.length).toBeGreaterThan(1);

      // The same address may hold ten streams. The refusal must keep its header all the way back.
      const others = await Promise.all(Array.from({ length: 9 }, () => watch(topology, "", 1)));
      const refused = await fetch(new URL("/v1/live/stream", topology.url), {
        headers: {
          "MF-Route-Override": INTERNAL_GATEWAY,
          "cf-connecting-ip": "203.0.113.9",
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      expect(refused.status).toBe(429);
      expect(refused.headers.get("x-live-fallback")).toBe("poll");
      expect(await refused.json()).toMatchObject({ code: "live_stream_full" });
      for (const { socket: open } of [{ socket }, ...others]) open.close();
    } finally {
      await topology.dispose();
    }
  });

  // admits: integration: the switch is a Worker setting, so only the deployed shape shows that it reaches the container.
  test("switched off, starts no container and says so", async () => {
    const topology = await boot({ LIVE_INGEST_ENABLED: "false" });
    try {
      const gateway = insideGateway(topology);
      const refused = await gateway.fetch("/v1/live/snapshot");
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ code: "live_ingest_disabled" });
      const health = await gateway.fetch("/v1/live/health");
      expect(Schema.decodeUnknownSync(LiveHealthReply)(await health.json()).feed).toMatchObject({
        health: "unavailable",
        reason: "disabled",
      });

      const mcpHealth = await mcpCall(gateway, 10, "resources/read", { uri: "open-gbr://live/health" });
      expect(Schema.decodeUnknownSync(LiveHealthReply)(JSON.parse(mcpHealth.body.result.contents[0].text)).feed).toMatchObject({
        health: "unavailable",
        reason: "disabled",
      });
      const mcpDisabled = await mcpCall(gateway, 11, "tools/call", { name: "rail_live_trains", arguments: {} });
      expect(mcpDisabled.body.result.isError).toBe(true);
      expect(mcpDisabled.body.result.structuredContent.error.status).toBe(503);
    } finally {
      await topology.dispose();
    }
  });
});
