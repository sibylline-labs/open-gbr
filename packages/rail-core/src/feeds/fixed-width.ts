import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError } from "@sibylline-labs/hera/core";
import { parsePenceDigits, type Pence } from "../money.ts";

/** A calendar date as `YYYY-MM-DD`, so dates compare correctly as strings. */
export type IsoDate = string & { readonly _brand: "IsoDate" };

/** The date RSPS feeds use for "no defined end date". */
export const OPEN_END = "2999-12-31" as IsoDate;

/** Names the file, line and field at fault, never the content of the line. */
export class FeedParseError extends HeraError.define("FeedParseError", {
  code: "unprocessable_entity",
  status: 422,
  publicMessage: "A rail data feed file does not match its published record layout",
  fields: { file: Schema.String, line: Schema.Number, field: Schema.String },
}) {}

class FeedFault extends Error {
  readonly field: string;
  constructor(field: string) {
    super(field);
    this.field = field;
  }
}

/** Rejects the record being read. Only valid inside a `parseFeed` callback. */
export function refuse(field: string): never {
  throw new FeedFault(field);
}

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` for a real calendar day, else `null`. */
export function toIsoDate(text: string): IsoDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(ms).toISOString().slice(0, 10) === text ? (text as IsoDate) : null;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10) as IsoDate;
}

/** Monday is 0, matching the first flag of an RSPS days-run mask. */
export function weekdayIndex(date: IsoDate): number {
  return (new Date(Date.parse(date)).getUTCDay() + 6) % 7;
}

/** One fixed-width record, addressed by the 1-based inclusive positions the RSPS specs print. */
export class FeedLine {
  readonly raw: string;
  constructor(raw: string) {
    this.raw = raw;
  }

  slice(from: number, to: number): string {
    return this.raw.slice(from - 1, to);
  }

  text(from: number, to: number): string {
    return this.slice(from, to).trim();
  }

  required(field: string, from: number, to: number): string {
    return this.text(from, to) || refuse(field);
  }

  match(field: string, from: number, to: number, pattern: RegExp): string {
    const value = this.slice(from, to);
    return pattern.test(value) ? value : refuse(field);
  }

  integer(field: string, from: number, to: number): number {
    const value = this.text(from, to);
    return /^\d+$/.test(value) ? Number(value) : refuse(field);
  }

  pence(field: string, from: number, to: number): Pence {
    return parsePenceDigits(this.slice(from, to)) ?? refuse(field);
  }

  /** `ddmmyyyy`, the fares and routeing guide date format. */
  date(field: string, from: number): IsoDate {
    return parseDdmmyyyy(this.slice(from, from + 7)) ?? refuse(field);
  }

  /** `yymmdd`, the CIF date format; `999999` is open-ended. */
  cifDate(field: string, from: number): IsoDate {
    const value = this.slice(from, from + 5);
    if (value === "999999") return OPEN_END;
    const century = Number(value.slice(0, 2)) < 60 ? "20" : "19";
    const iso = `${century}${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4, 6)}`;
    return toIsoDate(iso) ?? refuse(field);
  }

  /** `hhmm` as minutes past midnight. */
  minutes(field: string, from: number): number {
    return parseHhmm(this.slice(from, from + 3)) ?? refuse(field);
  }
}

export function parseDdmmyyyy(value: string): IsoDate | null {
  return toIsoDate(`${value.slice(4, 8)}-${value.slice(2, 4)}-${value.slice(0, 2)}`);
}

/** `dd/mm/yyyy`, used by RSPS5046 `.ALF` Additional Fixed Links optional date bounds. */
export function parseDdSlashMmSlashYyyy(value: string): IsoDate | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return null;
  return toIsoDate(`${match[3]}-${match[2]}-${match[1]}`);
}

export function parseHhmm(value: string): number | null {
  if (!/^([01]\d|2[0-3])[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(2, 4));
}

/** `hhmm` allowing `2400` (`1440` minutes) for end-of-day windows in `.ALF` fixed links. */
export function parseHhmmAllow2400(value: string): number | null {
  if (value === "2400") return 1440;
  return parseHhmm(value);
}

const DECLARED_COUNT = /^\/!! (?:Records:\s*(\d+)|End of file \((\d+) records\))/;

/**
 * Runs `read` over every record of a feed file. `/` lines are comments; when one declares a record
 * count, a file holding a different number is refused as truncated.
 */
export function parseFeed(
  file: string,
  text: string,
  read: (line: FeedLine) => void,
  finish?: () => void,
): Effect.Effect<void, FeedParseError> {
  return Effect.suspend(() => {
    let number = 0;
    let records = 0;
    let declared: number | null = null;
    try {
      for (let start = 0; start < text.length; ) {
        const newline = text.indexOf("\n", start);
        const end = newline === -1 ? text.length : newline;
        const raw = text.slice(start, text[end - 1] === "\r" ? end - 1 : end);
        start = end + 1;
        number += 1;
        if (raw.trim() === "") continue;
        if (raw.startsWith("/")) {
          const count = DECLARED_COUNT.exec(raw);
          if (count) declared = Number(count[1] ?? count[2]);
          continue;
        }
        records += 1;
        read(new FeedLine(raw));
      }
      if (declared !== null && declared !== records) refuse("record count");
      finish?.();
      return Effect.void;
    } catch (cause) {
      if (cause instanceof FeedFault) {
        return Effect.fail(new FeedParseError({ file, line: number, field: cause.field }));
      }
      throw cause;
    }
  });
}
