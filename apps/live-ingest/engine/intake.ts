import type { LiveRail, RailFrame } from "@open-gbr/live-rail";
import type { EngineLogger } from "./log.ts";

export interface Intake {
  readonly take: (frame: RailFrame) => void;
  /** Logs what was refused since the last call. */
  readonly report: () => void;
}

/** Feeds the picture and counts what it could not read, so a changed format shows up as one line a minute. */
export function createIntake(rail: LiveRail, log: EngineLogger): Intake {
  const refused = new Map<string, { readonly feed: string; readonly type: string; readonly reason: string; count: number }>();
  return {
    take: (frame) => {
      for (const { feed, message, reason } of rail.ingest(frame)) {
        const key = `${feed}|${message}|${reason}`;
        const held = refused.get(key);
        if (held) held.count++;
        else refused.set(key, { feed, type: message, reason, count: 1 });
      }
    },
    report: () => {
      for (const kind of refused.values()) log.sync.warn("live.frames_refused", kind);
      refused.clear();
    },
  };
}
