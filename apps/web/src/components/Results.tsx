import { Link, useNavigate } from "@tanstack/react-router";
import { formatGbp, type DataSourceProvenance } from "@open-gbr/rail-core";
import { ArrowRight } from "lucide-react";
import { t, type TranslationKey } from "../lib/i18n.ts";
import { shiftTime, toPlannable, withDefaultRailcard, type JourneySearch, type LondonNow } from "../lib/journey-search.ts";
import { useSavedRailcards } from "../lib/use-saved.ts";
import { selectFare, useJourneys, type FareChoice, type Selection, type Train } from "../lib/journeys.ts";
import { useBoard } from "../lib/departures.ts";
import { stationName } from "../lib/stations.ts";
import { useApp } from "./AppState.tsx";
import { JourneySummary, longDate, partyText, totalOf } from "./JourneySummary.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { SearchForm } from "./SearchForm.tsx";
import { TrainOption } from "./TrainOption.tsx";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { Status } from "@/components/ui/status";

const SOURCES: Readonly<Record<DataSourceProvenance, TranslationKey>> = {
  "rdm-live-snapshot": "source.live",
  "exact-corridor-timetable": "source.exact",
  "published-timetable-modelled-fares": "source.publishedTimetable",
  "national-network-model": "source.model",
};

const LATER_MINUTES = 1;
const EARLIER_MINUTES = -120;

export interface ResultsProps {
  readonly search: JourneySearch;
  readonly now: LondonNow;
}

