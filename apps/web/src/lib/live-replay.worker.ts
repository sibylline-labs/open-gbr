/** Runs the replay away from the page, because filling the network with trains takes long enough to be felt. */
import {
  createLiveRail,
  createReplay,
  type LiveScope,
  type LiveSnapshot,
  type LiveTrainDetail,
  type Schematic,
} from "@open-gbr/live-rail";

/** What can be asked for by name. */
export interface ReplayAnswers {
  readonly train: LiveTrainDetail;
  readonly area: Schematic;
}
export type ReplayRequest =
  | { readonly kind: "scope"; readonly scope: LiveScope }
  | { readonly kind: keyof ReplayAnswers; readonly name: string; readonly request: number };
export type ReplayReply =
  | { readonly kind: "snapshot"; readonly snapshot: LiveSnapshot }
  | { readonly kind: "answer"; readonly request: number; readonly answer: ReplayAnswers[keyof ReplayAnswers] | null };

const TICK_MS = 1_000;

const replay = createReplay({ startAt: Date.now() });
const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
let scope: LiveScope | null = null;

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's messages go to its page alone
const reply = (message: ReplayReply): void => self.postMessage(message);

function areaNamed(name: string): Schematic | null {
  const schematic = rail.schematic(name);
  return schematic.nodes.length > 0 ? schematic : null;
}

function tick(): void {
  const now = Date.now();
  for (const frame of replay.advanceTo(now)) rail.ingest(frame);
  rail.drain(now);
  if (scope) reply({ kind: "snapshot", snapshot: rail.snapshot(now, scope) });
}

self.addEventListener("message", ({ data }: MessageEvent<ReplayRequest>) => {
  if (data.kind !== "scope") {
    const { kind, name, request } = data;
    return reply({ kind: "answer", request, answer: kind === "train" ? rail.train(name) : areaNamed(name) });
  }
  scope = data.scope;
  tick();
});
setInterval(tick, TICK_MS);
