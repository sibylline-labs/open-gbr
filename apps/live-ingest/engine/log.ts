import { createHeraLogger } from "@sibylline-labs/hera/logger";

const LOG_EVENTS = [
  "live.started",
  "live.start_failed",
  "live.streams_refused",
  "live.frames_refused",
  "live.feed_connected",
  "live.feed_lost",
  "live.reference_loaded",
  "live.reference_failed",
  "live.timetable_loaded",
  "live.timetable_failed",
] as const;

export const createEngineLogger = (sink?: Parameters<typeof createHeraLogger>[0]["sink"]) =>
  createHeraLogger({ service: "open-gbr-live-engine", events: LOG_EVENTS, sink });
export type EngineLogger = ReturnType<typeof createEngineLogger>;
