/**
 * What may be said about the live feed. A picture is only as fresh as its last good message, so the
 * age is worked out here on every reading and never taken on trust from the feed.
 */
import { DISCONNECT_LIMIT_MS, SILENCE_LIMIT_MS, type FeedHealth } from "@open-gbr/live-rail";

export interface FeedStatus {
  /** Anything not declared live is simulated. */
  readonly isSimulated: boolean;
  readonly state: "connecting" | "fresh" | "stale" | "unavailable";
  /** Whole seconds since the data was last known to be good. */
  readonly age: number | null;
}

/** `now` is the time by the feed's own clock. */
export function feedStatus(feed: FeedHealth | null, now: number): FeedStatus {
  if (feed === null) return { isSimulated: false, state: "connecting", age: null };
  const silence = feed.lastFreshAt === null ? null : Math.max(0, now - feed.lastFreshAt);
  const base = { isSimulated: feed.mode !== "live", age: silence === null ? null : Math.floor(silence / 1_000) };
  if (feed.health === "unavailable") {
    return { ...base, state: feed.reason === "connecting" ? "connecting" : "unavailable" };
  }
  if (silence === null || silence > DISCONNECT_LIMIT_MS) return { ...base, state: "unavailable" };
  return { ...base, state: feed.health === "fresh" && silence <= SILENCE_LIMIT_MS ? "fresh" : "stale" };
}

/** The moment to draw trains at. Once the feed cannot be trusted they stay where it last put them, and are not moved on by guesswork. */
export function drawnAt(feed: FeedHealth | null, now: number): number {
  const { state } = feedStatus(feed, now);
  return state === "stale" || state === "unavailable" ? (feed?.lastFreshAt ?? now) : now;
}
