import { Link } from "@tanstack/react-router";
import { MAIN_LINES, type LiveTrain, type MainLineStop } from "@open-gbr/live-rail";
import { t, type Locale } from "../lib/i18n.ts";
import { areaName } from "../lib/signal-areas.ts";
import { stationName } from "../lib/stations.ts";
import { buttonVariants } from "@/components/ui/button";

/** Each signalling area with a train in it, and how many. A train near a boundary is in two. */
function trainsByArea(trains: readonly LiveTrain[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { berths } of trains) {
    for (const area of new Set(berths.map((berth) => berth.area))) counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  return counts;
}

const areasAlong = (stops: readonly MainLineStop[]): readonly string[] => [...new Set(stops.map(({ area }) => area))];

interface AreaListProps {
  readonly locale: Locale;
  readonly label: string;
  readonly areas: readonly string[];
  readonly counts: ReadonlyMap<string, number>;
}

/** A line as a route map draws it: its areas in order from London, joined by a rule. */
const LineList = ({ locale, label, areas, counts }: AreaListProps) => (
  <ol aria-label={label} className="relative list-none p-0 before:absolute before:inset-y-5 before:left-1.5 before:w-1 before:bg-accent">
    {areas.map((area) => (
      <li key={area}>
        <Link
          to="/live"
          search={{ view: "signals", area }}
          resetScroll={false}
          className="relative grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-xs py-1.5 pr-2 text-ink no-underline hover:bg-sunken"
        >
          <span aria-hidden="true" className="size-4 rounded-[50%] border-3 border-accent bg-ground" />
          <span className="text-row font-semibold">{areaName(area, locale)}</span>
          <span className="text-right">
            <span className="block font-mono text-ui font-semibold">{area}</span>
            <span className="block text-micro text-ink-2">{t(locale, "signals.trains", { count: counts.get(area) ?? 0 })}</span>
          </span>
        </Link>
      </li>
    ))}
  </ol>
);

/** Every signalling area to choose from: the main lines out of London first, then any other the feed has a train in. */
export function SignalAreas({ locale, trains }: { readonly locale: Locale; readonly trains: readonly LiveTrain[] }) {
  const counts = trainsByArea(trains);
  const others = [...counts.keys()].filter((area) => areaName(area, locale) === null).toSorted();
  return (
    <>
      <p className="max-w-copy text-body text-ink-2">{t(locale, "signals.lead")}</p>
      <div className="mt-6 grid gap-x-10 gap-y-8 lg:grid-cols-3">
        {MAIN_LINES.map(({ id, branches }) => {
          const [first, ...rest]: readonly (readonly string[])[] = branches.map(areasAlong);
          const trunk = rest.length === 0 ? first! : first!.filter((area) => rest.every((branch) => branch.includes(area)));
          const name = t(locale, `signals.line${id}`);
          return (
            <section key={id} className="grid content-start gap-4">
              <h2 className="type-h3 text-ink">{name}</h2>
              <LineList locale={locale} label={name} areas={trunk} counts={counts} />
              {rest.length > 0 &&
                branches.map((branch) => {
                  const end = t(locale, "signals.branch", { station: stationName(branch.at(-1)!.crs, locale) });
                  return (
                    <div key={end} className="grid gap-1">
                      <h3 className="type-ui font-semibold text-ink-2">{end}</h3>
                      <LineList locale={locale} label={end} areas={areasAlong(branch).filter((area) => !trunk.includes(area))} counts={counts} />
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>
      {others.length > 0 && (
        <section className="mt-8 grid gap-4">
          <h2 className="type-h3 text-ink">{t(locale, "signals.otherAreas")}</h2>
          <ul className="grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-6">
            {others.map((area) => (
              <li key={area}>
                <Link to="/live" search={{ view: "signals", area }} resetScroll={false} className={buttonVariants({ className: "grid w-full gap-0 px-3 py-2" })}>
                  <span className="font-mono">{t(locale, "signals.area", { area })}</span>
                  <span className="text-micro font-normal">{t(locale, "signals.trains", { count: counts.get(area)! })}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
