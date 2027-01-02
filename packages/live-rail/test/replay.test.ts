import { describe, expect, test } from "bun:test";
import {
  areasFromLondon,
  applyDelta,
  CompactEnvelope,
  createLiveRail,
  createReplay,
  createWireDecoder,
  createWireEncoder,
  scopeDelta,
  type LiveScope,
  type LiveSnapshot,
} from "../src/index.ts";
import * as Schema from "effect/Schema";

const SEC = 1000;
const MIN = 60 * SEC;
const WINTER = Date.UTC(2027, 0, 12, 9, 0, 0);
const SUMMER = Date.UTC(2027, 6, 6, 22, 30, 0);

describe("GB corridor replay", () => {
  // admits: integration: the pack is the only proof that codecs, reducer, health and wire work together.
  test("two hours at one tick a second stay clean, simulated and fresh, and deltas track the snapshot", () => {
    const replay = createReplay({ startAt: WINTER });
    const rail = createLiveRail({ mode: "live", reference: replay.reference });
    const rejected = replay.advanceTo(WINTER).flatMap((frame) => rail.ingest(frame));
    rail.drain(WINTER);
    const scopes: LiveScope[] = [
      { kind: "gb" },
      { kind: "area", area: "D1" },
      { kind: "bbox", west: -2, south: 51, east: 0, north: 53 },
    ];
    let held: (LiveSnapshot | null)[] = scopes.map((scope) => rail.snapshot(WINTER, scope));
    const decodeCompact = Schema.decodeUnknownSync(Schema.fromJsonString(CompactEnvelope));
    const encoders = scopes.map(() => createWireEncoder());
    const decoders = scopes.map(() => createWireDecoder());
    let compactHeld: (LiveSnapshot | null)[] = scopes.map((scope, i) =>
      decoders[i]!.apply(null, decodeCompact(JSON.stringify(encoders[i]!.snapshot(rail.snapshot(WINTER, scope))))),
    );
    const unhealthy = new Set<string>();
    const seen = { late: new Set<string>(), queued: 0, possessions: new Set<string>(), unmatched: 0, doubled: 0 };

    const end = WINTER + 120 * MIN;
    for (let now = WINTER + SEC; now <= end; now += SEC) {
      for (const frame of replay.advanceTo(now)) rejected.push(...rail.ingest(frame));
      const delta = rail.drain(now);
      if (delta.feed.mode !== "simulated" || delta.feed.health !== "fresh" || delta.feed.areasStale.length > 0) {
        unhealthy.add(JSON.stringify(delta.feed));
      }
      held = held.map((view, i) => view && applyDelta(view, scopeDelta(delta, scopes[i]!)));
      compactHeld = compactHeld.map((view, i) => {
        const encoded = JSON.stringify(encoders[i]!.delta(scopeDelta(delta, scopes[i]!)));
        return decoders[i]!.apply(view, decodeCompact(encoded));
      });
      if (now % MIN !== 0) continue;
      for (const { description, kind } of rail.state.berths.values()) if (kind === "possession") seen.possessions.add(description);
      for (const train of rail.snapshot(now).trains) {
        if (train.rid === null) seen.unmatched++;
        if ((train.minutesLate ?? 0) >= 10 && train.reason !== null) seen.late.add(train.headcode.slice(0, 2));
        const areas = train.berths.map(({ area }) => area);
        if (new Set(areas).size !== areas.length) seen.doubled++;
        const { signal, ahead } = rail.train(train.id)!;
        if (signal?.state === "danger" && ahead?.kind === "train" && ahead.berthsAway === 1) seen.queued++;
      }
    }

    expect(rejected).toEqual([]);
    expect(rail.state.unmatched).toBe(0);
    expect([...unhealthy]).toEqual([]);
    expect(held).toEqual(scopes.map((scope) => rail.snapshot(end, scope)));
    expect(compactHeld).toEqual(held);
    expect([seen.unmatched, seen.doubled]).toEqual([0, 0]);
    expect(seen.queued).toBeGreaterThan(0);
    expect([...seen.possessions].toSorted()).toEqual(["-T3-", "BLOK", "SHUT"]);
    // Every corridor has a train late enough to claim for, with a reason to show.
    for (const corridor of [["1B", "1L"], ["1S", "1E"], ["1H", "1A", "1G", "1R"]]) {
      expect(corridor.some((letters) => seen.late.has(letters))).toBe(true);
    }
    // Finished trains are forgotten, so the picture does not grow all day.
    expect(rail.state.trains.size).toBeLessThan(150);
  }, 120_000);

  // admits: algorithmic: a server ticking unevenly must not invent or lose messages.
  test("frames do not depend on how time is cut into calls, and sequence numbers have no holes", () => {
    const whole = createReplay({ startAt: WINTER });
    const pieces = createReplay({ startAt: WINTER });
    const all = [...whole.advanceTo(WINTER), ...whole.advanceTo(WINTER + 20 * MIN)];
    const cut = pieces.advanceTo(WINTER);
    for (let now = WINTER, i = 0; now < WINTER + 20 * MIN; i++) {
      now = Math.min(WINTER + 20 * MIN, now + (i % 7) * 1300 + 250);
      cut.push(...pieces.advanceTo(now));
    }
    expect(Bun.hash(JSON.stringify(cut))).toBe(Bun.hash(JSON.stringify(all)));
    const sequences = all.flatMap(({ feed, payload }) =>
      feed === "darwin" ? [Number((payload as { properties: { PushPortSequence: { string: string } } }).properties.PushPortSequence.string)] : [],
    );
    expect(sequences).toEqual(sequences.map((_, i) => i));
  });

  // admits: integration: summer time shifts every feed differently, and trains here run past midnight.
  test("a summer night keeps TRUST, Darwin and the describers in step", () => {
    const replay = createReplay({ startAt: SUMMER });
    const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
    const now = SUMMER + 45 * MIN;
    const rejected = [...replay.advanceTo(SUMMER), ...replay.advanceTo(now)].flatMap((frame) => rail.ingest(frame));
    expect(rejected).toEqual([]);
    expect(rail.health(now)).toMatchObject({ mode: "simulated", health: "fresh", sequenceGapCount: 0 });
    rail.drain(now);
    const running = rail.snapshot(now).trains.map(({ id }) => rail.state.trains.get(id)!);
    expect(running.length).toBeGreaterThan(50);
    for (const train of running) {
      const reports = train.calls.flatMap(({ arrival, pass, departure }) => [arrival, pass, departure]);
      const heard = reports.flatMap((report) => (report?.isActual ? [report.at!] : []));
      expect(heard.every((at) => at <= now)).toBe(true);
      const { at: trustAt } = train.trust;
      if (trustAt !== null) expect(heard.some((at) => Math.abs(at - trustAt) <= MIN)).toBe(true);
    }
  });

  // admits: integration: real corridors have loops, junctions and two directions, unlike the unit cases.
  test("every learned area draws from London outwards, with nothing in the place of anything else", () => {
    const replay = createReplay({ startAt: WINTER });
    const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
    for (const frame of replay.advanceTo(WINTER)) rail.ingest(frame);
    const areas = [...rail.state.graph.berths.keys()];
    expect(areas.length).toBeGreaterThan(25);
    for (const area of areas) {
      const { nodes, edges, links, width, height } = rail.schematic(area);
      const exits = [...new Map(links.map((link) => [`${link.berth} ${link.area}`, link])).values()];
      const placed = [...nodes, ...exits];
      expect(new Set(placed.map(({ x, y }) => `${x},${y}`)).size).toBe(placed.length);
      expect(edges.length).toBeGreaterThan(0);
      expect(links.length).toBeGreaterThan(0);
      expect(placed.every(({ x, y }) => x >= 0 && x < width && y >= 0 && y < height)).toBe(true);

      const here = areasFromLondon(area)!;
      const [nearer, further] = [exits.filter((exit) => areasFromLondon(exit.area)! < here), exits.filter((exit) => areasFromLondon(exit.area)! > here)];
      expect(nearer.length + further.length).toBe(exits.length);
      for (const { berth, x } of nearer) expect(x).toBeLessThan(nodes.find((node) => node.berth === berth)!.x);
      for (const { berth, x } of further) expect(x).toBeGreaterThan(nodes.find((node) => node.berth === berth)!.x);
    }
  });

  // admits: integration: a route bit shares its bitmap with the signals, so a slip in either shows up as a route set for nobody.
  test("a route is only ever set for the train about to take it, past a signal that has cleared", () => {
    const replay = createReplay({ startAt: WINTER });
    const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
    const areas = ["D1", "D3", "R2"];
    let set = 0;
    for (let now = WINTER; now < WINTER + 20 * MIN; now += 1_000) {
      for (const frame of replay.advanceTo(now)) rail.ingest(frame);
      for (const area of areas) {
        const { berths, routes, signals } = rail.snapshot(now, { kind: "area", area });
        const since = new Map(berths.map((berth) => [berth.berth, berth.since]));
        for (const { from, to } of routes.filter(({ isSet }) => isSet)) {
          set++;
          // Just after the train has gone through, the route is still on its way to being released.
          if (since.has(to) && now - since.get(to)! <= 10_000) continue;
          expect(since.has(from)).toBe(true);
          expect(signals.find(({ berth }) => berth === from)?.state ?? "clear").toBe("clear");
        }
      }
    }
    expect(set).toBeGreaterThan(1_000);
  }, 30_000);

  // admits: integration: 24-hour cadence, forecast slippage, knock-on headway delays, and block/signal safety only interact across a full multi-corridor replay.
  test("a full day always has a train late enough for Delay Repay, including 30+ minute delays, without breaking safety", () => {
    const replay = createReplay({ startAt: WINTER });
    const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
    const rejected = replay.advanceTo(WINTER).flatMap((frame) => rail.ingest(frame));
    rail.drain(WINTER);

    const seen = new Set<string>();
    const ge15 = new Set<string>();
    const ge30 = new Set<string>();
    let zeroMinutes = 0;

    for (let m = 0; m < 24 * 60; m++) {
      const now = WINTER + m * MIN;
      for (const frame of replay.advanceTo(now)) rejected.push(...rail.ingest(frame));
      rail.drain(now);
      let activeGe15 = 0;
      for (const train of rail.snapshot(now).trains) {
        seen.add(train.id);
        const late = train.minutesLate ?? 0;
        if (late >= 15) {
          ge15.add(train.id);
          if (train.reason !== null) activeGe15++;
        }
        if (late >= 30) ge30.add(train.id);
      }
      if (activeGe15 === 0) zeroMinutes++;
    }

    expect(rejected).toEqual([]);
    expect(rail.state.unmatched).toBe(0);
    expect(zeroMinutes).toBe(0);
    expect(ge30.size).toBeGreaterThan(0);
    expect(ge15.size).toBeLessThanOrEqual(Math.ceil(seen.size / 20));
  }, 120_000);
});
