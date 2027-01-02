import { Link } from "@tanstack/react-router";
import { BadgePercent, TicketPercent } from "lucide-react";
import type { ReactNode } from "react";
import { formatGbp, type TicketBand } from "@open-gbr/rail-core";
import { t, type Locale, type TranslationKey } from "../lib/i18n.ts";
import type { TripType } from "../lib/journey-search.ts";
import {
  advanceNeedsQuota,
  fareChoices,
  isReplacementBus,
  isRide,
  journeyEnds,
  SPLIT_FARE,
  splitIsBestDeal,
  type FareChoice,
  type Moment,
  type RideLeg,
  type Train,
  type TrainLeg,
} from "../lib/journeys.ts";
import type { DepartureBoardRow } from "../lib/corridors.ts";
import { operatorName } from "../lib/operators.ts";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/sibylline-cn";

const BANDS: readonly TicketBand[] = ["advance", "offPeak", "anytime"];
const CLASSES = ["standard", "first"] as const;

export function duration(minutes: number, locale: Locale): string {
  return t(locale, "results.duration", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

export const clockTime = (at: Moment): string => (at.dayOffset > 0 ? `${at.time} +${at.dayOffset}` : at.time);

const LINK_MODES: Readonly<Record<string, TranslationKey>> = { TUBE: "link.tube", WALK: "link.walk", METRO: "link.tram" };
const linkMode = (leg: TrainLeg, locale: Locale): string => t(locale, LINK_MODES[leg.mode ?? ""] ?? "link.other");
const minuteOf = ({ time, dayOffset }: Moment): number => dayOffset * 1440 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const minutesOf = ({ departure, arrival }: TrainLeg): number => minuteOf(arrival) - minuteOf(departure);

const rideName = (leg: RideLeg, locale: Locale): string =>
  isReplacementBus(leg) ? t(locale, "results.bus", { operator: operatorName(leg.toc) }) : operatorName(leg.toc);

/** Where to catch or leave the train, on a journey whose train uses another station than the one asked for. */
export function StationLinks({ locale, train, nameOf }: Pick<TrainOptionProps, "locale" | "train" | "nameOf">) {
  const ends = journeyEnds(train);
  if (!ends) return null;
  const { linkBefore, linkAfter, boards, alights, to } = ends;
  return (
    <>
      {linkBefore && (
        <p className="mt-2 text-row font-semibold text-ink">
          {t(locale, "results.linkBefore", {
            mode: linkMode(linkBefore, locale),
            station: nameOf(boards.from.crs),
            minutes: minutesOf(linkBefore),
            time: clockTime(boards.departure),
          })}
        </p>
      )}
      {linkAfter && (
        <p className="mt-2 text-row font-semibold text-ink">
          {t(locale, "results.linkAfter", {
            mode: linkMode(linkAfter, locale),
            station: nameOf(alights.to.crs),
            time: clockTime(alights.arrival),
            to: nameOf(to.crs),
            minutes: minutesOf(linkAfter),
          })}
        </p>
      )}
    </>
  );
}

export interface TrainOptionProps {
  readonly locale: Locale;
  readonly train: Train;
  readonly trip: TripType;
  /** The fare chosen on this train, or `null` when another train is chosen. */
  readonly chosen: FareChoice | null;
  readonly onChoose: (train: Train, fare: FareChoice) => void;
  readonly nameOf: (crs: string) => string;
  /** Names the two stations, for a list whose trains do not all share them. */
  readonly showStations?: boolean;
  /** How it is running, when it leaves today. */
  readonly running?: DepartureBoardRow | undefined;
}

function Running({ locale, row }: { readonly locale: Locale; readonly row: DepartureBoardRow }) {
  if (row.status === "cancelled") return <Status tone="bad">{t(locale, "darwin.cancelled")}</Status>;
  if (row.status === "scheduled") return <Status tone="quiet">{t(locale, "darwin.scheduled")}</Status>;
  if (row.status === "delayed") {
    return (
      <Status tone="ask">
        {row.delayMinutes !== null && row.delayMinutes > 0
          ? t(locale, "darwin.late", { minutes: row.delayMinutes })
          : t(locale, "darwin.delayed")}
      </Status>
    );
  }
  return <Status tone="good">{t(locale, "darwin.onTime")}</Status>;
}

function CallingPoints({ locale, train, nameOf }: Pick<TrainOptionProps, "locale" | "train" | "nameOf">) {
  return (
    <ol className="grid list-none gap-5 p-0">
      {train.legs.map((leg) => (
        <li key={leg.trainUid + leg.from.crs}>
          <p className="font-semibold text-ink">
            {isRide(leg) ? rideName(leg, locale) : t(locale, "results.link", { mode: linkMode(leg, locale), to: nameOf(leg.to.crs) })}
          </p>
          <ol className="mt-2 grid list-none gap-1 border-l-2 border-hairline-strong p-0 pl-4">
            {leg.calls.map((call) => {
              const at = call.departure ?? call.arrival;
              return (
                <li key={call.crs} className="grid grid-cols-[4.5rem_1fr_auto] items-baseline gap-2">
                  <span className="font-mono text-code tabular-nums text-ink">{at ? clockTime(at) : ""}</span>
                  <span>{nameOf(call.crs)}</span>
                  {call.platform && (
                    <span className="text-micro text-ink-3">
                      {t(locale, "results.platform", { platform: call.platform })}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </li>
      ))}
    </ol>
  );
}

const FARE_BUTTON =
  "min-h-12 w-full cursor-pointer rounded-sm border border-control-line bg-panel px-2 py-2 text-center font-mono text-row font-semibold tabular-nums text-ink hover:border-ink aria-pressed:border-segment aria-pressed:bg-segment aria-pressed:text-segment-ink";

/** What the Railcard did to a fare, in words, or `null` when there is nothing to say. */
function railcardNote(fare: FareChoice, locale: Locale): string | null {
  if (fare.undiscountedPence > fare.totalPence) {
    return t(locale, "results.withoutRailcard", { amount: formatGbp(fare.undiscountedPence) });
  }
  return fare.railcardExclusion ? t(locale, "results.noRailcardDiscount") : null;
}

/** A fare button's name carries the Railcard note, because its label replaces what is drawn inside it. */
const fareLabel = (label: string, fare: FareChoice, locale: Locale): string =>
  [label, railcardNote(fare, locale)].filter(Boolean).join(", ");

/**
 * The price to pay, under the price the Railcard took it down from or over a note that it did not. The
 * words run in the order the button's name says them, so a voice user can speak what they see.
 */
function FarePrice({ locale, fare, children }: { readonly locale: Locale; readonly fare: FareChoice; readonly children: ReactNode }) {
  return (
    <span className="flex flex-col items-center">
      <span>{children}</span>{" "}
      {fare.undiscountedPence > fare.totalPence && (
        <span className="order-first flex items-center gap-1 text-micro font-normal">
          <TicketPercent aria-hidden="true" className="size-3.5 shrink-0" />
          <del>{formatGbp(fare.undiscountedPence)}</del>
        </span>
      )}
      {fare.railcardExclusion && (
        <span className="font-sans text-micro font-normal">{t(locale, "results.noRailcardDiscount")}</span>
      )}
    </span>
  );
}

function FareMatrix({ locale, train, trip, chosen, onChoose, nameOf }: TrainOptionProps) {
  const choices = fareChoices(train, trip);
  const split = choices.find(({ id }) => id === SPLIT_FARE);
  const bestDeal = splitIsBestDeal(choices);
  const cheapestOther = choices.find(({ id }) => id !== SPLIT_FARE);
  const splitCard = split && (
    <div
      data-testid="split-fare-card"
      data-best-deal={String(bestDeal)}
      className={cn(
        "grid gap-3 rounded-sm border bg-ground p-4 sm:grid-cols-[1fr_auto] sm:items-start",
        bestDeal ? "border-ok" : "border-hairline-strong",
      )}
    >
      <div>
        {bestDeal ? (
          <Badge tone="ok">
            <BadgePercent aria-hidden="true" />
            {t(locale, "results.splitSave", { amount: formatGbp(split.savingPence) })}
          </Badge>
        ) : (
          <Badge tone="neutral">
            {t(locale, "results.splitVsWalkUp", { amount: formatGbp(split.savingPence) })}
          </Badge>
        )}
        {!bestDeal && cheapestOther && cheapestOther.totalPence < split.totalPence && (
          <p className="mt-2 text-row font-semibold text-ink">
            {t(locale, "results.splitCheaperAbove", { amount: formatGbp(cheapestOther.totalPence) })}
          </p>
        )}
        <p className="mt-2 text-row text-ink-2">{t(locale, "results.splitNote")}</p>
        <ul className="mt-3 grid list-none gap-1 p-0 text-row">
          {train.splitTicket.legs.map((leg) => (
            <li key={leg.from.crs + leg.to.crs} className="flex justify-between gap-4 text-ink">
              <span>
                {t(locale, "home.route", {
                  from: nameOf(leg.from.crs),
                  to: nameOf(leg.to.crs),
                })}
              </span>
              <span className="font-mono tabular-nums">{leg.display}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-micro text-ink-3">{t(locale, "results.splitPerAdult")}</p>
      </div>
      <button
        type="button"
        aria-pressed={chosen?.id === split.id}
        aria-label={fareLabel(t(locale, "results.chooseSplit", { amount: formatGbp(split.totalPence) }), split, locale)}
        onClick={() => onChoose(train, split)}
        className={cn(FARE_BUTTON, "sm:w-36")}
      >
        <span className="mb-0.5 block font-sans text-micro font-medium">{t(locale, "results.splitButton")}</span>
        <FarePrice locale={locale} fare={split}>
          {formatGbp(split.totalPence)}
        </FarePrice>
      </button>
    </div>
  );
  return (
    <div className="mt-5 grid gap-5 border-t border-hairline pt-5">
      {bestDeal && splitCard}
      <table className="w-full table-fixed border-collapse text-left">
        <caption className="sr-only">{t(locale, "results.fares")}</caption>
        <thead>
          <tr className="text-ui text-ink-2">
            <td className="pb-2" />
            {CLASSES.map((name) => (
              <th key={name} scope="col" className="px-1 pb-2 text-center font-semibold">
                {t(locale, `fare.${name}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {BANDS.map((band) => (
            <tr key={band} className="border-t border-hairline">
              <th scope="row" className="py-2 pr-2 align-middle text-row font-medium text-ink">
                {t(locale, `fare.${band}`)}
              </th>
              {CLASSES.map((travelClass) => {
                const fare = choices.find((c) => c.band === band && c.travelClass === travelClass);
                return (
                  <td key={travelClass} className="px-1 py-2 text-center">
                    {fare ? (
                      <button
                        type="button"
                        aria-pressed={chosen?.id === fare.id}
                        aria-label={fareLabel(
                          t(locale, "results.chooseFare", {
                            band: t(locale, `fare.${band}`),
                            travelClass: t(locale, `fare.${travelClass}`),
                            amount: formatGbp(fare.totalPence),
                          }),
                          fare,
                          locale,
                        )}
                        onClick={() => onChoose(train, fare)}
                        className={FARE_BUTTON}
                      >
                        <FarePrice locale={locale} fare={fare}>
                          {formatGbp(fare.totalPence)}
                        </FarePrice>
                      </button>
                    ) : band === "advance" && advanceNeedsQuota(train, trip, travelClass) ? (
                      <Link
                        to="/architecture"
                        hash="six-walls"
                        className="inline-flex min-h-6 items-center text-ui text-accent"
                      >
                        {t(locale, "results.needsQuota")}
                      </Link>
                    ) : (
                      <span className="text-ui text-ink-3">{t(locale, "results.notSold")}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {!bestDeal && splitCard}
    </div>
  );
}

/** One train: when it runs, where it calls, and once chosen, every fare it can be travelled on. */
export function TrainOption(props: TrainOptionProps) {
  const { locale, train, trip, chosen, onChoose, nameOf, showStations, running } = props;
  const cheapest = fareChoices(train, trip)[0];
  const operators = [
    ...new Set(train.legs.filter(isRide).map(({ toc }) => operatorName(toc))),
    ...(train.legs.some(isReplacementBus) ? [t(locale, "results.withBus")] : []),
  ];
  const when = `${clockTime(train.departure)} \u2013 ${clockTime(train.arrival)}`;
  const ends = showStations ? journeyEnds(train) : null;
  const route = ends && t(locale, "home.route", { from: nameOf(ends.from.crs), to: nameOf(ends.to.crs) });
  return (
    <Card render={<li />} className={cn("list-none", chosen && "border-ink")}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h3 className="font-mono text-h3 font-semibold tabular-nums text-ink">{when}</h3>
          {route && <p className="mt-1 text-body font-semibold text-ink">{route}</p>}
          <p className="mt-1 text-row text-ink-2">
            {duration(train.durationMinutes, locale)},{" "}
            {train.changes === 0 ? t(locale, "results.direct") : t(locale, "results.changes", { count: train.changes })}
          </p>
          <p className="mt-0.5 text-row text-ink-2">{operators.join(", ")}</p>
          <StationLinks locale={locale} train={train} nameOf={nameOf} />
          {running && (
            <div className="mt-2">
              <Running locale={locale} row={running} />
            </div>
          )}
        </div>
        {cheapest ? (
          !chosen && (
            <button
              type="button"
              onClick={() => onChoose(train, cheapest)}
              aria-label={fareLabel(t(locale, "results.chooseTrain", { when: route ? `${when}, ${route}` : when, amount: formatGbp(cheapest.totalPence) }), cheapest, locale)}
              className={cn(FARE_BUTTON, "w-auto min-w-28 px-4")}
            >
              <FarePrice locale={locale} fare={cheapest}>
                {t(locale, "results.from", { amount: formatGbp(cheapest.totalPence) })}
              </FarePrice>
            </button>
          )
        ) : (
          <span className="text-row text-ink-3">{t(locale, "results.noFare")}</span>
        )}
      </div>
      {chosen && <FareMatrix {...props} />}
      <Disclosure summary={t(locale, "search.callingPoints")} className="mt-5 border-b-0">
        <CallingPoints locale={locale} train={train} nameOf={nameOf} />
      </Disclosure>
    </Card>
  );
}
