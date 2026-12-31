/**
 * Joins the slow-moving reference files to the live feeds: CORPUS names places, SMART ties berths to
 * places, and a signalling table says what each S-class bit means.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { getGbStation, getGbStations, type GbStation } from "@open-gbr/rail-core";
import { berthKey, type BerthKey } from "./berth-graph.ts";
import { isRecord, parseJson, textOrNull } from "./feeds/frame.ts";

export interface Place {
  readonly tiploc: string;
  readonly crs: string | null;
  readonly name: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
}

export interface BerthAnchor {
  readonly tiploc: string;
  readonly platform: string | null;
}

/** What one bit of an area's signalling bitmap reports. */
export type SignalBit = { readonly area: string; readonly address: number; readonly bit: number } & (
  /** Set when the signal shows anything but its most restrictive aspect. `berth` is the one before it. */
  | { readonly kind: "aspect"; readonly signal: string; readonly berth: string | null }
  /** Set while a route is locked between two berths. */
  | { readonly kind: "route"; readonly from: string; readonly to: string }
);

export interface ReferenceInput {
  /** `CORPUSExtract.json`, as text or parsed. */
  readonly corpus?: unknown;
  /** `SMARTExtract.json`, as text or parsed. */
  readonly smart?: unknown;
  readonly signals?: readonly SignalBit[];
  /** Darwin reason codes and their published wording. */
  readonly lateReasons?: Readonly<Record<string, string>>;
  readonly cancelReasons?: Readonly<Record<string, string>>;
}

export interface RailReference {
  readonly place: (tiploc: string) => Place;
  readonly tiplocOfStanox: (stanox: string) => string | null;
  readonly stanoxOf: (tiploc: string) => string | null;
  /** The place CORPUS names for a station code: the one TRUST reports at, else any with that code. */
  readonly tiplocOfCrs: (crs: string) => string | null;
  readonly anchorOf: (area: string, berth: string) => BerthAnchor | null;
  /** Every place SMART puts inside a describer area. */
  readonly tiplocsIn: (area: string) => ReadonlySet<string>;
  readonly signalBits: (area: string, address: number) => readonly SignalBit[];
  readonly signalsIn: (area: string) => readonly SignalBit[];
  readonly signalAt: (area: string, berth: string) => SignalBit | null;
  readonly lateReason: (code: string) => string | null;
  readonly cancelReason: (code: string) => string | null;
  /** Places CORPUS gives a STANOX, and berths SMART puts at one of them. */
  readonly size: { readonly places: number; readonly berths: number };
  /** Reference rows that did not match their published layout. */
  readonly rowsRefused: number;
}

const Text = Schema.optional(Schema.NullOr(Schema.String));
const readCorpusRow = Schema.decodeUnknownResult(
  Schema.Struct({ STANOX: Text, TIPLOC: Text, "3ALPHA": Text, NLCDESC: Text }),
);
const readSmartRow = Schema.decodeUnknownResult(
  Schema.Struct({
    TD: Schema.String,
    FROMBERTH: Text,
    TOBERTH: Text,
    STANOX: Text,
    PLATFORM: Text,
    EVENT: Text,
  }),
);

function rowsOf(file: unknown, key: string): readonly unknown[] {
  const parsed = parseJson(file);
  const rows = parsed.ok && isRecord(parsed.value) ? parsed.value[key] : undefined;
  return Array.isArray(rows) ? rows : [];
}

const EMPTY: ReadonlySet<string> = new Set();

let stationsByTiploc: ReadonlyMap<string, GbStation> | null = null;
function stationAt(tiploc: string): GbStation | undefined {
  stationsByTiploc ??= new Map(getGbStations().map((station) => [station.tiploc, station]));
  return stationsByTiploc.get(tiploc);
}

