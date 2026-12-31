/**
 * The published timetable, read through the host. The container holds no bucket binding and no credentials: the host
 * answers `TIMETABLE_HOST` from its own, and only for files under `timetable/`.
 */
import { loadDayTrips, toIsoDate, type DayTrip, type IsoDate, type StationTimetableStore } from "@open-gbr/rail-core";
import { indexTimetable, ukDate, type TimetableDay } from "@open-gbr/live-rail";
import type { EngineLogger } from "../log.ts";
import { keepLoaded } from "./keep-loaded.ts";

const ANSWER_MS = 30_000;
const REFRESH_MS = 3 * 3_600_000;
const DAY_MS = 86_400_000;
const DAY_MINUTES = 1_440;
/** Trains from the next day that can be activated and reported before midnight has passed. */
const TOMORROW_UNTIL_MINUTE = 6 * 60;

/** Reads files from `origin`. A missing file is `null`, and anything else that is not a file is an error. */
export function httpTimetableStore(origin: string, fetcher: typeof fetch = fetch): StationTimetableStore {
  const get = async (key: string): Promise<Response | null> => {
    const reply = await fetcher(new URL(key, origin), { signal: AbortSignal.timeout(ANSWER_MS) });
    if (reply.status === 404) return null;
    if (!reply.ok) throw new Error(`timetable read answered ${reply.status}`);
    return reply;
  };
  return {
    getText: async (key) => (await get(key))?.text() ?? null,
    getBytes: async (key) => {
      const reply = await get(key);
      return reply === null ? null : new Uint8Array(await reply.arrayBuffer());
    },
  };
}

const startsBefore = (minute: number) => (trip: DayTrip) => (trip.calls[0]?.departs ?? DAY_MINUTES) < minute;
const endsAfterMidnight = (trip: DayTrip) => (trip.calls.at(-1)?.arrives ?? 0) >= DAY_MINUTES;

/**
 * Today whole, the tail of yesterday that was still running after midnight, and the start of tomorrow. Returns no days
 * when nothing is published or today is outside it.
 */
export async function loadTimetable(store: StationTimetableStore, now: number): Promise<readonly TimetableDay[]> {
  const [yesterday, today, tomorrow] = [now - DAY_MS, now, now + DAY_MS].map((at) => toIsoDate(ukDate(at))!) as [IsoDate, IsoDate, IsoDate];
  const loaded = await loadDayTrips(store, [
    { date: today, keep: () => true },
    { date: yesterday, keep: endsAfterMidnight },
    { date: tomorrow, keep: startsBefore(TOMORROW_UNTIL_MINUTE) },
  ]);
  const days = [today, yesterday, tomorrow].flatMap((date) => {
    const trips = loaded?.get(date);
    return trips ? [indexTimetable(date, trips)] : [];
  });
  return days.some((day) => day.date === today) ? days : [];
}

export interface KeepTimetableOptions {
  readonly log: EngineLogger;
  readonly store: StationTimetableStore;
  readonly use: (days: readonly TimetableDay[]) => void;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
}

/** Loads the timetable now and every few hours. The last good one stays in use meanwhile. */
export function keepTimetable({ log, store, use, now = Date.now, wait }: KeepTimetableOptions): Promise<void> {
  return keepLoaded({
    everyMs: REFRESH_MS,
    ...(wait && { wait }),
    load: async () => {
      const started = now();
      const days = await loadTimetable(store, started);
      if (days.length === 0) throw new Error("No timetable is published for today");
      use(days);
      log.sync.info("live.timetable_loaded", {
        days: days.map(({ date, trips }) => `${date}:${trips.size}`).join(","),
        ms: now() - started,
        rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
      });
    },
    onFailed: (retryMs, error) => log.sync.warn("live.timetable_failed", { retryMs, error }),
  });
}
