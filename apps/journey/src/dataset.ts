import * as Effect from "effect/Effect";
import {
  buildRailDataset,
  seedFeeds,
  type FeedParseError,
  type RailDataset,
} from "../../../packages/rail-core/src/index.ts";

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
