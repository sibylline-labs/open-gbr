/** A live service for tests: the real feed engine on the replay's trains, with the clock and the faults in the test's hands. */
import {
  createLiveRail,
  createReplay,
  type LiveDelta,
  type LiveScope,
  type LiveSnapshot,
  type LiveTrain,
  type LiveTrainDetail,
} from "@open-gbr/live-rail";

export interface LiveService {
  readonly now: () => number;
  readonly snapshot: (scope?: LiveScope) => LiveSnapshot;
  readonly train: (id: string) => LiveTrainDetail | null;
  /** Moves the clock on and returns what changed. `isFrozen` keeps the publishers silent, as in an outage. */
  readonly advance: (ms: number, isFrozen?: boolean) => LiveDelta;
  /** Makes one train run this late to every stop ahead. The replay's own delays never reach a claim. */
  readonly delay: (id: string, minutes: number) => void;
}

/** `mode: "live"` drops the mark the replay puts on every frame, to stand in for the real feeds. */
export function createLiveService(startAt: number, mode: "live" | "simulated"): LiveService {
  const replay = createReplay({ startAt });
  const rail = createLiveRail({ mode, reference: replay.reference });
  const delays = new Map<string, number>();
  let at = startAt;
  const ingest = (isFrozen: boolean): void => {
    for (const { simulated, ...frame } of replay.advanceTo(at)) {
      if (!isFrozen) rail.ingest(mode === "live" ? frame : { ...frame, ...(simulated ? { simulated } : {}) });
    }
  };
  const late = <Train extends LiveTrain>(train: Train): Train => ({ ...train, minutesLate: delays.get(train.id) ?? train.minutesLate });
  ingest(false);
  rail.drain(at);
  return {
    now: () => at,
    snapshot: (scope) => {
      const snapshot = rail.snapshot(at, scope);
      return { ...snapshot, trains: snapshot.trains.map(late) };
    },
    train: (id) => {
      const train = rail.train(id);
      const minutesLate = delays.get(id);
      if (!train || minutesLate === undefined) return train;
      const calls = train.calls.map((call) =>
        call.arrival && call.arrival.scheduled !== null && !call.arrival.isActual
          ? { ...call, arrival: { ...call.arrival, minutesLate, expected: call.arrival.scheduled + minutesLate * 60_000 } }
          : call,
      );
      return { ...late(train), calls };
    },
    advance: (ms, isFrozen = false) => {
      at += ms;
      ingest(isFrozen);
      const delta = rail.drain(at);
      return { ...delta, trains: delta.trains.map(late) };
    },
    delay: (id, minutes) => void delays.set(id, minutes),
  };
}

