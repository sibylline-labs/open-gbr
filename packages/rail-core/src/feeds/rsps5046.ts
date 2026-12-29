/**
 * RSPS5046 (P-04-02) timetable feed: the CIF schedule file (`.MCA`) and the Master Station Names
 * file (`.MSN`). Full refreshes only; an update record is refused rather than half-applied.
 */
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { parseFeed, refuse, type FeedLine, type IsoDate } from "./fixed-width.ts";

export interface Tiploc {
  readonly tiploc: string;
  readonly nlc: string;
  readonly description: string;
  readonly crs: string | null;
}

/** `C` cancels, `O` overlays and `P` is the permanent schedule; `N` is a new short-term one. */
export type StpIndicator = "C" | "N" | "O" | "P";

/**
 * One location of a schedule. Public times are minutes past midnight of the day the train starts,
 * so a call after midnight is over 1439. `null` means the feed gives no public time.
 */
export interface ScheduleCall {
  readonly tiploc: string;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly platform: string | null;
  readonly canBoard: boolean;
  readonly canAlight: boolean;
}

export interface Schedule {
  readonly uid: string;
  readonly runsFrom: IsoDate;
  readonly runsTo: IsoDate;
  /** Seven `0`/`1` flags, Monday first. */
  readonly daysRun: string;
  /** Bank-holiday code as published; the feed's own STP cancellations carry the effect. */
  readonly bankHoliday: string | null;
  readonly headcode: string | null;
  readonly stp: StpIndicator;
  readonly toc: string | null;
  readonly calls: readonly ScheduleCall[];
}

export interface TimetableFile {
  readonly tiplocs: readonly Tiploc[];
  readonly schedules: readonly Schedule[];
  /** Record types that are recognised but not modelled, with how many were seen. */
  readonly ignored: Readonly<Record<string, number>>;
}

const IGNORED = new Set(["HD", "AA", "CR", "ZZ"]);

function activities(field: string): ReadonlySet<string> {
  return new Set((field.match(/.{1,2}/g) ?? []).map((code) => code.trim()).filter(Boolean));
}

function scheduled(line: FeedLine, from: number): number | null {
  return line.text(from, from + 4) === "" ? null : line.minutes("scheduled time", from);
}

/** Public times default to `0000`, which the spec defines as "no public time". */
function publicTime(line: FeedLine, from: number, near: number | null): number | null {
  const minutes = line.minutes("public time", from);
  if (minutes === 0 || near === null) return null;
  return minutes + Math.round((near - minutes) / 1440) * 1440;
}

class ScheduleReader {
  readonly #base: Omit<Schedule, "toc" | "calls">;
  readonly #calls: ScheduleCall[] = [];
  #toc: string | null = null;
  #clock = 0;
  #complete = false;

