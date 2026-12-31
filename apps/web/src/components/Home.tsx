import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { t } from "../lib/i18n.ts";
import { addDays, DEFAULT_TIME, type LondonNow } from "../lib/journey-search.ts";
import { stationName } from "../lib/stations.ts";
import { useApp } from "./AppState.tsx";
import { CommuteChips } from "./CommuteChips.tsx";
import { SearchForm } from "./SearchForm.tsx";
import { Card } from "@/components/ui/card";

const POPULAR = [
  ["PAD", "CDF"],
  ["EUS", "MAN"],
  ["KGX", "EDB"],
  ["PAD", "BRI"],
  ["KGX", "YRK"],
  ["CDF", "SWA"],
] as const;

export function Home({ now }: { readonly now: LondonNow }) {
  const { locale } = useApp();
  const navigate = useNavigate();
  return (
    <>
      <section aria-labelledby="home-heading" className="reg-teal border-b border-hairline pt-6 pb-8 sm:pt-10 sm:pb-14 lg:pt-16 lg:pb-20">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <h1 id="home-heading" className="type-display text-ink">
            {t(locale, "home.heading")}
          </h1>
          <p className="mt-3 max-w-copy sm:mt-4 text-lead text-ink-2">{t(locale, "home.lead")}</p>
          <Card on="paper" className="mt-5 bg-panel shadow-panel max-sm:p-4 sm:mt-8">
            <SearchForm now={now} />
          </Card>
        </div>
      </section>
      <CommuteChips
        locale={locale}
        className="mx-auto max-w-site px-4 pt-10 sm:px-6"
        onPick={({ originCrs, destCrs }) =>
          // No Railcard in the address: the results fill in the passenger's own.
          void navigate({
            to: "/results",
            search: { from: originCrs, to: destCrs, date: now.date, time: now.time, adults: 1, children: 0, type: "single" },
          })
        }
      />
      <section aria-labelledby="popular-heading" className="mx-auto max-w-site px-4 py-12 sm:px-6 lg:py-16">
        <h2 id="popular-heading" className="type-h3 text-ink">
          {t(locale, "home.popular")}
        </h2>
        <ul className="mt-5 grid list-none gap-x-8 border-t border-hairline p-0 sm:grid-cols-2 lg:grid-cols-3">
          {POPULAR.map(([from, to]) => (
            <li key={`${from}-${to}`} className="border-b border-hairline">
              <Link
                to="/results"
                search={{ from, to, date: addDays(now.date, 1), time: DEFAULT_TIME, adults: 1, children: 0, type: "single" }}
                preload={false}
                className="flex min-h-14 items-center justify-between gap-3 text-row font-medium text-ink no-underline hover:text-accent"
              >
                {t(locale, "home.route", { from: stationName(from, locale), to: stationName(to, locale) })}
                <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-accent" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
