import type { LiveScope, LiveTrain } from "@open-gbr/live-rail";
import { useMemo, useState } from "react";
import { drawnAt } from "../lib/feed-status.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import type { LivePicture } from "../lib/live-feed.ts";
import { BANDS, matchesFilter, NO_FILTER, type TrainFilter } from "../lib/live-trains.ts";
import { GREAT_BRITAIN, scopeFor, type Bounds } from "../lib/map-scope.ts";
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
  /** The chosen train, wherever it is. */
  readonly chosen: LiveTrain | null;
  readonly isFollowed: boolean;
  /** The signalling area to open on. */
  readonly area: string | undefined;
  readonly onTrain: (train: LiveTrain) => void;
  readonly onStation: (crs: string) => void;
  readonly onArea: (area: string) => void;
  readonly onUnfollow: () => void;
  /** The part of the country being followed. */
  readonly scope: LiveScope;
  readonly onScope: (scope: LiveScope) => void;
}

/** The trains on the part of the map on screen, with the same trains in a list beside it. */
export function LiveMap({ locale, live: { feed, picture }, chosen, isFollowed, area, onTrain, onStation, onArea, onUnfollow, scope, onScope }: LiveMapProps) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [held, setHeld] = useState<{ readonly picture: LivePicture; readonly at: number } | null>(null);
  const now = () => {
    if (held) return held.at;
    const at = feed?.now() ?? Date.now();
    return picture.snapshot ? drawnAt(picture.snapshot.feed, at) : at;
  };
  // Someone who types a headcode wants that train, wherever the map is.
  const scopeOf = ({ text }: TrainFilter, view?: Bounds): LiveScope =>
    text.trim() !== "" ? GREAT_BRITAIN : view ? scopeFor(view, scope) : scope;

  const { snapshot } = held?.picture ?? picture;
  const inView = snapshot?.trains ?? NONE;
  // The chosen train stays on the map whatever the filter says, and also once it has left the part being followed.
  const trains = useMemo(
    () => (chosen === null || inView.some(({ id }) => id === chosen.id) ? inView : [...inView, chosen]),
    [inView, chosen],
  );
  const matching = useMemo(
    () => trains.filter((train) => train.id === chosen?.id || matchesFilter(train, filter, locale)),
    [trains, filter, chosen, locale],
  );

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8">
      <div className="grid min-w-0 content-start gap-4">
        <RailMap
          locale={locale}
          trains={matching}
          chosen={chosen?.id ?? null}
          isFollowed={isFollowed}
          area={area}
          now={now}
          onTrain={onTrain}
          onStation={onStation}
          onArea={onArea}
          onGrab={onUnfollow}
          onView={(view) => onScope(scopeOf(filter, view))}
        />
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button size="sm" onClick={() => setHeld(held ? null : { picture, at: now() })}>
              {t(locale, held ? "map.resume" : "map.pause")}
            </Button>
            {held && <p className="text-ui font-semibold text-ink">{t(locale, "map.paused", { time: londonNow(new Date(held.at)).time })}</p>}
          </div>
          <ul aria-label={t(locale, "map.key")} className="flex list-none flex-wrap gap-x-3 gap-y-2 p-0">
            {BANDS.map((band) => (
              <li key={band} className="flex items-center gap-1.5 text-micro font-medium whitespace-nowrap text-ink">
                {/* The map is drawn in the night colours, so the key is too, or its marks would not be the ones on the map. */}
                <span className="reg-night grid size-5 shrink-0 place-items-center rounded-sm border border-hairline-strong bg-panel">
                  <TrainMark band={band} />
                </span>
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
        isPart={snapshot?.scope.kind === "bbox"}
        filter={filter}
        onFilter={(next) => {
          setFilter(next);
          onScope(scopeOf(next));
        }}
        chosen={chosen?.id ?? null}
        onChoose={onTrain}
      />
    </div>
  );
}