export function buildReference(input: ReferenceInput = {}): RailReference {
  const named = new Map<string, { readonly crs: string | null; readonly name: string | null; readonly stanox: string | null }>();
  const byStanox = new Map<string, string>();
  const anchors = new Map<BerthKey, BerthAnchor>();
  const inside = new Map<string, Set<string>>();
  const bits = new Map<string, SignalBit[]>();
  const signals = new Map<BerthKey, SignalBit>();
  const bitsByArea = new Map<string, SignalBit[]>();
  let rowsRefused = 0;

  for (const row of rowsOf(input.corpus, "TIPLOCDATA")) {
    const read = readCorpusRow(row);
    if (Result.isFailure(read)) {
      rowsRefused++;
      continue;
    }
    const tiploc = textOrNull(read.success.TIPLOC);
    const stanox = textOrNull(read.success.STANOX);
    if (tiploc === null) continue;
    const crs = textOrNull(read.success["3ALPHA"]);
    named.set(tiploc, { crs, name: textOrNull(read.success.NLCDESC), stanox });
    if (stanox === null) continue;
    // Sidings and junctions share a STANOX with their station, and the station is the one with a CRS.
    const held = byStanox.get(stanox);
    const heldCrs = held === undefined ? null : named.get(held)?.crs;
    if (held === undefined || (crs !== null && !heldCrs) || (Boolean(crs) === Boolean(heldCrs) && tiploc < held)) {
      byStanox.set(stanox, tiploc);
    }
  }

  const byCrs = new Map<string, string>();
  for (const [tiploc, { crs, stanox }] of named) {
    if (crs === null) continue;
    const held = byCrs.get(crs);
    const isReported = stanox !== null && byStanox.get(stanox) === tiploc;
    const heldIsReported = held !== undefined && byStanox.get(named.get(held)?.stanox ?? "") === held;
    if (held === undefined || (isReported && !heldIsReported)) byCrs.set(crs, tiploc);
  }

  for (const row of rowsOf(input.smart, "BERTHDATA")) {
    const read = readSmartRow(row);
    if (Result.isFailure(read)) {
      rowsRefused++;
      continue;
    }
    const { TD: area, EVENT: event } = read.success;
    const tiploc = byStanox.get(textOrNull(read.success.STANOX) ?? "");
    if (tiploc === undefined) continue;
    const known = inside.get(area);
    if (known) known.add(tiploc);
    else inside.set(area, new Set([tiploc]));
    // A and C are arrivals, so the train is at the place once it is in the berth it steps to.
    const arriving = event === "A" || event === "C";
    const berth = textOrNull(arriving ? read.success.TOBERTH : read.success.FROMBERTH);
    if (berth === null) continue;
    const key = berthKey(area, berth);
    if (!anchors.has(key) || arriving) anchors.set(key, { tiploc, platform: textOrNull(read.success.PLATFORM) });
  }

  for (const bit of input.signals ?? []) {
    const address = `${bit.area}:${bit.address}`;
    const known = bits.get(address);
    if (known) known.push(bit);
    else bits.set(address, [bit]);
    const inArea = bitsByArea.get(bit.area);
    if (inArea) inArea.push(bit);
    else bitsByArea.set(bit.area, [bit]);
    if (bit.kind === "aspect" && bit.berth !== null) signals.set(berthKey(bit.area, bit.berth), bit);
  }

  return {
    place: (tiploc) => {
      const station = stationAt(tiploc) ?? getGbStation(named.get(tiploc)?.crs ?? "");
      return {
        tiploc,
        crs: named.get(tiploc)?.crs ?? station?.crs ?? null,
        name: station?.name ?? named.get(tiploc)?.name ?? null,
        lat: station?.lat ?? null,
        lon: station?.lon ?? null,
      };
    },
    tiplocOfStanox: (stanox) => byStanox.get(stanox) ?? null,
    stanoxOf: (tiploc) => named.get(tiploc)?.stanox ?? null,
    tiplocOfCrs: (crs) => byCrs.get(crs) ?? getGbStation(crs)?.tiploc ?? null,
    anchorOf: (area, berth) => anchors.get(berthKey(area, berth)) ?? null,
    tiplocsIn: (area) => inside.get(area) ?? EMPTY,
    signalBits: (area, address) => bits.get(`${area}:${address}`) ?? [],
    signalsIn: (area) => bitsByArea.get(area) ?? [],
    signalAt: (area, berth) => signals.get(berthKey(area, berth)) ?? null,
    lateReason: (code) => input.lateReasons?.[code] ?? null,
    cancelReason: (code) => input.cancelReasons?.[code] ?? null,
    size: { places: byStanox.size, berths: anchors.size },
    rowsRefused,
  };
}