/** Trains and fares for the search in the address. What is chosen goes back into the address. */
export function Results({ search: asked, now }: ResultsProps) {
  const { locale } = useApp();
  const saved = useSavedRailcards().fallback;
  // The passenger's own Railcard stands in when the address names none, and goes on to checkout in the address.
  const search = withDefaultRailcard(asked, saved ?? null);
  const awaitingSaved = asked.railcard === undefined && saved === undefined;
  const usingSaved = asked.railcard === undefined && search.railcard !== undefined;
  const nameOf = (crs: string) => stationName(crs, locale);
  const navigate = useNavigate();
  const plan = toPlannable(search);
  const { data, error, isPending } = useJourneys(awaitingSaved ? null : plan);
  const board = useBoard(
    plan && plan.date === now.date ? { station: plan.from, to: plan.to, farePence: 0, ticket: "single", scheme: "dr15" } : null,
  );

  if (!plan) {
    return (
      <Page title={t(locale, "results.incomplete")} lead={t(locale, "results.incompleteLead")}>
        <Card>
          <SearchForm now={now} initial={search} />
        </Card>
      </Page>
    );
  }

  const results = data?.data;
  const trains = results?.journeys ?? [];
  const returns = plan.type === "return" ? (results?.returnJourneys ?? []) : [];
  const outward = selectFare(trains, plan.type, plan.out, plan.fare);
  const inward = selectFare(returns, plan.type, plan.back, plan.backFare);
  const complete = outward !== null && (plan.type !== "return" || inward !== null);

  // Other trains, so the ones chosen from this list no longer apply.
  const { out: _out, fare: _fare, ...unchosen } = search;
  const leavingAfter = (time: string): JourneySearch => ({ ...unchosen, time });

  const update = (change: Partial<JourneySearch>) =>
    void navigate({ to: "/results", search: { ...search, ...change }, replace: true, resetScroll: false });

  const list = (
    heading: string,
    options: readonly Train[],
    chosen: Selection | null,
    choose: (train: Train, fare: FareChoice) => void,
    today: boolean,
    source: DataSourceProvenance | undefined,
  ) => (
    <section aria-label={heading}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="type-h3 text-ink">{heading}</h2>
        {data && <Badge>{t(locale, data.live && source ? SOURCES[source] : "source.fallback")}</Badge>}
      </div>
      <ul className="mt-4 grid list-none gap-3 p-0">
        {options.map((train) => (
          <TrainOption
            key={train.legs.map(({ trainUid }) => trainUid).join() + train.departure.time}
            locale={locale}
            train={train}
            trip={plan.type}
            chosen={chosen?.train === train ? chosen.fare : null}
            onChoose={choose}
            nameOf={nameOf}
            running={today && board.data?.live ? board.data.rows.find((row) => row.scheduledTime === train.departure.time) : undefined}
          />
        ))}
      </ul>
    </section>
  );

  const toCheckout = (out: Selection, back: Selection | null) => (
    <Link
      to="/checkout"
      search={{
        ...search,
        out: out.train.departure.time,
        fare: out.fare.id,
        ...(back ? { back: back.train.departure.time, backFare: back.fare.id } : {}),
      }}
      className={buttonVariants({ variant: "primary", size: "lg" })}
    >
      {t(locale, "results.continue")}
      <ArrowRight aria-hidden="true" />
    </Link>
  );

  const first = trains[0];
  const last = trains.at(-1);

  return (
    <Page
      title={t(locale, "home.route", { from: nameOf(plan.from), to: nameOf(plan.to) })}
      lead={`${longDate(plan.date, locale)}${plan.type === "return" && plan.returnDate ? ` \u2013 ${longDate(plan.returnDate, locale)}` : ""}. ${partyText(plan, locale)}`}
      className="lg:py-10"
    >
      {usingSaved && search.railcard && search.railcard !== "none" && (
        <Status tone="good" className="mb-4">
          {t(locale, "results.usingSaved", { card: t(locale, `railcard.${search.railcard}`) })}
        </Status>
      )}
      <Disclosure summary={t(locale, "results.edit")}>
        <div className="pt-2">
          {/* A new search in the address is a new form. */}
          <SearchForm key={JSON.stringify([plan.from, plan.to, plan.date, plan.time, plan.type])} now={now} initial={search} />
        </div>
      </Disclosure>

      {isPending && (
        <Status live tone="busy" className="mt-8">
          {t(locale, "results.searching")}
        </Status>
      )}
      {error && (
        <div className="mt-8">
          <Problem locale={locale} error={error} />
        </div>
      )}

      {results && (
        <div className="mt-8 grid items-start gap-8 lg:grid-cols-12">
          <div className="grid min-w-0 gap-8 lg:col-span-8">
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/results"
                  search={leavingAfter(shiftTime(first?.departure.time ?? plan.time, EARLIER_MINUTES))}
                  preload={false}
                  className={buttonVariants({ size: "sm" })}
                >
                  {t(locale, "results.earlier")}
                </Link>
                {last && last.departure.dayOffset === 0 && (
                  <Link
                    to="/results"
                    search={leavingAfter(shiftTime(last.departure.time, LATER_MINUTES))}
                    preload={false}
                    className={buttonVariants({ size: "sm" })}
                  >
                    {t(locale, "results.later")}
                  </Link>
                )}
              </div>

            {trains.length === 0 ? (
              <p className="text-lead text-ink-2">{t(locale, "results.none")}</p>
            ) : (
              list(
                t(locale, "results.outward"),
                trains,
                outward,
                (train, fare) => update({ out: train.departure.time, fare: fare.id }),
                plan.date === now.date,
                results.dataSource,
              )
            )}
            {plan.type === "return" &&
              trains.length > 0 &&
              (returns.length === 0 ? (
                <p className="text-lead text-ink-2">{t(locale, "results.noReturn")}</p>
              ) : (
                list(
                  t(locale, "results.inward"),
                  returns,
                  inward,
                  (train, fare) => update({ back: train.departure.time, backFare: fare.id }),
                  false,
                  results.returnDataSource ?? results.dataSource,
                )
              ))}
          </div>

          {outward && complete && (
            <Card render={<aside />} aria-label={t(locale, "summary.heading")} className="lg:sticky lg:top-44 lg:col-span-4">
              <h2 className="type-h3 text-ink">{t(locale, "summary.heading")}</h2>
              <div className="mt-4">
                <JourneySummary locale={locale} search={plan} outward={outward} inward={inward} nameOf={nameOf}>
                  <div className="grid max-lg:hidden">{toCheckout(outward, inward)}</div>
                </JourneySummary>
              </div>
            </Card>
          )}
          {outward && complete && (
            // On a phone the way onward stays in reach however long the list is.
            <div className="sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-4 border-t border-hairline-strong bg-ground px-4 py-3 sm:-mx-6 sm:px-6 lg:hidden">
              <p className="font-mono text-body font-semibold tabular-nums text-ink">
                <span className="sr-only">{t(locale, "summary.total")} </span>
                {formatGbp(totalOf(inward ? [outward, inward] : [outward]))}
              </p>
              {toCheckout(outward, inward)}
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
