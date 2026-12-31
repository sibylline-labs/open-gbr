import * as Effect from "effect/Effect";
import { Hera, HeraCache, HeraError, HeraSchema } from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { LiveSnapshot } from "@open-gbr/live-rail";

/** The live Worker as this Worker's service binding sees it. HTTP, as the gateway reaches it. */
export interface LiveIngestBinding {
  fetch(request: Request): Promise<Response>;
}

export const liveClient = defineClient({
  to: "srn:door:open-gbr-live-ingest/live",
  in: ["srn:obj:live/scope-query#raw"],
});

const SNAPSHOT_URL = "https://live-ingest.internal/v1/live/snapshot";
/** The live Worker serves the snapshot from a 3-second edge cache, so asking more often learns nothing. */
const SNAPSHOT_TTL_MS = 3_000;

/**
 * The national live snapshot, or `null` when the live feed is unreachable, unreadable, simulated or
 * not fresh. Only a snapshot from the real feed is allowed to say anything about delays.
 */
export function makeLiveReader(live: LiveIngestBinding) {
  const cache = HeraCache.make({
    ttlMs: SNAPSHOT_TTL_MS,
    negativeTtlMs: SNAPSHOT_TTL_MS,
    maxEntries: 1,
    lookup: Hera.fn("Darwin.lookupLiveSnapshot")(function* (_key: string) {
      const response = yield* Effect.tryPromise({
        try: () => live.fetch(new Request(SNAPSHOT_URL)),
        catch: () => HeraError.serviceUnavailable("Live train running cannot be reached"),
      });
      if (!response.ok) return yield* HeraError.serviceUnavailable("Live train running is unavailable");
      const body = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () => HeraError.serviceUnavailable("Live train running sent an unreadable reply"),
      });
      return yield* HeraSchema.decode(LiveSnapshot, body);
    }),
  });
  return async (): Promise<LiveSnapshot | null> => {
    const snapshot = await Effect.runPromise(cache.get("gb").pipe(Effect.orElseSucceed(() => null)));
    return snapshot !== null && snapshot.feed.mode === "live" && snapshot.feed.health === "fresh" ? snapshot : null;
  };
}
