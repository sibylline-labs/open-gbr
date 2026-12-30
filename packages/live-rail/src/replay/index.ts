/**
 * A stand-in for the live feeds: three main lines of invented trains, sent in the feeds' own message
 * formats. Every frame is marked simulated, so nothing built from it can be shown as live.
 */
import type { RailFrame } from "../feeds/frame.ts";
import type { RailReference } from "../reference.ts";
import { ukOffsetMs } from "../time.ts";
import { replayNetwork, type Route } from "./network.ts";
import { ACTIVATION_LEAD_MS, emitRun, isPossession, type ReplayEvent } from "./timetable.ts";

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
/** Longer than the slowest journey, so the line is full from the first moment. */
const WARM_UP_MS = 330 * MINUTE_MS;
const DESCRIBER_HEARTBEAT_MS = 20 * SECOND_MS;
const NOTICE_MS = 15 * SECOND_MS;
const SIGNAL_REFRESH_MS = 60 * MINUTE_MS;
const MAX_TD_BATCH = 32;

export interface ReplayOptions {
  /** The moment the first call should bring the consumer up to. */
  readonly startAt: number;
}

export interface Replay {
  /** SMART, CORPUS and signalling tables for the replay's own network. */
  readonly reference: RailReference;
  /**
   * Every frame due since the last call, oldest first. The first call also returns the hours before
   * `startAt`, which fills the network. How time is cut into calls never changes the frames.
   */
  readonly advanceTo: (now: number) => RailFrame[];
}

/** Darwin stamps messages in UK time with seven decimal places and an offset. */
function darwinStamp(at: number): string {
  const offset = ukOffsetMs(at);
  return `${new Date(at + offset).toISOString().slice(0, -1)}0000${offset === 0 ? "+00:00" : "+01:00"}`;
}

const hex = (values: Iterable<number>): string => [...values].map((n) => n.toString(16).padStart(2, "0")).join("");

const NOTICE = {
  OW: {
    id: "1",
    cat: "Misc",
    sev: "0",
    Station: ["PAD", "KGX", "EUS"].map((crs) => ({ crs })),
    Msg: { "": "This is a simulated replay, not live train running." },
  },
};

