/** The page's side of the replay worker. */
import type { LiveTrainDetail } from "@open-gbr/live-rail";
import type { LiveFeedOptions } from "./live-feed.ts";
import type { ReplayReply, ReplayRequest } from "./live-replay.worker.ts";

export const startReplay: LiveFeedOptions["startReplay"] = (scope, onSnapshot) => {
  const worker = new Worker(new URL("./live-replay.worker.ts", import.meta.url), { type: "module" });
  const waiting = new Map<number, (train: LiveTrainDetail | null) => void>();
  let requests = 0;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's messages go to its page alone
  const send = (message: ReplayRequest): void => worker.postMessage(message);
  worker.addEventListener("message", ({ data }: MessageEvent<ReplayReply>) => {
    if (data.kind === "snapshot") return onSnapshot(data.snapshot);
    waiting.get(data.request)?.(data.train);
    waiting.delete(data.request);
  });
  send({ kind: "scope", scope });
  return {
    setScope: (next) => send({ kind: "scope", scope: next }),
    readTrain: (id) =>
      new Promise((resolve) => {
        const request = ++requests;
        waiting.set(request, resolve);
        send({ kind: "train", id, request });
      }),
    stop: () => {
      worker.terminate();
      for (const resolve of waiting.values()) resolve(null);
    },
  };
};
