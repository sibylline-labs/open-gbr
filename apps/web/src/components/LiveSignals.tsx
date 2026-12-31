import { Link } from "@tanstack/react-router";
import type { LiveBerth, LiveSnapshot, LiveTrain, Schematic } from "@open-gbr/live-rail";
import { useState, type ReactNode } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import { bandOf } from "../lib/live-trains.ts";
import { areaName, placeName } from "../lib/signal-areas.ts";
import { useArea, type UsedFeed } from "../lib/use-live-feed.ts";
import { BerthDiagram, SignalMark, type SignalState } from "./BerthDiagram.tsx";
import { SignalAreas } from "./SignalAreas.tsx";
import { TrainMark } from "./TrainMark.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface BerthsProps {
  readonly locale: Locale;
  readonly area: string;
  readonly snapshot: LiveSnapshot;
  readonly schematic: Schematic | null;
  readonly chosen: string | null;
  readonly onTrain: (train: LiveTrain) => void;
}

const inUse = (snapshot: LiveSnapshot, area: string): readonly LiveBerth[] =>
  snapshot.berths.filter((berth) => berth.area === area && berth.description !== null);

/** Everything on the diagram as a list, for the keyboard, for a screen reader and for an area that has no diagram. */
function Berths({ locale, area, snapshot, schematic, chosen, onTrain }: BerthsProps) {
  const trains = new Map(snapshot.trains.map((train) => [train.id, train]));
  const signals = new Map(snapshot.signals.map((signal) => [signal.berth, signal]));
  const places = new Map(schematic?.nodes.map((node) => [node.berth, node]));
  const occupied = inUse(snapshot, area);
  if (occupied.length === 0) return <p className="text-body text-ink-2">{t(locale, "signals.none")}</p>;

  const occupant = ({ description, kind, trainId }: LiveBerth) => {
    const train = trainId === null ? undefined : trains.get(trainId);
    if (train) {
      return (
        <Button variant="ghost" size="sm" className="justify-start px-0 font-mono" onClick={() => onTrain(train)}>
          <TrainMark band={bandOf(train)} />
          {train.headcode}
        </Button>
      );
    }
    const marker = description ?? "";
    if (kind === "train") return <span className="font-mono font-semibold">{marker}</span>;
    const bracketed = `(${marker})`;
    return (
      <>
        {t(locale, kind === "possession" ? "signals.closed" : "signals.marker", { marker }).replace(bracketed, "")}
        <span className="whitespace-nowrap">{bracketed}</span>
      </>
    );
  };
  const signalText = (berth: string): string => {
    const signal = signals.get(berth);
    return signal ? `${signal.signal} · ${t(locale, signal.state === "danger" ? "signals.danger" : "signals.clear")}` : t(locale, "signals.notReported");
  };
  const placeText = (berth: string): string | null => {
    const { tiploc = null, platform = null } = places.get(berth) ?? {};
    if (tiploc === null) return null;
    const station = placeName(tiploc, locale);
    return platform === null ? station : `${station}, ${t(locale, "results.platform", { platform })}`;
  };

  return (
    <div className="border-y border-hairline-strong lg:max-h-[40rem] lg:overflow-y-auto">
      <Table
        label={t(locale, "signals.list")}
        columns={["text", "fit", "fit", "text"]}
        stack="never"
        density="compact"
      >
        <TableCaption className="sr-only">{t(locale, "signals.area", { area })}</TableCaption>
        <TableHeader sticky>
          <TableRow>
            <TableHead>{t(locale, "signals.colBerth")}</TableHead>
            <TableHead>{t(locale, "signals.colTrain")}</TableHead>
            <TableHead>{t(locale, "signals.colSince")}</TableHead>
            <TableHead>{t(locale, "signals.colSignal")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {occupied.map((each) => {
            const isSelected = each.trainId !== null && each.trainId === chosen;
            return (
              <TableRow key={each.berth} selected={isSelected} aria-current={isSelected || undefined}>
                <TableCell primary>
                  <span className="block font-mono font-semibold text-ink">{each.berth}</span>
                  <span className="block text-micro font-normal text-ink-2">{placeText(each.berth)}</span>
                </TableCell>
                <TableCell>{occupant(each)}</TableCell>
                <TableCell className="font-mono text-ink-2 tabular-nums">{londonNow(new Date(each.since)).time}</TableCell>
                <TableCell className="whitespace-normal text-ink-2">{signalText(each.berth)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

const KeyItem = ({ mark, children }: { readonly mark: ReactNode; readonly children: ReactNode }) => (
  <li className="flex items-center gap-2 text-ui text-ink">
    <svg aria-hidden="true" viewBox="-14 -9 28 18" className="reg-night h-5 w-8 shrink-0 rounded-xs bg-sunken">{mark}</svg>
    {children}
  </li>
);

const Key = ({ locale }: { readonly locale: Locale }) => (
  <ul aria-label={t(locale, "map.key")} className="flex list-none flex-wrap gap-x-5 gap-y-2 p-0">
    {([["danger", "signals.keyDanger"], ["clear", "signals.keyClear"], ["unknown", "signals.keyUnknown"]] as const satisfies readonly (readonly [SignalState, string])[]).map(
      ([state, label]) => (
        <KeyItem key={state} mark={<SignalMark state={state} />}>{t(locale, label)}</KeyItem>
      ),
    )}
    <KeyItem mark={<path d="M-14 0H14" className="stroke-ink" strokeWidth={6} />}>{t(locale, "signals.keyRoute")}</KeyItem>
    <KeyItem mark={<rect x={-10} y={-5.5} width={20} height={11} className="fill-ground stroke-ink" strokeWidth={1.75} strokeDasharray="3 2" />}>
      {t(locale, "signals.keyClosed")}
    </KeyItem>
  </ul>
);

export interface LiveSignalsProps {
  readonly locale: Locale;
  readonly area: string | undefined;
  readonly live: UsedFeed;
  /** The train whose panel is open: its id, or its name while nobody knows which train that is. */
  readonly chosen: string | null;
  readonly isFollowed: boolean;
  readonly onTrain: (train: LiveTrain) => void;
  readonly onUnfollow: () => void;
}

function Area({ locale, area, live, chosen, isFollowed, onTrain, onUnfollow }: LiveSignalsProps & { readonly area: string }) {
  const { snapshot: held, link } = live.picture;
  // One of anywhere else has no berths of this area, and that does not mean that they are empty.
  const snapshot = held?.scope.kind === "area" && held.scope.area === area ? held : null;
  const { data: schematic = null, error, isPending } = useArea(live, area);
  const [hasNumbers, setHasNumbers] = useState(false);
  const known = new Set(schematic?.nodes.map(({ berth }) => berth));
  const unplaced = schematic && snapshot ? inUse(snapshot, area).filter(({ berth }) => !known.has(berth)) : [];

  let status: ReactNode = <Status live tone="busy">{t(locale, "signals.loading")}</Status>;
  if (error) status = <Status live tone="bad">{t(locale, "signals.failed")}</Status>;
  else if (held === null && link !== "connecting") status = <Status live tone="bad">{t(locale, "feed.unavailable")}</Status>;
  else if (!isPending) status = <Status live tone="quiet">{t(locale, "signals.noDiagram")}</Status>;

  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8">
      <div className="grid min-w-0 content-start gap-4">
        <BerthDiagram
          locale={locale}
          area={area}
          schematic={schematic}
          status={status}
          snapshot={snapshot}
          chosen={chosen}
          isFollowed={isFollowed}
          hasNumbers={hasNumbers}
          onTrain={onTrain}
          onGrab={onUnfollow}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/live" search={{ view: "signals" }} resetScroll={false} className={buttonVariants({ size: "sm" })}>
            {t(locale, "signals.all")}
          </Link>
          {areaName(area, locale) !== null && (
            <Link to="/live" search={{ view: "map", area }} resetScroll={false} className={buttonVariants({ size: "sm" })}>
              {t(locale, "signals.onMap")}
            </Link>
          )}
          <Button size="sm" aria-pressed={hasNumbers} variant={hasNumbers ? "primary" : "secondary"} onClick={() => setHasNumbers(!hasNumbers)}>
            {t(locale, "signals.numbers")}
          </Button>
        </div>
        {unplaced.length > 0 && <p className="text-ui text-ink-2">{t(locale, "signals.unplaced", { berths: unplaced.map(({ berth }) => berth).join(", ") })}</p>}
        <Key locale={locale} />
        <p className="text-micro text-ink-3">{t(locale, "signals.credit")}</p>
      </div>
      <section aria-label={t(locale, "signals.list")} className="grid min-w-0 content-start gap-3">
        <h2 className="type-ui font-semibold text-ink">{t(locale, "signals.list")}</h2>
        {snapshot && <Berths locale={locale} area={area} snapshot={snapshot} schematic={schematic} chosen={chosen} onTrain={onTrain} />}
      </section>
    </div>
  );
}

/** The railway by signalling area: one area as a diagram, or all of them to choose from. */
export function LiveSignals(props: LiveSignalsProps) {
  const { locale, area, live } = props;
  const { snapshot, link } = live.picture;
  if (area !== undefined) return <Area {...props} area={area} />;
  if (snapshot === null) return link === "connecting" && <Status live tone="busy">{t(locale, "feed.connecting")}</Status>;
  return <SignalAreas locale={locale} trains={snapshot.trains} />;
}