  constructor(line: FeedLine) {
    if (line.slice(3, 3) !== "N") refuse("transaction type");
    this.#base = {
      uid: line.required("train UID", 4, 9),
      runsFrom: line.cifDate("date runs from", 10),
      runsTo: line.cifDate("date runs to", 16),
      daysRun: line.match("days run", 22, 28, /^[01]{7}$/),
      bankHoliday: line.text(29, 29) || null,
      headcode: line.text(33, 36) || null,
      stp: line.match("STP indicator", 80, 80, /^[CNOP]$/) as StpIndicator,
    };
  }

  extra(line: FeedLine): void {
    this.#toc = line.text(12, 13) || null;
  }

  /** Carries working times past midnight: each is at or after the one before it. */
  #advance(minutes: number | null): number | null {
    if (minutes === null) return null;
    let at = minutes;
    while (at < this.#clock) at += 1440;
    this.#clock = at;
    return at;
  }

  origin(line: FeedLine): void {
    if (this.#calls.length > 0) refuse("record sequence");
    const at = this.#advance(line.minutes("scheduled time", 11));
    this.#push(line, null, publicTime(line, 16, at), line.text(20, 22), line.slice(30, 41));
  }

  intermediate(line: FeedLine): void {
    if (this.#calls.length === 0 || this.#complete) refuse("record sequence");
    const arrives = this.#advance(scheduled(line, 11));
    const departs = this.#advance(scheduled(line, 16));
    this.#push(
      line,
      publicTime(line, 26, arrives),
      publicTime(line, 30, departs),
      line.text(34, 36),
      line.slice(43, 54),
    );
  }

  terminus(line: FeedLine): void {
    if (this.#calls.length === 0 || this.#complete) refuse("record sequence");
    const at = this.#advance(line.minutes("scheduled time", 11));
    this.#push(line, publicTime(line, 16, at), null, line.text(20, 22), line.slice(26, 37));
    this.#complete = true;
  }

  #push(
    line: FeedLine,
    arrival: number | null,
    departure: number | null,
    platform: string,
    activity: string,
  ): void {
    const codes = activities(activity);
    const advertised = !codes.has("N") && !codes.has("S");
    this.#calls.push({
      tiploc: line.required("location", 3, 9),
      arrival,
      departure,
      platform: platform || null,
      canBoard: advertised && departure !== null && !codes.has("D"),
      canAlight: advertised && arrival !== null && !codes.has("U"),
    });
  }

  close(): Schedule {
    if (!this.#complete && this.#base.stp !== "C") refuse("terminating location");
    return { ...this.#base, toc: this.#toc, calls: this.#calls };
  }
}

export const parseTimetable = heraFn("RailCore.parseTimetable")(function* (
  text: string,
  file: string = "MCA",
) {
  const tiplocs: Tiploc[] = [];
  const schedules: Schedule[] = [];
  const ignored: Record<string, number> = {};
  let open: ScheduleReader | null = null;
  const close = () => {
    if (open) schedules.push(open.close());
    open = null;
  };
  const current = () => open ?? refuse("record sequence");

  yield* parseFeed(
    file,
    text,
    (line) => {
      const type = line.slice(1, 2);
      switch (type) {
        case "BS":
          close();
          open = new ScheduleReader(line);
          return;
        case "BX":
          return current().extra(line);
        case "LO":
          return current().origin(line);
        case "LI":
          return current().intermediate(line);
        case "LT":
          return current().terminus(line);
        case "TI":
          tiplocs.push({
            tiploc: line.required("TIPLOC", 3, 9),
            nlc: line.text(12, 17),
            description: line.text(19, 44),
            crs: line.text(54, 56) || null,
          });
          return;
        default:
          if (!IGNORED.has(type)) refuse("record identity");
          ignored[type] = (ignored[type] ?? 0) + 1;
      }
    },
    close,
  );
  return { tiplocs, schedules, ignored } satisfies TimetableFile;
});

export interface StationName {
  readonly name: string;
  /** `9` marks a subsidiary timing point of a station that has its own row. */
  readonly interchange: number;
  readonly tiploc: string;
  readonly crs: string;
  readonly changeMinutes: number;
}

export interface StationNamesFile {
  readonly stations: readonly StationName[];
  readonly aliases: readonly { readonly name: string; readonly alias: string }[];
}

/** `.MSN`. Only station (`A`) and alias (`L`) rows are read; the rest is editor history. */
export const parseStationNames = heraFn("RailCore.parseStationNames")(function* (
  text: string,
  file: string = "MSN",
) {
  const stations: StationName[] = [];
  const aliases: { name: string; alias: string }[] = [];
  yield* parseFeed(file, text, (line) => {
    const type = line.slice(1, 1);
    if (type === "A" && line.slice(31, 39) !== "FILE-SPEC") {
      stations.push({
        name: line.required("station name", 6, 31),
        interchange: line.integer("interchange status", 36, 36),
        tiploc: line.required("TIPLOC", 37, 43),
        crs: line.match("CRS code", 50, 52, /^[A-Z]{3}$/),
        changeMinutes: line.integer("minimum change time", 64, 65),
      });
    } else if (type === "L") {
      aliases.push({
        name: line.required("station name", 6, 31),
        alias: line.required("station alias", 37, 62),
      });
    }
  });
  return { stations, aliases } satisfies StationNamesFile;
});
