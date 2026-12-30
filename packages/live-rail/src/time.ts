/** UK railway clocks. Feeds send wall-clock times with no zone, so each is turned into an epoch here. */
const HOUR_MS = 3_600_000;
const DAY_S = 86_400;
const HOUR_S = 3_600;

/** 01:00 UTC on the last Sunday of a month, when UK clocks change. `month` counts from 0. */
function clockChange(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, lastDay.getUTCDate() - lastDay.getUTCDay(), 1);
}

/** How far UK clocks are ahead of UTC at an instant. */
export function ukOffsetMs(epochMs: number): number {
  const year = new Date(epochMs).getUTCFullYear();
  return epochMs >= clockChange(year, 2) && epochMs < clockChange(year, 9) ? HOUR_MS : 0;
}

/** Reads a UK wall-clock time that was written down as if it were UTC. */
export function ukWallToEpoch(wallMs: number): number {
  return wallMs - ukOffsetMs(wallMs - HOUR_MS);
}

/** The UK calendar date at an instant, as `YYYY-MM-DD`. */
export function ukDate(epochMs: number): string {
  return new Date(epochMs + ukOffsetMs(epochMs)).toISOString().slice(0, 10);
}

/** `HH:MM` or `HH:MM:SS` as seconds past midnight. */
export function clockSeconds(clock: string): number {
  const [hours, minutes, seconds] = clock.split(":");
  return Number(hours) * HOUR_S + Number(minutes) * 60 + Number(seconds ?? 0);
}

/**
 * Seconds from one clock time to another by Darwin's published rule: more than 6 hours back means
 * midnight was crossed, more than 18 hours forward means it was crossed going back.
 */
export function clockDelta(from: number, to: number): number {
  const delta = to - from;
  if (delta < -6 * HOUR_S) return delta + DAY_S;
  if (delta > 18 * HOUR_S) return delta - DAY_S;
  return delta;
}

/** The instant a clock time falls on, given a nearby instant it belongs with. */
export function clockNear(referenceMs: number, clock: string): number {
  const wall = referenceMs + ukOffsetMs(referenceMs);
  const secondsOfDay = Math.floor(wall / 1000) % DAY_S;
  return ukWallToEpoch(wall - (wall % 1000) + clockDelta(secondsOfDay, clockSeconds(clock)) * 1000);
}

/** The instant of a clock time on a UK date. */
export function clockOn(date: string, clock: string): number {
  return ukWallToEpoch(Date.parse(`${date}T00:00:00Z`) + clockSeconds(clock) * 1000);
}

/** UK wall-clock time as `HH:MM`, or `HH:MM:SS` when it falls between minutes. */
export function ukClock(epochMs: number): string {
  const clock = new Date(epochMs + ukOffsetMs(epochMs)).toISOString().slice(11, 19);
  return clock.endsWith(":00") ? clock.slice(0, 5) : clock;
}
