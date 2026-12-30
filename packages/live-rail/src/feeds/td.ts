/**
 * Network Rail train describer messages (`TD_ALL_SIG_AREA`). C-class messages move four-character
 * descriptions between berths; S-class messages carry a bitmap of signalling equipment.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { EpochText, isRecord, parseJson, type Rejection } from "./frame.ts";

const Area = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{2}$/));
const Berth = Schema.String.check(Schema.isPattern(/^\S{1,4}$/));
const Description = Schema.String.check(Schema.isMaxLength(4));
const HexByte = Schema.String.check(Schema.isPattern(/^[0-9A-Fa-f]{2}$/));
const HexBytes = Schema.String.check(Schema.isPattern(/^([0-9A-Fa-f]{2}){1,4}$/));

const header = { time: EpochText, area_id: Area };
const signalling = Schema.Struct({ ...header, address: HexByte, data: HexBytes });

const bodies = {
  CA_MSG: Schema.decodeUnknownResult(Schema.Struct({ ...header, from: Berth, to: Berth, descr: Description })),
  CB_MSG: Schema.decodeUnknownResult(Schema.Struct({ ...header, from: Berth, descr: Description })),
  CC_MSG: Schema.decodeUnknownResult(Schema.Struct({ ...header, to: Berth, descr: Description })),
  CT_MSG: Schema.decodeUnknownResult(Schema.Struct(header)),
  SF_MSG: Schema.decodeUnknownResult(signalling),
  SG_MSG: Schema.decodeUnknownResult(signalling),
  SH_MSG: Schema.decodeUnknownResult(signalling),
};

export type TdMessage = { readonly at: number; readonly area: string } & (
  | { readonly type: "step"; readonly from: string; readonly to: string; readonly description: string }
  | { readonly type: "cancel"; readonly from: string; readonly description: string }
  | { readonly type: "interpose"; readonly to: string; readonly description: string }
  | { readonly type: "heartbeat" }
  /** `bytes` starts at `address` in the area's signalling bitmap. */
  | { readonly type: "signalling"; readonly address: number; readonly bytes: readonly number[] }
);

export interface TdBatch {
  readonly messages: readonly TdMessage[];
  readonly rejected: readonly Rejection[];
}

function readItem(item: unknown): TdMessage | Rejection {
  const key = isRecord(item) ? Object.keys(item)[0] : undefined;
  if (!isRecord(item) || key === undefined || !Object.hasOwn(bodies, key)) {
    return { feed: "td", message: "unknown", reason: "unknown-message" };
  }
  const refused: Rejection = { feed: "td", message: key, reason: "invalid-field" };
  switch (key as keyof typeof bodies) {
    case "CA_MSG": {
      const body = bodies.CA_MSG(item[key]);
      if (Result.isFailure(body)) return refused;
      const { time, area_id: area, from, to, descr } = body.success;
      return { type: "step", at: Number(time), area, from, to, description: descr.trim() };
    }
    case "CB_MSG": {
      const body = bodies.CB_MSG(item[key]);
      if (Result.isFailure(body)) return refused;
      const { time, area_id: area, from, descr } = body.success;
      return { type: "cancel", at: Number(time), area, from, description: descr.trim() };
    }
    case "CC_MSG": {
      const body = bodies.CC_MSG(item[key]);
      if (Result.isFailure(body)) return refused;
      const { time, area_id: area, to, descr } = body.success;
      return { type: "interpose", at: Number(time), area, to, description: descr.trim() };
    }
    case "CT_MSG": {
      const body = bodies.CT_MSG(item[key]);
      if (Result.isFailure(body)) return refused;
      return { type: "heartbeat", at: Number(body.success.time), area: body.success.area_id };
    }
    case "SF_MSG":
    case "SG_MSG":
    case "SH_MSG": {
      const body = bodies.SF_MSG(item[key]);
      if (Result.isFailure(body)) return refused;
      const { time, area_id: area, address, data } = body.success;
      const bytes = (data.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
      return { type: "signalling", at: Number(time), area, address: Number.parseInt(address, 16), bytes };
    }
  }
}

/** Reads one frame, which holds one message or a list. A bad message never costs its neighbours. */
export function decodeTd(payload: unknown): TdBatch {
  const parsed = parseJson(payload);
  if (!parsed.ok) return { messages: [], rejected: [{ feed: "td", message: "frame", reason: "not-json" }] };
  const messages: TdMessage[] = [];
  const rejected: Rejection[] = [];
  for (const item of Array.isArray(parsed.value) ? parsed.value : [parsed.value]) {
    const read = readItem(item);
    if ("reason" in read) rejected.push(read);
    else messages.push(read);
  }
  return { messages, rejected };
}

/** Markers signallers put in a berth to show the line is blocked or taken out of use. */
const POSSESSION_MARKERS = new Set(["SHUT", "BLOK", "BLKD", "POSS", "-T3-", "-EO-", "****"]);

export type DescriptionKind = "train" | "possession" | "other";

/** Tells a headcode from a possession marker from anything else (clocks, link status, free text). */
export function describeBerthText(description: string): DescriptionKind {
  if (/^\d[A-Z]\d{2}$/.test(description)) return "train";
  return POSSESSION_MARKERS.has(description) ? "possession" : "other";
}
