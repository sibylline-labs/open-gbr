/**
 * The berths and signals the replay lays along the three main lines. Stations, describer area codes and
 * running times follow the real railway. Berth, signal and platform numbers, bit positions and STANOX
 * codes are made up here.
 */
import { MAIN_LINES, type MainLineStop } from "../main-lines.ts";
import { buildReference, type RailReference, type SignalBit } from "../reference.ts";

const BERTH_MINUTES = 1.5;
const ORIGIN_PLATFORMS = 3;

/** One berth on a path. */
export interface Slot {
  readonly area: string;
  readonly berth: string;
  /** Parallel berths a train may take here instead: platforms at an origin, a loop at some stops. */
  readonly alternatives: readonly string[];
  readonly stop: number | null;
  /** Booked minutes from the slot before. */
  readonly minutes: number;
  /** How the next area names this berth when it shows an approaching train. `null` within an area. */
  readonly fringe: { readonly area: string; readonly berth: string } | null;
}

/** Every berth a train may take at this point of its path. */
export const berthsOf = ({ berth, alternatives }: Slot): readonly string[] => [berth, ...alternatives];

export interface Route {
  readonly index: number;
  readonly corridor: "GWML" | "ECML" | "WCML";
  readonly direction: "down" | "up";
  readonly operator: string;
  /** Class and route letter of its headcodes. */
  readonly headcode: string;
  readonly headwayMinutes: number;
  readonly offsetMinutes: number;
  readonly coaches: readonly string[];
  readonly stops: readonly MainLineStop[];
  readonly slots: readonly Slot[];
}

/** A loop that is handed to engineers for part of every few hours. */
export interface Possession {
  readonly area: string;
  readonly berth: string;
  readonly marker: string;
}

export interface BitPlace {
  readonly address: number;
  readonly bit: number;
}

export interface ReplayNetwork {
  readonly routes: readonly Route[];
  readonly possessions: readonly Possession[];
  readonly areas: readonly string[];
  /** Where each signal and route is in its area's bitmap: signals as `AREA:berth`, routes as `AREA:from>to`. */
  readonly signalBits: ReadonlyMap<string, BitPlace>;
  readonly routeBits: ReadonlyMap<string, BitPlace>;
  /** Platform numbers by `AREA:berth`. */
  readonly platformOf: ReadonlyMap<string, string>;
  readonly stanoxOf: ReadonlyMap<string, string>;
  readonly reference: RailReference;
}

/** Stops where some trains use a loop beside the main platform. */
const LOOPS: Readonly<Record<string, string>> = { RDNGSTN: "-T3-", YORK: "SHUT", MKNSCEN: "BLOK" };

export const LATE_REASONS: Readonly<Record<string, string>> = {
  "1": "This train has been delayed by a fault with the signalling system",
  "2": "This train has been delayed by a late running train being in front of this one",
  "3": "This train has been delayed by a shortage of train crew",
  "4": "This train has been delayed by a speed restriction because of high track temperatures",
};
export const CANCEL_REASONS: Readonly<Record<string, string>> = {
  "1": "This train has been cancelled because of a fault on this train",
};

const letters = (count: number): string[] => [..."ABCDEFGHJKL"].slice(0, count);

function reversed(stops: readonly MainLineStop[]): MainLineStop[] {
  return stops.toReversed().map((stop, i, all) => ({ ...stop, minutes: i === 0 ? 0 : stops[all.length - i]!.minutes }));
}

let built: ReplayNetwork | null = null;

/** Lays the berths, then writes the reference files a real consumer would download. Built once. */
export function replayNetwork(): ReplayNetwork {
  built ??= buildNetwork();
  return built;
}

