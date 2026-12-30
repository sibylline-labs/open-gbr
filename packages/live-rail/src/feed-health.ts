/**
 * Decides whether live data may be called live. A feed is stale after 45 s without a fresh
 * heartbeat, or once a Darwin sequence number is lost, and earns `fresh` back with two heartbeats.
 */
import * as Schema from "effect/Schema";
import { FeedName } from "./feeds/frame.ts";

/** Longest silence before a feed is stale. */
export const SILENCE_LIMIT_MS = 45_000;
/** Longest silence before the whole service is unavailable. */
export const DISCONNECT_LIMIT_MS = 300_000;
/**
 * Messages closer together than this are one heartbeat. It is longer than the 3 s edge cache, so a
 * client that polls always gets to see a stale spell.
 */
export const HEARTBEAT_MS = 5_000;
/** How long a missing sequence number may turn up late. The marketplace topic reorders messages. */
export const REORDER_GRACE_MS = 5_000;
/** Describers send their own heartbeat far less often than the feed as a whole. */
export const AREA_SILENCE_LIMIT_MS = 360_000;
/** Darwin numbers messages 0 to 9,999,999 and wraps. */
export const SEQUENCE_MODULUS = 10_000_000;
const RECOVERY_HEARTBEATS = 2;
/** A jump beyond this is a renumbered publisher, not a run of lost messages. */
const MAX_SEQUENCE_JUMP = 1_000;

export const FeedMode = Schema.Literals(["live", "simulated"]);
export type FeedMode = typeof FeedMode.Type;

const provenance = {
  mode: FeedMode,
  /** Lost runs of Darwin sequence numbers since the monitor started. */
  sequenceGapCount: Schema.Int,
  /** Train describer areas that have gone quiet. */
  areasStale: Schema.Array(Schema.String),
  feedsStale: Schema.Array(FeedName),
};

/** Travels on every snapshot and delta, so no consumer can show rail data without its provenance. */
export const FeedHealth = Schema.Union([
  Schema.Struct({ ...provenance, health: Schema.Literal("fresh"), lastFreshAt: Schema.Int }),
  Schema.Struct({
    ...provenance,
    health: Schema.Literal("stale"),
    reason: Schema.Literals(["heartbeat-silence", "sequence-gap"]),
    lastFreshAt: Schema.NullOr(Schema.Int),
  }),
  Schema.Struct({
    ...provenance,
    health: Schema.Literal("unavailable"),
    reason: Schema.Literals(["connecting", "disconnected", "disabled"]),
    lastFreshAt: Schema.NullOr(Schema.Int),
  }),
]);
export type FeedHealth = typeof FeedHealth.Type;

type Phase =
  | { readonly health: "fresh" }
  | { readonly health: "stale"; readonly reason: "heartbeat-silence" | "sequence-gap" }
  | { readonly health: "unavailable"; readonly reason: "connecting" | "disconnected" };

interface FeedPulse {
  /** Newest source timestamp heard, never later than the clock that received it. */
  lastAt: number | null;
  countedAt: number | null;
  /** Heartbeats since the feed last failed. */
  heartbeats: number;
}

export interface FeedMonitor {
  mode: FeedMode;
  enabled: boolean;
  phase: Phase;
  lastFreshAt: number | null;
  sequenceGapCount: number;
  nextSequence: number | null;
  /** Missing sequence numbers and when each was first missed. */
  readonly holes: Map<number, number>;
  readonly required: readonly FeedName[];
  readonly pulses: Map<FeedName, FeedPulse>;
  readonly areas: Map<string, number>;
}

export interface FeedMonitorOptions {
  readonly mode: FeedMode;
  /** Feeds that must all be heard for the data to be fresh. TRUST has a planned weekly outage. */
  readonly required?: readonly FeedName[];
}

export interface Beat {
  readonly feed: FeedName;
  /** The publisher's own timestamp. A frozen upstream repeats it, and that is not a heartbeat. */
  readonly sentAt: number;
  readonly receivedAt: number;
  readonly sequence?: number | null;
  readonly areas?: readonly string[];
  readonly simulated?: boolean;
}

export function createFeedMonitor(options: FeedMonitorOptions): FeedMonitor {
  return {
    mode: options.mode,
    enabled: true,
    phase: { health: "unavailable", reason: "connecting" },
    lastFreshAt: null,
    sequenceGapCount: 0,
    nextSequence: null,
    holes: new Map(),
    required: options.required ?? ["td", "darwin"],
    pulses: new Map(),
    areas: new Map(),
  };
}

function pulseOf(monitor: FeedMonitor, feed: FeedName): FeedPulse {
  let pulse = monitor.pulses.get(feed);
  if (!pulse) monitor.pulses.set(feed, (pulse = { lastAt: null, countedAt: null, heartbeats: 0 }));
  return pulse;
}

/** Only the feeds at fault have to earn their heartbeats again. */
function fail(
  monitor: FeedMonitor,
  reason: "heartbeat-silence" | "sequence-gap",
  atFault: readonly FeedPulse[],
): void {
  for (const pulse of atFault) {
    pulse.heartbeats = 0;
    pulse.countedAt = null;
  }
  if (monitor.phase.health !== "unavailable") monitor.phase = { health: "stale", reason };
}

const isSilent = (pulse: FeedPulse, now: number, limit = SILENCE_LIMIT_MS): boolean =>
  pulse.lastAt === null || now - pulse.lastAt > limit;

