import { describe, expect, test } from "bun:test";
import {
  createFeedMonitor,
  observeBeat,
  readFeedHealth,
  setFeedEnabled,
  type FeedMonitor,
} from "../src/feed-health.ts";

const T0 = Date.UTC(2027, 0, 12, 9, 0, 0);
const SEC = 1000;

function hear(monitor: FeedMonitor, at: number, sequence?: number, sentAt = at): void {
  observeBeat(monitor, { feed: "td", sentAt, receivedAt: at, areas: ["D3"] });
  observeBeat(monitor, { feed: "darwin", sentAt, receivedAt: at, ...(sequence === undefined ? {} : { sequence }) });
}

function liveMonitor(sequence = 100): FeedMonitor {
  const monitor = createFeedMonitor({ mode: "live" });
  hear(monitor, T0, sequence);
  return monitor;
}

describe("stale-feed detector", () => {
  // admits: algorithmic: a wrong bound or clock leaves a dead feed showing as live.
  test("a 46 s silence turns live/fresh into live/stale, and 45 s does not", () => {
    const monitor = liveMonitor();
    expect(readFeedHealth(monitor, T0 + 45 * SEC)).toMatchObject({ mode: "live", health: "fresh", lastFreshAt: T0 });
    expect(readFeedHealth(monitor, T0 + 46 * SEC)).toMatchObject({
      mode: "live",
      health: "stale",
      reason: "heartbeat-silence",
      lastFreshAt: T0,
      feedsStale: ["td", "darwin"],
    });
  });

  // admits: algorithmic: one healthy feed must not mask another that died.
  test("Darwin going quiet is stale even while train describers keep talking", () => {
    const monitor = liveMonitor();
    for (let s = 5; s <= 50; s += 5) {
      observeBeat(monitor, { feed: "td", sentAt: T0 + s * SEC, receivedAt: T0 + s * SEC, areas: ["D3"] });
    }
    expect(readFeedHealth(monitor, T0 + 50 * SEC)).toMatchObject({ health: "stale", feedsStale: ["darwin"] });
  });

  // admits: algorithmic: recovery on the first message, or on one burst, would hide the outage.
  test("recovery takes two spaced fresh heartbeats", () => {
    const monitor = liveMonitor();
    expect(readFeedHealth(monitor, T0 + 46 * SEC).health).toBe("stale");
    hear(monitor, T0 + 50 * SEC, 101);
    expect(readFeedHealth(monitor, T0 + 50 * SEC).health).toBe("stale");
    hear(monitor, T0 + 50 * SEC + 20, 102);
    expect(readFeedHealth(monitor, T0 + 51 * SEC).health).toBe("stale");
    hear(monitor, T0 + 55 * SEC, 103);
    expect(readFeedHealth(monitor, T0 + 55 * SEC)).toMatchObject({ health: "fresh", lastFreshAt: T0 + 55 * SEC });
  });

  // admits: algorithmic: beats either side of a second outage are not consecutive.
  test("a second silence between the two heartbeats starts the count again", () => {
    const monitor = liveMonitor();
    hear(monitor, T0 + 60 * SEC, 101);
    hear(monitor, T0 + 120 * SEC, 102);
    expect(readFeedHealth(monitor, T0 + 120 * SEC).health).toBe("stale");
    hear(monitor, T0 + 125 * SEC, 103);
    expect(readFeedHealth(monitor, T0 + 125 * SEC).health).toBe("fresh");
  });

  // admits: algorithmic: traffic that repeats an old timestamp is a frozen upstream, not a live one.
  test("messages that keep arriving with a frozen source clock go stale and stay stale", () => {
    const monitor = liveMonitor();
    for (let s = 5; s <= 60; s += 5) hear(monitor, T0 + s * SEC, 100 + s / 5, T0);
    expect(readFeedHealth(monitor, T0 + 60 * SEC)).toMatchObject({ health: "stale", lastFreshAt: T0 });
    hear(monitor, T0 + 65 * SEC, 113);
    expect(readFeedHealth(monitor, T0 + 65 * SEC).health).toBe("stale");
    hear(monitor, T0 + 70 * SEC, 114);
    expect(readFeedHealth(monitor, T0 + 70 * SEC).health).toBe("fresh");
  });

  // admits: algorithmic: a lost Darwin message must reach the passenger as a warning.
  test("a skipped sequence number that never arrives is one gap and goes stale", () => {
    const monitor = liveMonitor(100);
    hear(monitor, T0 + 1 * SEC, 104);
    expect(readFeedHealth(monitor, T0 + 2 * SEC)).toMatchObject({ health: "fresh", sequenceGapCount: 0 });
    hear(monitor, T0 + 7 * SEC, 105);
    expect(readFeedHealth(monitor, T0 + 7 * SEC)).toMatchObject({
      mode: "live",
      health: "stale",
      reason: "sequence-gap",
      sequenceGapCount: 1,
    });
    hear(monitor, T0 + 8 * SEC, 106);
    expect(readFeedHealth(monitor, T0 + 8 * SEC).health).toBe("stale");
    hear(monitor, T0 + 13 * SEC, 107);
    expect(readFeedHealth(monitor, T0 + 13 * SEC)).toMatchObject({ health: "fresh", sequenceGapCount: 1 });
  });

  // admits: algorithmic: the marketplace topic reorders messages, so arrival order alone is not loss.
  test("reordered, repeated and wrapped sequence numbers are not gaps", () => {
    const monitor = liveMonitor(9_999_997);
    hear(monitor, T0 + 1 * SEC, 9_999_999);
    hear(monitor, T0 + 2 * SEC, 9_999_998);
    hear(monitor, T0 + 3 * SEC, 1);
    hear(monitor, T0 + 4 * SEC, 0);
    hear(monitor, T0 + 5 * SEC, 1);
    hear(monitor, T0 + 6 * SEC, 2);
    expect(readFeedHealth(monitor, T0 + 20 * SEC)).toMatchObject({ health: "fresh", sequenceGapCount: 0 });
  });

  // admits: algorithmic: a restarted publisher numbers from zero, which must not open ten million holes.
  test("a sequence reset counts as one gap and tracking resumes from the new number", () => {
    const monitor = liveMonitor(5_000_000);
    hear(monitor, T0 + 1 * SEC, 0);
    expect(readFeedHealth(monitor, T0 + 1 * SEC)).toMatchObject({ health: "stale", sequenceGapCount: 1 });
    hear(monitor, T0 + 6 * SEC, 1);
    hear(monitor, T0 + 11 * SEC, 2);
    expect(readFeedHealth(monitor, T0 + 11 * SEC)).toMatchObject({ health: "fresh", sequenceGapCount: 1 });
  });

  // admits: algorithmic: terminal states and the way back from them.
  test("five minutes without a feed, or the switch turned off, is unavailable", () => {
    const monitor = createFeedMonitor({ mode: "live" });
    expect(readFeedHealth(monitor, T0)).toMatchObject({ health: "unavailable", reason: "connecting", lastFreshAt: null });
    hear(monitor, T0, 1);
    expect(readFeedHealth(monitor, T0).health).toBe("fresh");
    expect(readFeedHealth(monitor, T0 + 301 * SEC)).toMatchObject({ health: "unavailable", reason: "disconnected" });
    hear(monitor, T0 + 310 * SEC, 2);
    expect(readFeedHealth(monitor, T0 + 310 * SEC).health).toBe("unavailable");
    hear(monitor, T0 + 315 * SEC, 3);
    expect(readFeedHealth(monitor, T0 + 315 * SEC).health).toBe("fresh");
    setFeedEnabled(monitor, false);
    hear(monitor, T0 + 320 * SEC, 4);
    expect(readFeedHealth(monitor, T0 + 320 * SEC)).toMatchObject({ health: "unavailable", reason: "disabled" });
  });

  // admits: algorithmic: one quiet signalling area must be named without condemning the rest.
  test("a silent describer is listed while the feed as a whole stays fresh", () => {
    const monitor = liveMonitor();
    observeBeat(monitor, { feed: "td", sentAt: T0, receivedAt: T0, areas: ["Y1"] });
    for (let s = 5; s <= 400; s += 5) hear(monitor, T0 + s * SEC, 100 + s / 5);
    expect(readFeedHealth(monitor, T0 + 400 * SEC)).toMatchObject({ health: "fresh", areasStale: ["Y1"] });
  });

  // admits: integration: a misconfigured consumer must not be able to present a replay as live.
  test("one simulated frame makes a live monitor read simulated for good", () => {
    const monitor = liveMonitor();
    observeBeat(monitor, { feed: "td", sentAt: T0 + SEC, receivedAt: T0 + SEC, areas: ["D3"], simulated: true });
    hear(monitor, T0 + 2 * SEC, 101);
    expect(readFeedHealth(monitor, T0 + 2 * SEC).mode).toBe("simulated");
  });
});
