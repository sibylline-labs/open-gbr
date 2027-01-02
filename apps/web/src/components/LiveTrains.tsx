import type { LiveTrain } from "@open-gbr/live-rail";
import { CircleX } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import { BANDS, bandOf, byDelay, delayText, type Band, type TrainFilter } from "../lib/live-trains.ts";
import { operatorName } from "../lib/operators.ts";
import { localiseStationName } from "../lib/stations.ts";
import { TRAIN_MARKS } from "../lib/train-marks.ts";
import { TrainLookup } from "./TrainLookup.tsx";
import { TrainMark } from "./TrainMark.tsx";
import { Button } from "@/components/ui/button";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/** Initial rows shown at once, and how many more each click adds. */
const MOST_SHOWN = 60;
const EVERY = "every";

const placeName = (name: string | null, locale: Locale): string =>
  name === null ? t(locale, "trains.noRoute") : localiseStationName(name, locale);

export const routeText = ({ origin, destination }: LiveTrain, locale: Locale): string =>
  origin === null || destination === null
    ? placeName(destination ?? origin, locale)
    : t(locale, "home.route", { from: placeName(origin, locale), to: placeName(destination, locale) });

export interface TrainButtonProps {
  readonly locale: Locale;
  readonly train: LiveTrain;
  readonly isChosen?: boolean;
  readonly onChoose: (train: LiveTrain) => void;
}

/** One train in a list: its headcode, where it runs and how late it is. */
export const TrainButton = ({ locale, train, isChosen = false, onChoose }: TrainButtonProps) => (
  <button
    type="button"
    aria-current={isChosen}
    onClick={() => onChoose(train)}
    className="grid w-full cursor-pointer grid-cols-[auto_auto_1fr] items-center gap-x-2.5 rounded-xs border-l-3 border-transparent px-2.5 py-2 text-left hover:bg-sunken aria-current:border-accent aria-current:bg-sunken"
  >
    <TrainMark band={bandOf(train)} />
    <span className="font-mono text-row font-semibold text-ink">{train.headcode}</span>
    <span className="text-right text-ui font-semibold text-ink tabular-nums">{delayText(train, locale)}</span>
    <span className="col-span-2 col-start-2 text-micro text-ink-2">{routeText(train, locale)}</span>
  </button>
);

/** The list's rows, with a fade over the last of them while more lie below, so that a row cut off by the edge reads as the list going on. */
function ScrollingList({ children }: { readonly children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const [isMore, setIsMore] = useState(false);
  const measure = (): void => {
    const el = list.current;
    if (el) setIsMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  };
  useEffect(measure);
  return (
    <div className="relative">
      <ul
        ref={list}
        onScroll={measure}
        className="grid max-h-96 list-none content-start divide-y divide-hairline overflow-y-auto border-y border-hairline-strong p-0 lg:max-h-[26rem]"
      >
        {children}
      </ul>
      {isMore && (
        <div
          aria-hidden="true"
          data-scroll-fade=""
          className="pointer-events-none absolute inset-x-0 bottom-px h-12 bg-linear-to-t from-ground to-transparent"
        />
      )}
    </div>
  );
}

export interface LiveTrainsProps {
  readonly locale: Locale;
  /** Every train being followed, before the filter. */
  readonly trains: readonly LiveTrain[];
  readonly matching: readonly LiveTrain[];
  /** These are the trains in one part of the country. */
  readonly isPart: boolean;
  readonly filter: TrainFilter;
  readonly onFilter: (filter: TrainFilter) => void;
  readonly chosen: string | null;
  readonly onChoose: (train: LiveTrain) => void;
}

/** Everything on the map as a list, for the keyboard, for a screen reader and for a browser that cannot draw the map. */
export function LiveTrains({ locale, trains, matching, isPart, filter, onFilter, chosen, onChoose }: LiveTrainsProps) {
  const search = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState(MOST_SHOWN);
  const updateFilter = (next: TrainFilter): void => {
    setLimit(MOST_SHOWN);
    onFilter(next);
  };
  const operators = [...new Set(trains.flatMap(({ operator }) => operator ?? []))]
    .map((code) => ({ value: code, label: operatorName(code) }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
  const shown = matching.toSorted(byDelay).slice(0, limit);
  const remaining = matching.length - shown.length;
  const nextStep = Math.min(MOST_SHOWN, remaining);
  return (
    <section aria-label={t(locale, "trains.heading")} className="grid min-w-0 content-start gap-4">
      <TrainLookup
        locale={locale}
        trains={trains}
        chosen={chosen}
        onChoose={onChoose}
        onSearch={(text) => updateFilter({ ...filter, text })}
      />
      <div className="grid gap-4">
        <Field label={t(locale, "trains.search")}>
          <div className="flex items-center gap-1.5">
            <Input
              ref={search}
              type="search"
              autoComplete="off"
              value={filter.text}
              onChange={(e) => updateFilter({ ...filter, text: e.currentTarget.value })}
              className="flex-1 [&::-webkit-search-cancel-button]:hidden"
            />
            {filter.text !== "" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t(locale, "search.clearStation")}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  updateFilter({ ...filter, text: "" });
                  search.current?.focus({ preventScroll: true });
                }}
              >
                <CircleX aria-hidden="true" />
              </Button>
            )}
          </div>
        </Field>
        <FieldRow className="sm:grid-cols-2 lg:grid-cols-1">
          <Field label={t(locale, "trains.operator")}>
            <Select
              value={filter.operator ?? EVERY}
              onValueChange={(value) => updateFilter({ ...filter, operator: value === EVERY ? null : value })}
              options={[{ value: EVERY, label: t(locale, "trains.everyOperator") }, ...operators]}
            />
          </Field>
          <Field label={t(locale, "trains.delay")}>
            <Select<Band | typeof EVERY>
              value={filter.band ?? EVERY}
              onValueChange={(value) => updateFilter({ ...filter, band: value === EVERY ? null : value })}
              options={[
                { value: EVERY, label: t(locale, "trains.anyDelay") },
                ...BANDS.map((band) => ({ value: band, label: t(locale, TRAIN_MARKS[band].labelKey) })),
              ]}
            />
          </Field>
        </FieldRow>
      </div>
      {/* Read aloud while a filter is on. The count of every train changes too often to be. */}
      <p {...(matching.length < trains.length ? { role: "status" } : {})} className="text-ui text-ink-2">
        {matching.length === 0
          ? t(locale, "trains.none")
          : t(locale, "trains.shown", { shown: shown.length, total: matching.length })}
      </p>
      {isPart && <p className="text-micro text-ink-3">{t(locale, "trains.part")}</p>}
      {shown.length > 0 && (
        <ScrollingList>
          {shown.map((train) => (
            <li key={train.id}>
              <TrainButton locale={locale} train={train} isChosen={train.id === chosen} onChoose={onChoose} />
            </li>
          ))}
        </ScrollingList>
      )}
      {remaining > 0 && (
        <Button
          size="sm"
          variant="secondary"
          className="justify-self-start"
          onClick={() => setLimit((current) => current + MOST_SHOWN)}
        >
          {t(locale, "trains.showMore", { count: nextStep })}
        </Button>
      )}
    </section>
  );
}
