import * as Effect from "effect/Effect";
import {
  buildRailDataset,
  createSnapshotLoader,
  createStationTimetablePlanner,
  kvSnapshotStore,
  r2SnapshotStore,
  r2StationTimetableStore,
  seedFeeds,
  type FeedParseError,
  type IsoDate,
  type KvNamespaceLike,
  type R2BinaryBucketLike,
  type R2BucketLike,
  type RailDataset,
  type SnapshotLoaderError,
  type StationTimetableError,
  type StationTimetablePlanner,
} from "@open-gbr/rail-core";

export interface JourneyEnv {
  readonly RDM_SNAPSHOT_R2?: R2BucketLike;
  readonly RDM_SNAPSHOT_KV?: KvNamespaceLike;
  readonly RDM_SNAPSHOT_PREFIX?: string;
  /** Optional R2 bucket holding station-indexed published National Rail timetable shards. */
  readonly TIMETABLE_R2?: R2BinaryBucketLike;
  readonly TIMETABLE_PREFIX?: string;
}

export type JourneySnapshotSourceKind = "seed" | "r2" | "kv";
export type JourneyDatasetError = FeedParseError | SnapshotLoaderError | StationTimetableError;

export interface JourneySnapshotMeta {
  readonly source: JourneySnapshotSourceKind;
  readonly snapshotId: string | null;
  readonly timetableFeed?: string | null;
}

export interface JourneyDatasetSource {
  readonly kind: JourneySnapshotSourceKind;
  readonly stationsDataset: () => Effect.Effect<RailDataset, JourneyDatasetError>;
  readonly faresDataset: (
    from: string,
    date: IsoDate,
  ) => Effect.Effect<RailDataset, JourneyDatasetError>;
  readonly timetableDataset: (date: IsoDate) => Effect.Effect<RailDataset, JourneyDatasetError>;
  readonly journeyFaresDataset: (
    date: IsoDate,
    fareOriginCrs: readonly string[],
  ) => Effect.Effect<RailDataset, JourneyDatasetError>;
  readonly stationTimetable?: StationTimetablePlanner;
  readonly snapshotMeta: () => Effect.Effect<JourneySnapshotMeta, never>;
}

let seeded: RailDataset | undefined;

/** The corridor seed pack, parsed on the first request and held for the life of the isolate. */
export const currentDataset: Effect.Effect<RailDataset, FeedParseError> = Effect.suspend(() =>
  seeded
    ? Effect.succeed(seeded)
    : Effect.tap(buildRailDataset(seedFeeds()), (dataset) =>
        Effect.sync(() => {
          seeded = dataset;
        }),
      ),
);

/** Zero-key default dataset source backed by the 3-corridor seed pack. */
export const seedJourneySource: JourneyDatasetSource = {
  kind: "seed",
  stationsDataset: () => currentDataset,
  faresDataset: () => currentDataset,
  timetableDataset: () => currentDataset,
  journeyFaresDataset: () => currentDataset,
  snapshotMeta: () => Effect.succeed({ source: "seed", snapshotId: null }),
};

/**
 * Selects the live partitioned RDM snapshot store (R2 or KV) when bound, or the zero-key seed
 * pack when no snapshot binding is configured. Live bindings fail closed (`503`) if missing or
 * corrupt rather than silently falling back to the seed pack.
 */
export function createJourneySource(env?: JourneyEnv): JourneyDatasetSource {
  if (!env) return seedJourneySource;
  const stationTimetable = env.TIMETABLE_R2
    ? createStationTimetablePlanner(
        r2StationTimetableStore(env.TIMETABLE_R2, env.TIMETABLE_PREFIX),
      )
    : undefined;

  const live = env.RDM_SNAPSHOT_R2
    ? {
        kind: "r2" as const,
        store: r2SnapshotStore(env.RDM_SNAPSHOT_R2, env.RDM_SNAPSHOT_PREFIX),
      }
    : env.RDM_SNAPSHOT_KV
      ? {
          kind: "kv" as const,
          store: kvSnapshotStore(env.RDM_SNAPSHOT_KV, env.RDM_SNAPSHOT_PREFIX),
        }
      : null;

  if (!live) {
    if (!stationTimetable) return seedJourneySource;
    return {
      ...seedJourneySource,
      stationTimetable,
      snapshotMeta: () =>
        Effect.match(stationTimetable.getManifest(), {
          onFailure: () => ({ source: "seed" as const, snapshotId: null, timetableFeed: null }),
          onSuccess: (manifest) => ({
            source: "seed" as const,
            snapshotId: null,
            timetableFeed: manifest?.feedVersion ?? null,
          }),
        }),
    };
  }

  const loader = createSnapshotLoader(live.store);
  return {
    kind: live.kind,
    stationsDataset: () => loader.loadStationsDataset(),
    faresDataset: (from, date) => loader.loadFaresDataset(from, date),
    timetableDataset: (date) => loader.loadTimetableDataset(date),
    journeyFaresDataset: (date, fareOriginCrs) => loader.loadJourneyDataset(date, fareOriginCrs),
    ...(stationTimetable ? { stationTimetable } : {}),
    snapshotMeta: () =>
      Effect.match(loader.getManifest(), {
        onFailure: () => ({ source: live.kind, snapshotId: null }),
        onSuccess: (manifest) => ({ source: live.kind, snapshotId: manifest.snapshotId }),
      }),
  };
}

const sources = new WeakMap<JourneyEnv, JourneyDatasetSource>();

/** Returns one cached dataset source per Worker `env` object so shard caches survive requests. */
export function sourceForEnv(env?: JourneyEnv): JourneyDatasetSource {
  if (!env || (!env.RDM_SNAPSHOT_R2 && !env.RDM_SNAPSHOT_KV && !env.TIMETABLE_R2)) {
    return seedJourneySource;
  }
  const existing = sources.get(env);
  if (existing !== undefined) return existing;
  const created = createJourneySource(env);
  sources.set(env, created);
  return created;
}