/** Counts each run of numbers that outlived the grace period as one gap. */
function expireHoles(monitor: FeedMonitor, now: number): void {
  const lost = [...monitor.holes].filter(([, since]) => now - since > REORDER_GRACE_MS).map(([sequence]) => sequence);
  if (lost.length === 0) return;
  const missing = new Set(lost);
  for (const sequence of lost) {
    monitor.holes.delete(sequence);
    if (!missing.has((sequence + SEQUENCE_MODULUS - 1) % SEQUENCE_MODULUS)) monitor.sequenceGapCount++;
  }
  fail(monitor, "sequence-gap", [pulseOf(monitor, "darwin")]);
}

function advance(monitor: FeedMonitor, now: number): void {
  if (!monitor.enabled) return;
  expireHoles(monitor, now);
  const pulses = monitor.required.map((feed) => pulseOf(monitor, feed));
  if (pulses.every((pulse) => pulse.lastAt === null)) return;
  const silent = pulses.filter((pulse) => isSilent(pulse, now));
  if (silent.length > 0) {
    fail(monitor, "heartbeat-silence", silent);
    if (pulses.every((pulse) => isSilent(pulse, now, DISCONNECT_LIMIT_MS))) {
      monitor.phase = { health: "unavailable", reason: "disconnected" };
    }
    return;
  }
  const needed = monitor.lastFreshAt === null ? 1 : RECOVERY_HEARTBEATS;
  if (monitor.phase.health !== "fresh" && pulses.some((pulse) => pulse.heartbeats < needed)) return;
  monitor.phase = { health: "fresh" };
  monitor.lastFreshAt = Math.min(...pulses.map((pulse) => pulse.lastAt ?? now));
}

function trackSequence(monitor: FeedMonitor, sequence: number, now: number): void {
  const expected = monitor.nextSequence ?? sequence;
  const ahead = (sequence - expected + SEQUENCE_MODULUS) % SEQUENCE_MODULUS;
  if (ahead <= MAX_SEQUENCE_JUMP) {
    for (let k = 0; k < ahead; k++) monitor.holes.set((expected + k) % SEQUENCE_MODULUS, now);
    monitor.nextSequence = (sequence + 1) % SEQUENCE_MODULUS;
  } else if (ahead >= SEQUENCE_MODULUS - MAX_SEQUENCE_JUMP) {
    monitor.holes.delete(sequence);
  } else {
    monitor.holes.clear();
    monitor.sequenceGapCount++;
    monitor.nextSequence = (sequence + 1) % SEQUENCE_MODULUS;
    fail(monitor, "sequence-gap", [pulseOf(monitor, "darwin")]);
  }
}

/** Records one message from a feed. Outages are caught here too, so they never depend on polling. */
export function observeBeat(monitor: FeedMonitor, beat: Beat): void {
  if (beat.simulated) monitor.mode = "simulated";
  if (!monitor.enabled) return;
  const now = beat.receivedAt;
  advance(monitor, now);
  record(monitor, beat, now);
  advance(monitor, now);
}

function record(monitor: FeedMonitor, beat: Beat, now: number): void {
  if (beat.sequence !== undefined && beat.sequence !== null) trackSequence(monitor, beat.sequence, now);

  const sentAt = Math.min(beat.sentAt, now);
  for (const area of beat.areas ?? []) monitor.areas.set(area, Math.max(sentAt, monitor.areas.get(area) ?? 0));
  const pulse = pulseOf(monitor, beat.feed);
  if (pulse.lastAt !== null && sentAt <= pulse.lastAt) return;
  pulse.lastAt = sentAt;
  if (isSilent(pulse, now)) return;
  if (pulse.countedAt === null || now - pulse.countedAt >= HEARTBEAT_MS) {
    pulse.countedAt = now;
    pulse.heartbeats++;
  }
}

/** The operator's kill switch. Turning it back on starts from `connecting`. */
export function setFeedEnabled(monitor: FeedMonitor, enabled: boolean): void {
  if (monitor.enabled === enabled) return;
  monitor.enabled = enabled;
  monitor.phase = { health: "unavailable", reason: "connecting" };
  monitor.nextSequence = null;
  monitor.holes.clear();
  monitor.pulses.clear();
}

/** The provenance to publish at `now`. */
export function readFeedHealth(monitor: FeedMonitor, now: number): FeedHealth {
  advance(monitor, now);
  const common = {
    mode: monitor.mode,
    sequenceGapCount: monitor.sequenceGapCount,
    areasStale: [...monitor.areas]
      .filter(([, lastAt]) => now - lastAt > AREA_SILENCE_LIMIT_MS)
      .map(([area]) => area)
      .toSorted(),
    feedsStale: [...new Set([...monitor.required, ...monitor.pulses.keys()])].filter((feed) =>
      isSilent(pulseOf(monitor, feed), now),
    ),
  };
  if (!monitor.enabled) {
    return { ...common, health: "unavailable", reason: "disabled", lastFreshAt: monitor.lastFreshAt };
  }
  if (monitor.phase.health === "fresh" && monitor.lastFreshAt !== null) {
    return { ...common, health: "fresh", lastFreshAt: monitor.lastFreshAt };
  }
  if (monitor.phase.health === "stale") {
    return { ...common, ...monitor.phase, lastFreshAt: monitor.lastFreshAt };
  }
  return {
    ...common,
    health: "unavailable",
    reason: monitor.phase.health === "unavailable" ? monitor.phase.reason : "connecting",
    lastFreshAt: monitor.lastFreshAt,
  };
}
