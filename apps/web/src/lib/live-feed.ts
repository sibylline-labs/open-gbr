/**
 * Keeps one copy of the live railway up to date, or of the part of it on screen. It takes a snapshot, then a delta a
 * second over a WebSocket. Where a socket is refused it asks for a new snapshot every few seconds. Until the live
 * service has answered once, a replay runs in the browser instead, and says that it is one.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  applyDelta,
  CompactEnvelope,
  createWireDecoder,
  isMap,
  LiveEnvelope,
  LiveSnapshot,
  LiveTrainDetail,
  Schematic,
  scopeSearch,
  streamSearch,
  type LiveScope,
} from "@open-gbr/live-rail";
import { ApiError, callApi } from "./api.ts";

const BASE = "/api/live";
const POLL_MS = 3_000;
/** How many polls to make before trying a socket again. */
const POLLS_PER_SOCKET = 40;
/** The service sends every second, so a socket this quiet is dead. */
const SOCKET_SILENCE_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** How often the replay looks for the live service. */
const REPLAY_RETRY_MS = 60_000;
/** A request with no answer by now has failed. */
const ANSWER_MS = 10_000;
/** How long an old picture may stand as "connecting" before it counts as cut off. */
const PATIENCE_MS = 3_000;

/** How the picture is being kept up to date. */
export type LiveLink = "connecting" | "stream" | "poll" | "replay" | "lost";

export interface LivePicture {
  readonly snapshot: LiveSnapshot | null;
  readonly link: LiveLink;
}

export interface LiveReplay {
  readonly setScope: (scope: LiveScope) => void;
  readonly readTrain: (id: string) => Promise<LiveTrainDetail | null>;
  readonly readArea: (area: string) => Promise<Schematic | null>;
  readonly stop: () => void;
}

export interface LiveFeedOptions {
  /** Runs the replay and hands over a snapshot each second. */
  readonly startReplay: (scope: LiveScope, onSnapshot: (snapshot: LiveSnapshot) => void) => LiveReplay;
  /** Where the page came from, such as `https://example.org`. */
  readonly origin: string;
}

export interface LiveFeed {
  readonly start: () => void;
  readonly stop: () => void;
  readonly setScope: (scope: LiveScope) => void;
  readonly getPicture: () => LivePicture;
  readonly subscribe: (listener: () => void) => () => void;
  /** The time by the feed's clock, which runs on between messages. A device's own clock may be wrong. */
  readonly now: () => number;
  readonly readTrain: (id: string) => Promise<LiveTrainDetail | null>;
  /** The track in a signalling area, or `null` when no train has been seen there yet. */
  readonly readArea: (area: string) => Promise<Schematic | null>;
}

const readSnapshot = Schema.decodeUnknownResult(LiveSnapshot);
const readEnvelope = Schema.decodeUnknownResult(LiveEnvelope);
const readCompactEnvelope = Schema.decodeUnknownResult(CompactEnvelope);
const readDetail = Schema.decodeUnknownResult(LiveTrainDetail);
const readAreaReply = Schema.decodeUnknownResult(Schema.Struct({ schematic: Schematic }));

function decoded<A>(result: Result.Result<A, unknown>): A {
  if (Result.isFailure(result)) throw new TypeError("The live service sent something this page cannot read");
  return result.success;
}

/** A browser that cannot unpack gzip asks for plain frames. */
const FRAMES = typeof DecompressionStream === "function" ? "gzip-compact" : undefined;

