/**
 * One object that keeps the picture and its provenance together. Every frame goes through `ingest`,
 * so nothing can change the picture without also being counted towards feed health.
 */
import { layoutArea, type Schematic } from "./berth-graph.ts";
import {
  createFeedMonitor,
  observeBeat,
  readFeedHealth,
  setFeedEnabled,
  type FeedHealth,
  type FeedMonitor,
  type FeedMonitorOptions,
} from "./feed-health.ts";
import { decodeDarwin, type DarwinStationMessage } from "./feeds/darwin.ts";
import type { FeedName, RailFrame, Rejection } from "./feeds/frame.ts";
import { decodeTd, type TdMessage } from "./feeds/td.ts";
import { decodeTrust } from "./feeds/trust.ts";
import { decodeVstp } from "./feeds/vstp.ts";
import { applyDarwin, applyReference, applyTd, applyTimetable, applyTrust, applyVstp } from "./reducer.ts";
import { buildReference, type RailReference } from "./reference.ts";
import { createRailState, prune, type RailState } from "./state.ts";
import type { TimetableDay } from "./timetable.ts";
import { viewTrainDetail, type LiveTrainDetail } from "./view.ts";
import { drainDelta, takeSnapshot, type LiveScope, type LiveSnapshot, type NationalDelta } from "./wire.ts";

const HALF_DAY_MS = 43_200_000;

export interface LiveRailOptions extends FeedMonitorOptions {
  readonly reference?: RailReference;
}

export interface LiveRail {
  readonly state: RailState;
  readonly monitor: FeedMonitor;
  /** Reads one frame and applies it. Returns what was refused. */
  readonly ingest: (frame: RailFrame) => readonly Rejection[];
  /** Swaps in newer reference files without losing the picture. */
  readonly setReference: (reference: RailReference) => void;
  /** Swaps in the published timetable for the days that matter, without losing the picture. */
  readonly setTimetable: (days: readonly TimetableDay[]) => void;
  /** The kill switch. While off, frames are dropped and the feed reads `unavailable`. */
  readonly setEnabled: (enabled: boolean) => void;
  readonly health: (now: number) => FeedHealth;
  /** The trains as of the last `drain`, so call that first. */
  readonly snapshot: (now: number, scope?: LiveScope) => LiveSnapshot;
  /** Call once a second. Cut the result down for each client with `scopeDelta`. */
  readonly drain: (now: number) => NationalDelta;
  readonly train: (id: string) => LiveTrainDetail | null;
  /** Train ids for a headcode. There can be several. */
  readonly trainsByHeadcode: (headcode: string) => readonly string[];
  readonly schematic: (area: string) => Schematic;
  readonly stationMessages: (crs: string) => readonly DarwinStationMessage[];
}

/** The describer feed stamps a message sent just before midnight with the following day. */
function undoMidnightStamp(message: TdMessage, receivedAt: number): TdMessage {
  return message.at - receivedAt > HALF_DAY_MS ? { ...message, at: message.at - 2 * HALF_DAY_MS } : message;
}

export function createLiveRail(options: LiveRailOptions): LiveRail {
  const state = createRailState(options.reference ?? buildReference());
  const monitor = createFeedMonitor(options);

  const beat = (feed: FeedName, frame: RailFrame, sentAt: number, more: { sequence?: number | null; areas?: string[] } = {}): void =>
    observeBeat(monitor, {
      feed,
      sentAt,
      receivedAt: frame.receivedAt,
      simulated: frame.simulated === true,
      ...more,
    });

  const ingest = (frame: RailFrame): readonly Rejection[] => {
    if (!monitor.enabled) return [];
    switch (frame.feed) {
      case "td": {
        const { messages, rejected } = decodeTd(frame.payload);
        const latest = new Map<string, number>();
        for (const raw of messages) {
          const message = undoMidnightStamp(raw, frame.receivedAt);
          applyTd(state, message);
          latest.set(message.area, Math.max(message.at, latest.get(message.area) ?? 0));
        }
        for (const [area, at] of latest) beat("td", frame, at, { areas: [area] });
        return rejected;
      }
      case "trust": {
        const { messages, rejected } = decodeTrust(frame.payload);
        for (const message of messages) applyTrust(state, message);
        if (messages.length > 0) beat("trust", frame, Math.max(...messages.map(({ sentAt }) => sentAt)));
        return rejected;
      }
      case "vstp": {
        const read = decodeVstp(frame.payload);
        if ("rejected" in read) return [read.rejected];
        applyVstp(state, read.message, frame.receivedAt);
        return [];
      }
      case "darwin": {
        const { update, rejected } = decodeDarwin(frame.payload);
        if (update) {
          applyDarwin(state, update);
          beat("darwin", frame, update.sentAt, { sequence: update.sequence });
        }
        return rejected;
      }
    }
  };

  return {
    state,
    monitor,
    ingest,
    setReference: (reference) => applyReference(state, reference),
    setTimetable: (days) => applyTimetable(state, days),
    setEnabled: (enabled) => setFeedEnabled(monitor, enabled),
    health: (now) => readFeedHealth(monitor, now),
    snapshot: (now, scope) => takeSnapshot(state, readFeedHealth(monitor, now), now, scope),
    drain: (now) => {
      prune(state, now);
      return drainDelta(state, readFeedHealth(monitor, now), now);
    },
    train: (id) => {
      const train = state.trains.get(id);
      return train ? viewTrainDetail(state, train) : null;
    },
    trainsByHeadcode: (headcode) => [...(state.byHeadcode.get(headcode) ?? [])].toSorted(),
    schematic: (area) => layoutArea(state.graph, area, (berth) => state.reference.anchorOf(area, berth)),
    stationMessages: (crs) => [...state.stationMessages.values()].filter(({ stations }) => stations.includes(crs)),
  };
}