function buildNetwork(): ReplayNetwork {
  const numbers = new Map<string, number>();
  /** Down berths are odd and up berths are even, as on the real railway. */
  const nextBerth = (area: string, direction: Route["direction"]): string => {
    const key = `${area}${direction}`;
    const number = numbers.get(key) ?? (direction === "down" ? 1 : 2);
    numbers.set(key, number + 2);
    return String(number).padStart(4, "0");
  };

  const layStop = (stop: MainLineStop, index: number, direction: Route["direction"], minutes: number): Slot => {
    const spare = index === 0 ? ORIGIN_PLATFORMS - 1 : LOOPS[stop.tiploc] ? 1 : 0;
    return {
      area: stop.area,
      berth: nextBerth(stop.area, direction),
      alternatives: Array.from({ length: spare }, () => nextBerth(stop.area, direction)),
      stop: index,
      minutes,
      fringe: null,
    };
  };

  const lay = (stops: readonly MainLineStop[], direction: Route["direction"], shared: readonly Slot[] = []): Slot[] => {
    const slots: Slot[] = [...shared];
    const from = shared.at(-1)?.stop ?? -1;
    stops.forEach((stop, i) => {
      if (i <= from) return;
      const before = stops[i - 1];
      if (before) {
        const plain = Math.max(1, Math.round(stop.minutes / BERTH_MINUTES) - 1);
        const minutes = stop.minutes / (plain + 1);
        for (let k = 0; k < plain; k++) {
          const area = k < plain / 2 ? before.area : stop.area;
          slots.push({ area, berth: nextBerth(area, direction), alternatives: [], stop: null, minutes, fringe: null });
        }
        slots.push(layStop(stop, i, direction, minutes));
      } else {
        slots.push(layStop(stop, i, direction, 0));
      }
    });
    return slots.map((slot, i) => {
      const next = slots[i + 1];
      const fringe = next && next.area !== slot.area ? { area: next.area, berth: `Q${slot.berth.slice(1)}` } : null;
      return { ...slot, fringe };
    });
  };

  const route = (
    index: number,
    [corridor, direction, operator, headcode]: readonly [Route["corridor"], Route["direction"], string, string],
    [headwayMinutes, offsetMinutes]: readonly [number, number],
    coaches: number,
    stops: readonly MainLineStop[],
    shared?: readonly Slot[],
  ): Route => ({
    index,
    corridor,
    direction,
    operator,
    headcode,
    headwayMinutes,
    offsetMinutes,
    coaches: letters(coaches),
    stops,
    slots: lay(stops, direction, shared),
  });

  const [{ branches: [cardiff] }, { branches: [edinburgh] }, { branches: [manchester, birmingham] }] = MAIN_LINES;
  const toManchester = route(5, ["WCML", "down", "VT", "1H"], [20, 0], 11, manchester);
  const trunk = toManchester.slots.slice(0, toManchester.slots.findIndex(({ stop }) => stop === 3) + 1);
  const routes: Route[] = [
    route(1, ["GWML", "down", "GW", "1B"], [10, 0], 10, cardiff),
    route(2, ["GWML", "up", "GW", "1L"], [10, 5], 10, reversed(cardiff)),
    route(3, ["ECML", "down", "GR", "1S"], [20, 0], 9, edinburgh),
    route(4, ["ECML", "up", "GR", "1E"], [20, 10], 9, reversed(edinburgh)),
    toManchester,
    route(6, ["WCML", "up", "VT", "1A"], [20, 5], 11, reversed(manchester)),
    route(7, ["WCML", "down", "VT", "1G"], [20, 10], 11, birmingham, trunk),
    route(8, ["WCML", "up", "VT", "1R"], [20, 15], 11, reversed(birmingham)),
  ];
  return { routes, ...describeNetwork(routes) };
}

function describeNetwork(routes: readonly Route[]): Omit<ReplayNetwork, "routes"> {
  const stops = new Map(routes.flatMap((route) => route.stops.map((stop) => [stop.tiploc, stop] as const)));
  const stanoxOf = new Map([...stops.keys()].map((tiploc, i) => [tiploc, String(90_001 + i)]));
  const possessions = new Map<string, Possession>();
  const signalBits = new Map<string, BitPlace>();
  const routeBits = new Map<string, BitPlace>();
  const platformOf = new Map<string, string>();
  const platforms = new Map<string, number>();
  const bitsUsed = new Map<string, number>();
  const nextBit = (area: string): BitPlace => {
    const used = bitsUsed.get(area) ?? 0;
    bitsUsed.set(area, used + 1);
    return { address: used >> 3, bit: used & 7 };
  };
  const signals: SignalBit[] = [];
  const smart: object[] = [];

  for (const { slots, stops: calls, direction } of routes) {
    slots.forEach((slot, i) => {
      const { area } = slot;
      const stop = slot.stop === null ? null : calls[slot.stop]!;
      const marker = stop && slot.stop !== 0 ? LOOPS[stop.tiploc] : undefined;
      if (marker) possessions.set(`${area}:${slot.alternatives[0]}`, { area, berth: slot.alternatives[0]!, marker });
      for (const berth of berthsOf(slot)) {
        const key = `${area}:${berth}`;
        if (signalBits.has(key)) continue;
        const place = nextBit(area);
        signalBits.set(key, place);
        signals.push({ kind: "aspect", area, ...place, signal: `${area}${Number(berth)}`, berth });
        if (!stop) continue;
        const platform = (platforms.get(stop.tiploc) ?? 0) + 1;
        platforms.set(stop.tiploc, platform);
        platformOf.set(key, String(platform));
        const near = { TD: area, STANOX: stanoxOf.get(stop.tiploc), PLATFORM: String(platform), STEPTYPE: "B" };
        const [before, after] = [slots[i - 1], slots[i + 1]];
        if (before) smart.push({ ...near, FROMBERTH: before.berth, TOBERTH: berth, EVENT: direction === "down" ? "C" : "A" });
        else smart.push({ ...near, FROMBERTH: berth, TOBERTH: after!.berth, EVENT: direction === "down" ? "D" : "B" });
      }
    });
  }
  // After every signal, so that adding a route never moves a signal's bit.
  for (const { slots } of routes) {
    for (const [i, slot] of slots.entries()) {
      const { area } = slot;
      const before = slots[i - 1];
      if (before?.area !== area) continue;
      for (const from of berthsOf(before)) {
        for (const to of berthsOf(slot)) {
          const key = `${area}:${from}>${to}`;
          if (routeBits.has(key)) continue;
          const place = nextBit(area);
          routeBits.set(key, place);
          signals.push({ kind: "route", area, ...place, from, to });
        }
      }
    }
  }

  const corpus = [...stops.values()].map(({ tiploc, crs, name }) => ({
    TIPLOC: tiploc,
    STANOX: stanoxOf.get(tiploc),
    "3ALPHA": crs,
    NLCDESC: name,
  }));
  return {
    possessions: [...possessions.values()],
    areas: [...bitsUsed.keys()].toSorted(),
    signalBits,
    routeBits,
    platformOf,
    stanoxOf,
    reference: buildReference({
      corpus: { TIPLOCDATA: corpus },
      smart: { BERTHDATA: smart },
      signals,
      lateReasons: LATE_REASONS,
      cancelReasons: CANCEL_REASONS,
    }),
  };
}
