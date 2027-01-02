import type { LiveTrain } from "@open-gbr/live-rail";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { callApi } from "../lib/api.ts";
import { t, type Locale } from "../lib/i18n.ts";
import {
  delayText,
  lookupTrainsByStationTime,
  type LookupDepartureBoard,
  type LookupDirection,
  type TrainLookupMatch,
} from "../lib/live-trains.ts";
import { operatorName } from "../lib/operators.ts";
import { localiseStationName } from "../lib/stations.ts";
import { StationField } from "./StationField.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/sibylline-cn";

const LOOKUP_ROWS = "20";
const LOOKUP_FRESH_MS = 30_000;
const MOST_LOOKUP_SHOWN = 12;

export interface TrainLookupProps {
  readonly locale: Locale;
  readonly trains: readonly LiveTrain[];
  readonly chosen: string | null;
  readonly onChoose: (train: LiveTrain) => void;
  /** Populate the GB-wide headcode/place filter when a scheduled match is not yet on the map. */
  readonly onSearch: (text: string) => void;
}

function statusTone(match: TrainLookupMatch): string {
  if (match.cancelled) return "text-danger";
  if (match.isDelayUnknown) return "text-warn";
  if (match.minutesLate === null) return "text-ink-3";
  return match.minutesLate > 0 ? "text-warn" : "text-ok";
}

function matchPlaceText(match: TrainLookupMatch, direction: LookupDirection, locale: Locale): string {
  if (direction === "arrival") {
    const from = match.origin ? localiseStationName(match.origin, locale) : t(locale, "trains.noRoute");
    return match.operator ? t(locale, "train.from", { operator: operatorName(match.operator), from }) : from;
  }
  return match.destination ? localiseStationName(match.destination, locale) : t(locale, "trains.noRoute");
}

/** Reverse-lookup a train's headcode from a station, direction, and optional scheduled time. */
export function TrainLookup({ locale, trains, chosen, onChoose, onSearch }: TrainLookupProps) {
  const [station, setStation] = useState<string | null>(null);
  const [direction, setDirection] = useState<LookupDirection>("departure");
  const [time, setTime] = useState("");

  const departuresQuery = useQuery({
    queryKey: ["station-lookup-departures", station],
    enabled: station !== null && direction === "departure",
    staleTime: LOOKUP_FRESH_MS,
    queryFn: ({ signal }) =>
      callApi<LookupDepartureBoard>(`/api/stations/${station}/departures?rows=${LOOKUP_ROWS}`, { signal }).then(
        (reply) => reply.data,
      ),
  });

  const matches = useMemo(() => {
    if (station === null) return [];
    return lookupTrainsByStationTime({
      stationCrs: station,
      direction,
      time,
      trains,
      departures: direction === "departure" ? (departuresQuery.data?.services ?? []) : [],
    });
  }, [station, direction, time, trains, departuresQuery.data]);

  const shown = matches.slice(0, MOST_LOOKUP_SHOWN);
  const hasInput = station !== null || time !== "";
  const isLoading = station !== null && direction === "departure" && departuresQuery.isPending;

  return (
    <Disclosure summary={t(locale, "trains.findToggle")}>
      <section aria-label={t(locale, "trains.findHeading")} className="grid min-w-0 gap-3 pt-1">
        <StationField
          locale={locale}
          label={t(locale, "trains.findStation")}
          value={station}
          onChange={setStation}
        />
        <FieldRow className="sm:grid-cols-2 lg:grid-cols-1">
          <Field label={t(locale, "trains.findDirection")}>
            <SegmentedControl<LookupDirection>
              value={direction}
              onValueChange={setDirection}
              options={[
                { value: "departure", label: t(locale, "trains.findDeparture") },
                { value: "arrival", label: t(locale, "trains.findArrival") },
              ]}
            />
          </Field>
          <Field label={t(locale, "trains.findTime")}>
            <Input
              type="time"
              value={time}
              placeholder={t(locale, "trains.findTimePlaceholder")}
              onChange={(e) => setTime(e.currentTarget.value)}
              className="font-mono tabular-nums"
            />
          </Field>
        </FieldRow>

        {hasInput && (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setStation(null);
                setTime("");
              }}
            >
              {t(locale, "trains.findClear")}
            </Button>
          </div>
        )}

        {station !== null && isLoading && (
          <Status tone="busy" live>
            {t(locale, "trains.findLoading")}
          </Status>
        )}

        {station !== null && !isLoading && matches.length === 0 && (
          <Status tone="quiet" live>
            {t(locale, "trains.findNone")}
          </Status>
        )}

        {station !== null && matches.length > 0 && (
          <div className="grid min-w-0 gap-2">
            <Status tone="good" live>
              {t(locale, "trains.findMatches", { count: matches.length })}
            </Status>
            <ul className="grid max-h-64 list-none content-start divide-y divide-hairline overflow-y-auto border-y border-hairline-strong p-0">
              {shown.map((match) => {
                const isLive = match.train !== null;
                const isChosen = isLive && match.train.id === chosen;
                const statusLabel = delayText(
                  {
                    status: match.cancelled ? "cancelled" : "running",
                    minutesLate: match.minutesLate,
                    isDelayUnknown: match.isDelayUnknown,
                  },
                  locale,
                );
                const canClick = isLive || match.searchHint !== null;
                return (
                  <li key={match.key}>
                    <button
                      type="button"
                      disabled={!canClick}
                      aria-current={isChosen}
                      onClick={() => {
                        if (match.train !== null) {
                          onChoose(match.train);
                        } else if (match.searchHint !== null) {
                          onSearch(match.searchHint);
                        }
                      }}
                      className={cn(
                        "grid w-full gap-1 border-l-3 border-transparent px-2.5 py-2 text-left transition-colors",
                        canClick ? "cursor-pointer hover:bg-sunken" : "cursor-default",
                        "aria-current:border-accent aria-current:bg-sunken",
                      )}
                    >
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={cn(
                            "font-mono text-ui font-semibold tabular-nums",
                            match.scheduledTime !== null ? "text-ink" : "text-ink-3",
                          )}
                        >
                          {match.scheduledTime ?? "--:--"}
                        </span>
                        {match.headcode !== null && (
                          <Badge tone={isLive ? "accent" : "neutral"} className="font-mono">
                            {match.headcode}
                          </Badge>
                        )}
                        {match.platform !== null && match.platform !== "" && match.platform !== "—" && (
                          <span className="font-mono text-micro text-ink-3 tabular-nums">
                            {t(locale, "results.platform", { platform: match.platform })}
                          </span>
                        )}
                        <span className={cn("ml-auto text-micro font-semibold tabular-nums", statusTone(match))}>
                          {statusLabel}
                        </span>
                      </span>
                      <span className="text-micro text-ink-2">
                        {matchPlaceText(match, direction, locale)}
                      </span>
                      {!isLive && (
                        <span className="text-micro text-ink-3">{t(locale, "trains.findNotOnMap")}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </Disclosure>
  );
}