const textOf = async (frame: unknown): Promise<string> =>
  frame instanceof ArrayBuffer
    ? new Response(new Blob([frame]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
    : String(frame);

/** Resolves early when `signal` aborts, so a loop can check it and end. */
const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

export function createLiveFeed({ startReplay, origin }: LiveFeedOptions): LiveFeed {
  const listeners = new Set<() => void>();
  let picture: LivePicture = { snapshot: null, link: "connecting" };
  let scope: LiveScope = { kind: "gb" };
  let running: AbortController | null = null;
  let replay: LiveReplay | null = null;
  let hasService = false;
  /**
   * The feed's time at the last message, beside the page's two clocks. The steady one never jumps, but
   * in some browsers it stops while the device sleeps. The device's own counts sleep, but can be reset.
   */
  let heard: { readonly at: number; readonly steady: number; readonly device: number } | null = null;

  const show = (next: LivePicture): void => {
    picture = next;
    for (const listener of listeners) listener();
  };
  const receive = (snapshot: LiveSnapshot, link: LiveLink): void => {
    const steady = performance.now();
    // A message can be late but never early, so one that seems to be from the past does not turn the clock back.
    const at = heard ? Math.max(snapshot.at, heard.at + steady - heard.steady) : snapshot.at;
    heard = { at, steady, device: Date.now() };
    show({ snapshot, link });
  };
  const endReplay = (): void => {
    if (!replay) return;
    replay.stop();
    replay = null;
    // The replay went by the device's clock, which says nothing about the service's.
    heard = null;
  };

  const ask = async (path: string, signal?: AbortSignal): Promise<unknown> => {
    const limit = AbortSignal.timeout(ANSWER_MS);
    return (await callApi<unknown>(`${origin}${BASE}/${path}`, { signal: signal ? AbortSignal.any([signal, limit]) : limit })).data;
  };

  /** `null` when the service has nothing by that name. */
  const askFor = async <A>(path: string, read: (reply: unknown) => Result.Result<A, unknown>): Promise<A | null> => {
    try {
      return decoded(read(await ask(path)));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  };

  /** Follows the stream until it ends. False if it never brought anything. */
  const followStream = (signal: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = new WebSocket(`${origin.replace(/^http/, "ws")}${BASE}/stream${streamSearch(scope, FRAMES)}`);
      socket.binaryType = "arraybuffer";
      const ended = new AbortController();
      const once = { signal: ended.signal };
      let hasSpoken = false;
      let silence: ReturnType<typeof setTimeout>;
      const end = (): void => {
        clearTimeout(silence);
        ended.abort();
        socket.close();
        resolve(hasSpoken);
      };
      const listen = (): void => {
        clearTimeout(silence);
        silence = setTimeout(end, SOCKET_SILENCE_MS);
      };
      const decoder = FRAMES === "gzip-compact" ? createWireDecoder() : null;
      const read = (text: string): void => {
        const parsed: unknown = JSON.parse(text);
        const held = picture.snapshot;
        let next: LiveSnapshot | null;
        if (decoder) {
          next = decoder.apply(held, decoded(readCompactEnvelope(parsed)));
        } else {
          const envelope = decoded(readEnvelope(parsed));
          next = envelope.kind === "snapshot" ? envelope : held && applyDelta(held, envelope);
        }
        // A delta went missing or referenced an unknown dictionary entry, so start again from a new snapshot.
        if (next === null) return end();
        hasSpoken = true;
        receive(next, "stream");
      };
      // Unpacking takes a moment, and the frames have to be applied in the order they came.
      let reading = Promise.resolve();
      const queue = async (before: Promise<void>, frame: unknown): Promise<void> => {
        await before;
        const text = await textOf(frame);
        if (!ended.signal.aborted) read(text);
      };
      socket.addEventListener(
        "message",
        ({ data }) => {
          listen();
          reading = queue(reading, data).catch(end);
        },
        once,
      );
      socket.addEventListener("close", end, once);
      socket.addEventListener("error", end, once);
      signal.addEventListener("abort", end, once);
      listen();
    });

  /** `isStreaming` when the service was streaming a moment ago. A stream opens with a snapshot, so none is asked for first. */
  const run = async (signal: AbortSignal, isStreaming: boolean): Promise<void> => {
    let retry = FIRST_RETRY_MS;
    let pollsLeft = 0;
    if (isStreaming) await followStream(signal);
    while (!signal.aborted) {
      try {
        const snapshot = decoded(readSnapshot(await ask(`snapshot${scopeSearch(scope)}`, signal)));
        if (signal.aborted) return;
        hasService = true;
        retry = FIRST_RETRY_MS;
        endReplay();
        receive(snapshot, "poll");
        if (pollsLeft === 0 && !(await followStream(signal))) pollsLeft = POLLS_PER_SOCKET;
        await wait(pollsLeft > 0 ? POLL_MS : FIRST_RETRY_MS, signal);
        if (pollsLeft > 0) pollsLeft--;
      } catch {
        if (signal.aborted) return;
        if (hasService) {
          show({ ...picture, link: "lost" });
          await wait(retry, signal);
          retry = Math.min(LAST_RETRY_MS, retry * 2);
        } else {
          replay ??= startReplay(scope, (snapshot) => receive(snapshot, "replay"));
          await wait(REPLAY_RETRY_MS, signal);
        }
      }
    }
  };

  const follow = (isStreaming: boolean): void => {
    running = new AbortController();
    const { signal } = running;
    const before = picture;
    void run(signal, isStreaming);
    void wait(PATIENCE_MS, signal).then(() => {
      if (!signal.aborted && hasService && picture === before) show({ ...picture, link: "lost" });
    });
  };
  const start = (): void => {
    if (running) return;
    show({ ...picture, link: "connecting" });
    follow(false);
  };
  const stop = (): void => {
    running?.abort();
    running = null;
    endReplay();
  };

  return {
    start,
    stop,
    setScope: (next) => {
      if (scopeSearch(next) === scopeSearch(scope)) return;
      const isMapMove = isMap(scope) && isMap(next);
      scope = next;
      if (replay) return replay.setScope(next);
      if (!running) return;
      if (isMapMove && picture.snapshot) {
        // The trains already on the map stay there until the new ones come.
        running.abort();
        return follow(picture.link === "stream");
      }
      stop();
      picture = { snapshot: null, link: "connecting" };
      start();
    },
    getPicture: () => picture,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    now: () => (heard ? heard.at + Math.max(performance.now() - heard.steady, Date.now() - heard.device) : Date.now()),
    readTrain: async (id) => (replay ? replay.readTrain(id) : askFor(`trains/${encodeURIComponent(id)}`, readDetail)),
    readArea: async (area) =>
      replay ? replay.readArea(area) : ((await askFor(`areas/${encodeURIComponent(area)}`, readAreaReply))?.schematic ?? null),
  };
}
