/** A small published timetable for the browser tests, put in the bucket the journey Worker reads. */
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";

const DAY_MS = 86_400_000;
export const dayAfter = (days: number): string => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
const HORIZON = 35;

type Stop = readonly [crs: string, minute: number];
/** One train. Days count from today, and minutes from midnight. */
export const service = (uid: string, toc: string, days: readonly number[], stops: readonly Stop[], isBus: 0 | 1 = 0) =>
  [
    uid,
    toc,
    isBus,
    days.reduce((bits, day) => bits | (1n << BigInt(day)), 0n).toString(36),
    stops.map(([crs, minute], i) => [crs, minute, minute, null, i === stops.length - 1 ? 0 : 1, i === 0 ? 0 : 1]),
  ] as const;

export async function publishTimetable(topology: TopologyHandle, services: readonly ReturnType<typeof service>[]): Promise<void> {
  const bucket = await topology.worker("open-gbr-journey").getR2Bucket("TIMETABLE_R2");
  const stations = new Set(services.flatMap(([, , , , calls]) => calls.map(([crs]) => String(crs))));
  for (const crs of stations) {
    const calling = services.filter(([, , , , calls]) => calls.some(([at]) => at === crs));
    await bucket.put(`timetable/s/${crs}.json.gz`, Bun.gzipSync(JSON.stringify(calling)));
  }
  await bucket.put(
    "timetable/manifest.json",
    JSON.stringify({
      schemaVersion: 1,
      feedVersion: "TEST.ZIP",
      builtAt: `${dayAfter(0)}T00:00:00.000Z`,
      validFrom: dayAfter(0),
      validTo: dayAfter(HORIZON - 1),
      horizonDays: HORIZON,
      stationCount: stations.size,
      tripCount: services.length,
      shardedStations: [],
    }),
  );
}
