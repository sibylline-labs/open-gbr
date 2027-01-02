import { formatGbp, type Pence, ZERO_PENCE, addPence } from "@open-gbr/rail-core";
import type { ReactNode } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import type { PlannableSearch } from "../lib/journey-search.ts";
import { journeyEnds, type FareChoice, type Selection } from "../lib/journeys.ts";
import { clockTime, StationLinks } from "./TrainOption.tsx";

const dates: Record<Locale, Intl.DateTimeFormat> = {
  "en-GB": new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
  "cy-GB": new Intl.DateTimeFormat("cy-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
};

export const longDate = (date: string, locale: Locale): string =>
  dates[locale].format(new Date(`${date}T00:00:00Z`));

export function partyText(search: PlannableSearch, locale: Locale): string {
  return [
    t(locale, "party.adults", { count: search.adults }),
    ...(search.children > 0 ? [t(locale, "party.children", { count: search.children })] : []),
    ...(search.railcard && search.railcard !== "none" ? [t(locale, `railcard.${search.railcard}`)] : []),
  ].join(", ");
}

export const fareName = (fare: FareChoice, locale: Locale): string =>
  fare.band === "split"
    ? t(locale, "fare.split")
    : t(locale, "fare.named", { band: t(locale, `fare.${fare.band}`), travelClass: t(locale, `fare.${fare.travelClass}`) });

export const totalOf = (chosen: readonly Selection[]): Pence =>
  chosen.reduce((sum, { fare }) => addPence(sum, fare.totalPence), ZERO_PENCE);

export interface JourneySummaryProps {
  readonly locale: Locale;
  readonly search: PlannableSearch;
  readonly outward: Selection;
  readonly inward: Selection | null;
  readonly nameOf: (crs: string) => string;
  readonly children?: ReactNode;
}

/** The chosen trains and what they cost everyone together. */
export function JourneySummary({ locale, search, outward, inward, nameOf, children }: JourneySummaryProps) {
  const rows = [
    { key: "results.outward" as const, chosen: outward, from: search.from, to: search.to, date: search.date },
    ...(inward
      ? [{ key: "results.inward" as const, chosen: inward, from: search.to, to: search.from, date: search.returnDate ?? search.date }]
      : []),
  ];
  return (
    <div className="grid gap-4">
      {rows.map(({ key, chosen, date, ...asked }) => {
        const ends = journeyEnds(chosen.train);
        const [from, to] = [ends?.from.crs ?? asked.from, ends?.to.crs ?? asked.to];
        return (
          <div key={key} className="grid gap-1 border-b border-hairline pb-4">
            <p className="text-ui font-semibold text-ink-2">
              {t(locale, key)}, {longDate(date, locale)}
            </p>
            <p className="text-row font-semibold text-ink">
              {t(locale, "home.route", { from: nameOf(from), to: nameOf(to) })}
            </p>
            <p className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 text-row text-ink-2">
              <span className="min-w-0">
                <span className="font-mono tabular-nums">
                  {clockTime(chosen.train.departure)} {"\u2013"} {clockTime(chosen.train.arrival)}
                </span>
                , {fareName(chosen.fare, locale)}
              </span>
              <span className="text-right font-mono font-semibold whitespace-nowrap tabular-nums text-ink">{formatGbp(chosen.fare.totalPence)}</span>
            </p>
            <StationLinks locale={locale} train={chosen.train} nameOf={nameOf} />
          </div>
        );
      })}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-row text-ink-2">
        <dt>{t(locale, "summary.party")}</dt>
        <dd className="text-right">{partyText(search, locale)}</dd>
        <dt>{t(locale, "search.bookingFee")}</dt>
        <dd className="text-right font-mono tabular-nums">{formatGbp(ZERO_PENCE)}</dd>
        <dt className="pt-2 text-body font-semibold text-ink">{t(locale, "summary.total")}</dt>
        <dd data-testid="total" className="pt-2 text-right font-mono text-body font-semibold tabular-nums text-ink">
          {formatGbp(totalOf(inward ? [outward, inward] : [outward]))}
        </dd>
      </dl>
      {children}
    </div>
  );
}
