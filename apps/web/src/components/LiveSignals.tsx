import { Link } from "@tanstack/react-router";
import type { LiveBerth, LiveSnapshot, LiveTrain } from "@open-gbr/live-rail";
import type { LivePicture } from "../lib/live-feed.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import { bandOf } from "../lib/live-trains.ts";
import { TrainMark } from "./TrainMark.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

/** Each signalling area with a train in it, and how many. A train near a boundary is in two. */
function areasOf(trains: readonly LiveTrain[]): readonly (readonly [area: string, count: number])[] {
  const counts = new Map<string, number>();
  for (const { berths } of trains) {
    for (const area of new Set(berths.map((berth) => berth.area))) counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  return [...counts].toSorted(([a], [b]) => a.localeCompare(b));
}

function Areas({ locale, trains }: { readonly locale: Locale; readonly trains: readonly LiveTrain[] }) {
  return (
    <>
      <p className="max-w-copy text-body text-ink-2">{t(locale, "signals.lead")}</p>
      <ul aria-label={t(locale, "signals.areas")} className="mt-5 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-6">
        {areasOf(trains).map(([area, count]) => (
          <li key={area}>
            <Link
              to="/live"
              search={{ view: "signals", area }}
              resetScroll={false}
              className={buttonVariants({ className: "grid w-full gap-0 px-3 py-2" })}
            >
              <span className="font-mono">{t(locale, "signals.area", { area })}</span>
              <span className="text-micro font-normal">{t(locale, "signals.trains", { count })}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

interface BerthsProps {
  readonly locale: Locale;
  readonly area: string;
  readonly snapshot: LiveSnapshot;
  readonly onTrain: (train: LiveTrain) => void;
}

function Berths({ locale, area, snapshot, onTrain }: BerthsProps) {
  const trains = new Map(snapshot.trains.map((train) => [train.id, train]));
  const signals = new Map(snapshot.signals.map((signal) => [signal.berth, signal]));
  const occupied = snapshot.berths.filter((berth) => berth.area === area && berth.description !== null);
  if (occupied.length === 0) return <p className="text-body text-ink-2">{t(locale, "signals.none")}</p>;

  const occupant = ({ description, kind, trainId }: LiveBerth) => {
    const train = trainId === null ? undefined : trains.get(trainId);
    if (train) {
      return (
        <Button variant="ghost" size="sm" className="-ml-3 font-mono" onClick={() => onTrain(train)}>
          <TrainMark band={bandOf(train)} />
          {train.headcode}
        </Button>
      );
    }
    const marker = description ?? "";
    if (kind === "train") return <span className="font-mono font-semibold">{marker}</span>;
    return t(locale, kind === "possession" ? "signals.closed" : "signals.marker", { marker });
  };
  const signalText = (berth: string): string => {
    const signal = signals.get(berth);
    return signal ? `${signal.signal} · ${t(locale, signal.state === "danger" ? "signals.danger" : "signals.clear")}` : t(locale, "signals.notReported");
  };

  const head = "py-2 pr-4 font-medium";
  return (
    <ScrollRegion label={t(locale, "signals.area", { area })}>
      <table className="w-full border-collapse text-left text-row tabular-nums">
        <caption className="sr-only">{t(locale, "signals.area", { area })}</caption>
        <thead>
          <tr className="border-b border-hairline-strong text-micro text-ink-3">
            <th scope="col" className={head}>{t(locale, "signals.colBerth")}</th>
            <th scope="col" className={head}>{t(locale, "signals.colTrain")}</th>
            <th scope="col" className={head}>{t(locale, "signals.colSince")}</th>
            <th scope="col" className="py-2 font-medium">{t(locale, "signals.colSignal")}</th>
          </tr>
        </thead>
        <tbody>
          {occupied.map((berth) => (
            <tr key={berth.berth} className="border-b border-hairline last:border-b-0">
              <th scope="row" className="py-2 pr-4 font-mono font-semibold text-ink">{berth.berth}</th>
              <td className="py-2 pr-4 text-ink">{occupant(berth)}</td>
              <td className="py-2 pr-4 font-mono text-ink-2">{londonNow(new Date(berth.since)).time}</td>
              <td className="py-2 text-ink-2">{signalText(berth.berth)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

export interface LiveSignalsProps {
  readonly locale: Locale;
  readonly area: string | undefined;
  readonly picture: LivePicture;
  readonly onTrain: (train: LiveTrain) => void;
}

/** Which train is in each signal section of one area. */
export function LiveSignals({ locale, area, picture: { snapshot, link }, onTrain }: LiveSignalsProps) {
  if (snapshot === null) return link === "connecting" && <Status live tone="busy">{t(locale, "feed.connecting")}</Status>;
  if (area === undefined) return <Areas locale={locale} trains={snapshot.trains} />;
  return (
    <Card on="night" render={<section />} aria-label={t(locale, "signals.area", { area })}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="type-h3 text-ink">{t(locale, "signals.area", { area })}</h2>
        <Link to="/live" search={{ view: "signals" }} resetScroll={false} className={buttonVariants({ size: "sm" })}>
          {t(locale, "signals.all")}
        </Link>
      </div>
      <Berths locale={locale} area={area} snapshot={snapshot} onTrain={onTrain} />
    </Card>
  );
}