export function createReplay({ startAt }: ReplayOptions): Replay {
  const network = replayNetwork();
  const begin = Math.floor((startAt - WARM_UP_MS) / SECOND_MS) * SECOND_MS;
  const due = new Map<number, ReplayEvent[]>();
  const freeAt = new Map<string, number>();
  /** Every signal starts clear, and no route is set. */
  const bytes = new Map<string, Uint8Array>();
  for (const area of network.areas) {
    const used = network.reference.signalsIn(area);
    const image = new Uint8Array((Math.max(...used.map(({ address }) => address >> 2)) + 1) * 4);
    for (const { kind, address, bit } of used) if (kind === "aspect") image[address]! |= 1 << bit;
    bytes.set(area, image);
  }
  const nextRun = new Map<Route, number>(
    network.routes.map((route) => {
      const [every, offset] = [route.headwayMinutes * MINUTE_MS, route.offsetMinutes * MINUTE_MS];
      return [route, Math.ceil((begin - offset) / every) * every + offset + every];
    }),
  );
  let cursor = begin;
  let sequence = 0;

  const emit = (at: number, event: ReplayEvent): void => {
    const second = Math.max(begin, Math.round(at / SECOND_MS) * SECOND_MS);
    const events = due.get(second);
    if (events) events.push(event);
    else due.set(second, [event]);
  };

  /** Runs are laid in departure order, because each one is held up by those already on the line. */
  const layRuns = (until: number): void => {
    for (;;) {
      let first: Route | null = null;
      for (const [route, departs] of nextRun) if (first === null || departs < nextRun.get(first)!) first = route;
      const departs = nextRun.get(first!)!;
      if (departs - ACTIVATION_LEAD_MS > until) return;
      emitRun(network, first!, departs, freeAt, emit);
      nextRun.set(first!, departs + first!.headwayMinutes * MINUTE_MS);
    }
  };

  const refreshSignals = (at: number): object[] =>
    [...bytes].flatMap(([area, image]) =>
      Array.from({ length: image.length / 4 }, (_, i) => {
        const type = (i + 1) * 4 === image.length ? "SH" : "SG";
        const body = { time: String(at), area_id: area, address: hex([i * 4]), msg_type: type };
        return { [`${type}_MSG`]: { ...body, data: hex(image.subarray(i * 4, i * 4 + 4)) } };
      }),
    );

  const possessionMessages = (at: number, type: "CC" | "CB"): object[] =>
    network.possessions.map(({ area, berth, marker }) => ({
      [`${type}_MSG`]: { time: String(at), area_id: area, msg_type: type, [type === "CC" ? "to" : "from"]: berth, descr: marker },
    }));

  const framesAt = (at: number): RailFrame[] => {
    const events = due.get(at) ?? [];
    due.delete(at);
    const td: object[] = [];
    const trust: object[] = [];
    const updates: object[] = [];
    const switched = new Map<string, { readonly area: string; readonly address: number }>();
    if (isPossession(at) !== isPossession(at - SECOND_MS) || at === begin) {
      if (isPossession(at)) td.push(...possessionMessages(at, "CC"));
      else if (at !== begin) td.push(...possessionMessages(at, "CB"));
    }
    for (const event of events) {
      if (event.kind === "td") td.push(event.message);
      else if (event.kind === "trust") trust.push(event.message);
      else if (event.kind === "darwin") updates.push(event.update);
      else {
        const [key, isOn] = event.kind === "signal" ? [event.berth, event.isClear] : [event.route, event.isSet];
        const area = key.slice(0, 2);
        const { address, bit } = (event.kind === "signal" ? network.signalBits : network.routeBits).get(key)!;
        const image = bytes.get(area)!;
        image[address] = isOn ? image[address]! | (1 << bit) : image[address]! & ~(1 << bit);
        switched.set(`${area}:${address}`, { area, address });
      }
    }
    for (const { area, address } of switched.values()) {
      const data = hex([bytes.get(area)![address]!]);
      td.push({ SF_MSG: { time: String(at), area_id: area, address: hex([address]), msg_type: "SF", data } });
    }
    if (at === begin || at % SIGNAL_REFRESH_MS === 0) td.push(...refreshSignals(at));
    if (at % DESCRIBER_HEARTBEAT_MS === 0) {
      const report_time = new Date(at).toISOString().slice(11, 16).replace(":", "");
      td.push(...network.areas.map((area) => ({ CT_MSG: { time: String(at), area_id: area, msg_type: "CT", report_time } })));
    }
    if (at % NOTICE_MS === 0) updates.push(NOTICE);

    const frame = (feed: RailFrame["feed"], payload: unknown): RailFrame => ({
      feed,
      receivedAt: at,
      payload,
      simulated: true,
    });
    const frames: RailFrame[] = [];
    for (const update of updates) {
      const bodies = { ts: darwinStamp(at), version: "18.0", uR: { updateOrigin: "Darwin", ...update } };
      frames.push(
        frame("darwin", {
          messageID: `replay:${sequence}`,
          timestamp: at,
          properties: { PushPortSequence: { string: String(sequence) } },
          bytes: JSON.stringify(bodies),
        }),
      );
      sequence = (sequence + 1) % 10_000_000;
    }
    if (trust.length > 0) frames.push(frame("trust", trust));
    for (let i = 0; i < td.length; i += MAX_TD_BATCH) frames.push(frame("td", td.slice(i, i + MAX_TD_BATCH)));
    return frames;
  };

  return {
    reference: network.reference,
    advanceTo: (now) => {
      layRuns(now);
      const frames: RailFrame[] = [];
      for (; cursor <= now; cursor += SECOND_MS) frames.push(...framesAt(cursor));
      return frames;
    },
  };
}
