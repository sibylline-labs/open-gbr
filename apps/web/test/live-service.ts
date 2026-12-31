/** A live service for tests: the real feed engine on the replay's trains, with the clock and the faults in the test's hands. */
import {
  createLiveRail,
  createReplay,
  type LiveScope,
  type LiveSnapshot,
  type LiveTrain,
  type LiveTrainDetail,
  type NationalDelta,
  type Schematic,
} from "@open-gbr/live-rail";

export interface LiveService {
  readonly now: () => number;
  readonly snapshot: (scope?: LiveScope) => LiveSnapshot;
  readonly train: (id: string) => LiveTrainDetail | null;
  readonly schematic: (area: string) => Schematic;
  /** Has the train describers say something of the test's own, in the feed's format. The next `advance` brings it to the page. */
  readonly describe: (...messages: readonly object[]) => void;
  /** Sets a signal to danger or clear as its area's describer would, by its one bit in the bitmap. */
  readonly setSignal: (area: string, berth: string, state: "danger" | "clear") => void;
  /** Moves the clock on and returns what changed. `isFrozen` keeps the publishers silent, as in an outage. */
  readonly advance: (ms: number, isFrozen?: boolean) => NationalDelta;
  /** Makes one train run this late to every stop ahead. The replay's own delays never reach a claim. */
  readonly delay: (id: string, minutes: number) => void;
}

const hex = (value: number): string => value.toString(16).padStart(2, "0");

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
  const describe: LiveService["describe"] = (...payload) => {
    rail.ingest({ feed: "td", receivedAt: at, payload, ...(mode === "simulated" ? { simulated: true } : {}) });
  };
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
    schematic: rail.schematic,
    describe,
    setSignal: (area, berth, state) => {
      const { address, bit } = replay.reference.signalAt(area, berth)!;
      const held = rail.state.bytes.get(`${area}:${address}`) ?? 0;
      const byte = state === "clear" ? held | (1 << bit) : held & ~(1 << bit);
      describe({ SF_MSG: { time: String(at), area_id: area, address: hex(address), msg_type: "SF", data: hex(byte) } });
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

