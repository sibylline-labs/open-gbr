import type { LiveTrain } from "@open-gbr/live-rail";
import { useMemo, useState } from "react";
import { drawnAt } from "../lib/feed-status.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import type { LivePicture } from "../lib/live-feed.ts";
import { BANDS, matchesFilter, NO_FILTER } from "../lib/live-trains.ts";
import { TRAIN_MARKS } from "../lib/train-marks.ts";
import type { UsedFeed } from "../lib/use-live-feed.ts";
import { LiveTrains } from "./LiveTrains.tsx";
import { RailMap } from "./RailMap.tsx";
import { TrainMark } from "./TrainMark.tsx";
import { Button } from "@/components/ui/button";

const NONE: readonly LiveTrain[] = [];

export interface LiveMapProps {
  readonly locale: Locale;
  readonly live: UsedFeed;
  /** The id of the chosen train. */
  readonly chosen: string | null;
  readonly isFollowed: boolean;
  /** The signalling area to open on. */
  readonly area: string | undefined;
  readonly onTrain: (train: LiveTrain) => void;
  readonly onStation: (crs: string) => void;
  readonly onArea: (area: string) => void;
  readonly onUnfollow: () => void;
}

/** Every train in Great Britain on a map, with the same trains in a list beside it. */
export function LiveMap({ locale, live: { feed, picture }, chosen, isFollowed, area, onTrain, onStation, onArea, onUnfollow }: LiveMapProps) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [held, setHeld] = useState<{ readonly picture: LivePicture; readonly at: number } | null>(null);
  const now = () => {
    if (held) return held.at;
    const at = feed?.now() ?? Date.now();
    return picture.snapshot ? drawnAt(picture.snapshot.feed, at) : at;
  };
  const trains = (held?.picture ?? picture).snapshot?.trains ?? NONE;
  const matching = useMemo(
    // The chosen train stays on the map whatever the filter says.
    () => trains.filter((train) => train.id === chosen || matchesFilter(train, filter)),
    [trains, filter, chosen],
  );

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8">
      <div className="grid min-w-0 content-start gap-4">
        <RailMap
          locale={locale}
          trains={matching}
          chosen={chosen}
          isFollowed={isFollowed}
          area={area}
          now={now}
          onTrain={onTrain}
          onStation={onStation}
          onArea={onArea}
          onGrab={onUnfollow}
        />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <Button size="sm" onClick={() => setHeld(held ? null : { picture, at: now() })}>
            {t(locale, held ? "map.resume" : "map.pause")}
          </Button>
          {held && <p className="text-ui font-semibold text-ink">{t(locale, "map.paused", { time: londonNow(new Date(held.at)).time })}</p>}
          <ul aria-label={t(locale, "map.key")} className="flex list-none flex-wrap gap-x-5 gap-y-2 p-0">
            {BANDS.map((band) => (
              <li key={band} className="flex items-center gap-2 text-ui text-ink">
                <TrainMark band={band} />
                {t(locale, TRAIN_MARKS[band].labelKey)}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-micro text-ink-3">{t(locale, "map.credit")}</p>
      </div>
      <LiveTrains
        locale={locale}
        trains={trains}
        matching={matching}
        filter={filter}
        onFilter={setFilter}
        chosen={chosen}
        onChoose={onTrain}
      />
    </div>
  );
}
