import { Link } from "@tanstack/react-router";
import type { LiveTrain, LiveTrainDetail } from "@open-gbr/live-rail";
import { formatGbp } from "@open-gbr/rail-core";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { parsePounds } from "../lib/departures.ts";
import { t, type Locale, type TranslationKey } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import { bandOf, delayText, localiseDelayReason, minutesLateAt, refundsFor, stopsAhead, type LiveCall } from "../lib/live-trains.ts";
import { operatorName } from "../lib/operators.ts";
import { localiseStationName, stationName } from "../lib/stations.ts";
import { useTrainDetail, type UsedFeed } from "../lib/use-live-feed.ts";
import { DEFAULT_FARE, FareFields } from "./FareFields.tsx";
import { FeedBadge, FeedWarning } from "./FeedStatus.tsx";
import { TrainButton } from "./LiveTrains.tsx";
import { Problem } from "./Problem.tsx";
import { ScrollFade, useHasMoreBelow } from "./ScrollFade.tsx";
import { TrainMark } from "./TrainMark.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/sibylline-cn";

const WIDE = "(min-width: 64rem)";
function watchWidth(onChange: () => void): () => void {
  const query = matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const useIsWide = (): boolean => useSyncExternalStore(watchWidth, () => matchMedia(WIDE).matches, () => true);

/** How far down the site header reaches, so that a panel beside the page starts under it and leaves its controls clear. */
function useMastheadHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const masthead = document.querySelector<HTMLElement>(".site-masthead");
    if (!masthead) return undefined;
    const measure = (): void => setHeight(masthead.offsetHeight);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(masthead);
    return () => watch.disconnect();
  }, []);
  return height;
}

/** How much of the site footer is visible at the bottom of the viewport, so a desktop drawer stops cleanly above it. */
function useFooterOverlap(): number {
  const [overlap, setOverlap] = useState(0);
  useEffect(() => {
    const footer = document.querySelector<HTMLElement>("footer");
    if (!footer) return undefined;
    const measure = (): void => {
      const next = Math.max(0, Math.ceil(window.innerHeight - footer.getBoundingClientRect().top));
      setOverlap((current) => (current === next ? current : next));
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure, { passive: true });
    const watch = new ResizeObserver(measure);
    watch.observe(document.body);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      watch.disconnect();
    };
  }, []);
  return overlap;
}

const clock = (at: number): string => londonNow(new Date(at)).time;

const Section = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <section className="border-t border-hairline-strong pt-4">
    <h3 className="mb-3 type-ui font-semibold text-ink">{title}</h3>
    {children}
  </section>
);

function whereText({ segment }: LiveTrain, locale: Locale): string | null {
  if (!segment) return null;
  const nameOf = ({ crs, name, tiploc }: typeof segment.from) => (crs ? stationName(crs, locale) : (name ?? tiploc));
  return segment.to
    ? t(locale, "train.between", { from: nameOf(segment.from), to: nameOf(segment.to) })
    : t(locale, "train.at", { from: nameOf(segment.from) });
}

function InFront({ locale, train: { ahead, signal } }: { readonly locale: Locale; readonly train: LiveTrainDetail }) {
  const lines: string[] = [];
  if (signal) lines.push(t(locale, signal.state === "danger" ? "train.signalDanger" : "train.signalClear", { signal: signal.signal }));
  if (ahead === null) lines.push(t(locale, "train.aheadNone"));
  else {
    const { description: headcode, berthsAway: count } = ahead;
    if (ahead.kind === "possession") lines.push(t(locale, "train.aheadClosed"));
    else lines.push(t(locale, count === 1 ? "train.aheadNext" : "train.aheadTrain", { headcode, count }));
    if (!ahead.isOnlyRoute) lines.push(t(locale, "train.aheadMaybe"));
  }
  return <p className="text-row text-ink-2">{lines.join(" ")}</p>;
}

function Calls({ locale, train }: { readonly locale: Locale; readonly train: LiveTrainDetail }) {
  const now = (call: LiveCall): ReactNode => {
    if (call.cancelled) return <span className="text-danger">{t(locale, "darwin.cancelled")}</span>;
    const time = call.departure ?? call.arrival;
    if (!time || time.expected === null) return t(locale, "map.bandUnknown");
    return t(locale, time.isActual ? "train.actual" : "train.expected", { time: clock(time.expected) });
  };
  const head = "pb-1.5 font-medium";
  return (
    <table className="w-full border-collapse text-left text-row tabular-nums">
      <caption className="sr-only">{t(locale, "train.calls")}</caption>
      <thead>
        <tr className="text-micro text-ink-3">
          <th scope="col" className={head}>{t(locale, "train.colStop")}</th>
          <th scope="col" className={cn(head, "px-3")}>{t(locale, "train.colBooked")}</th>
          <th scope="col" className={cn(head, "text-right")}>{t(locale, "train.colNow")}</th>
        </tr>
      </thead>
      <tbody>
        {train.calls
          .filter(({ isPublic }) => isPublic)
          .map((call) => {
            const booked = (call.departure ?? call.arrival)?.scheduled;
            return (
              <tr key={call.tiploc} className="border-t border-hairline align-baseline">
                <th scope="row" className="py-2 font-medium text-ink">
                  {call.crs ? stationName(call.crs, locale) : (call.name ?? call.tiploc)}
                  {call.platform !== null && (
                    <span className="block text-micro font-normal text-ink-3">
                      {t(locale, "results.platform", { platform: call.platform })}
                    </span>
                  )}
                </th>
                <td className="px-3 py-2 text-ink-2">{typeof booked === "number" ? clock(booked) : ""}</td>
                <td className="py-2 text-right whitespace-nowrap text-ink-2">{now(call)}</td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

function Coaches({ locale, train: { formation, calls } }: { readonly locale: Locale; readonly train: LiveTrainDetail }) {
  if (formation === null) return <p className="text-row text-ink-2">{t(locale, "train.coachesNone")}</p>;
  // The next stop that says how full the train is, else the last one that did.
  const measured = calls.filter(({ loading }) => loading !== null);
  const at = measured.find(({ departure, arrival }) => !(departure ?? arrival)?.isActual) ?? measured.at(-1);
  const percentOf = new Map(at?.loading?.map(({ coach, percent }) => [coach, percent]));
  const classOf: Readonly<Record<string, TranslationKey>> = { First: "train.coachFirst", Standard: "train.coachStandard" };
  return (
    <>
      {at && <p className="mb-2 text-ui text-ink-2">{t(locale, "train.coachesAt", { station: at.crs ? stationName(at.crs, locale) : (at.name ?? at.tiploc) })}</p>}
      <ul className="grid list-none grid-cols-2 gap-x-5 p-0">
        {formation.map(({ coach, travelClass }) => {
          const percent = percentOf.get(coach);
          const kind = travelClass === null ? undefined : classOf[travelClass];
          return (
            <li key={coach} className="flex items-baseline gap-2 border-t border-hairline py-1.5 text-ui text-ink-2">
              <span className="font-mono font-semibold text-ink">{coach}</span>
              {kind && <span>{t(locale, kind)}</span>}
              {percent !== undefined && <span className="ml-auto tabular-nums">{t(locale, "train.coachFull", { percent })}</span>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function DelayRepay({ locale, train }: { readonly locale: Locale; readonly train: LiveTrainDetail }) {
  const [fare, setFare] = useState(DEFAULT_FARE);
  const [wanted, setWanted] = useState<string | null>(null);
  const stops = stopsAhead(train);
  const stop = stops.find(({ crs }) => crs === wanted) ?? stops.at(-1);
  const farePence = parsePounds(fare.text);
  if (!stop?.crs) return <p className="text-row text-ink-2">{t(locale, "train.refundUnknown")}</p>;

  const station = stationName(stop.crs, locale);
  const minutes = minutesLateAt(train, stop);
  // Where a passenger on board could change to another train.
  const next = stops[0]?.crs;
  const changeAt = next && next !== stop.crs ? { crs: next, at: stops[0]!.arrival?.expected ?? stops[0]!.arrival?.scheduled } : null;
  const from = changeAt?.at ? londonNow(new Date(changeAt.at)) : null;
  return (
    <div className="grid gap-4">
      <Field label={t(locale, "train.stop")}>
        <Select
          value={stop.crs}
          onValueChange={setWanted}
          options={stops.map(({ crs }) => ({ value: crs!, label: stationName(crs!, locale) }))}
        />
      </Field>
      <FareFields locale={locale} fare={fare} onChange={setFare} />
      {minutes === null ? (
        <p className="text-row text-ink-2">{t(locale, "train.refundUnknown")}</p>
      ) : (
        farePence !== null && (
          <div>
            <p className="text-row font-semibold text-ink">
              {minutes > 0 ? t(locale, "train.refundAt", { minutes, station }) : t(locale, "train.refundOnTime", { station })}
            </p>
            <dl data-refunds className="mt-2 grid grid-cols-[auto_1fr] gap-x-5 text-row">
              {refundsFor(minutes, farePence, fare.ticket === "return").map(({ scheme, due, from: starts }) => (
                <div key={scheme} className="col-span-2 grid grid-cols-subgrid border-t border-hairline py-2">
                  <dt className="text-ink-2">{t(locale, scheme === "dr15" ? "live.from15" : "live.from30")}</dt>
                  <dd className="text-right">
                    {due.eligible ? (
                      <span className="font-semibold text-accent">{t(locale, "train.refundDue", { amount: formatGbp(due.refundPence) })}</span>
                    ) : (
                      <span className="text-ink-2">
                        {t(locale, "train.refundFrom", { amount: formatGbp(starts.refundPence), minutes: starts.minutes })}
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-1 text-micro text-ink-3">{t(locale, "train.refundNote")}</p>
          </div>
        )
      )}
      {changeAt && from && (
        <Link
          to="/results"
          search={{ from: changeAt.crs, to: stop.crs, date: from.date, time: from.time, type: "single", adults: 1 }}
          className={buttonVariants({ className: "justify-self-start" })}
        >
          {t(locale, "train.other", { station: stationName(changeAt.crs, locale) })}
        </Link>
      )}
    </div>
  );
}

export interface LiveTrainPanelProps {
  readonly locale: Locale;
  readonly live: UsedFeed;
  /** What the address calls the train, or `null` for none. */
  readonly name: string | null;
  /** The trains in the picture that it may mean. */
  readonly named: readonly LiveTrain[];
  /** What to ask the feed for, or `null` until that is known. */
  readonly id: string | null;
  readonly isFollowed: boolean;
  readonly onFollow: (isFollowed: boolean) => void;
  readonly onChoose: (train: LiveTrain) => void;
  readonly isOnMap: boolean;
  readonly onMap: (train: LiveTrain) => void;
  readonly onSignals: (area: string, train: LiveTrain) => void;
  readonly onClose: () => void;
}

/** One train, in a panel beside the map or the berth diagram. Either stays in use, so a passenger can watch the train they are reading about. */
export function LiveTrainPanel({ locale, live, name, named, id, isFollowed, onFollow, onChoose, isOnMap, onMap, onSignals, onClose }: LiveTrainPanelProps) {
  const isWide = useIsWide();
  const top = useMastheadHeight();
  const bottom = useFooterOverlap();
  const [collapsedFor, setCollapsedFor] = useState<string | null>(null);
  const { ref: scrollRef, hasMore, measure } = useHasMoreBelow();
  const panelKey = id ?? name ?? "";
  const isCollapsed = !isWide && collapsedFor === panelKey;
  const only = named.length === 1 ? named[0]! : null;
  const { data, error, isPending } = useTrainDetail(live, id);
  // The picture is newer than the detail, which is read less often.
  const train = data ? { ...data, ...only } : null;
  const summary = train ?? only;
  const destination = summary?.destination ? localiseStationName(summary.destination, locale) : t(locale, "trains.noRoute");
  const shownName = name ?? "";
  const area = summary?.berths[0]?.area;

  return (
    <Drawer open={name !== null} onOpenChange={(open) => !open && onClose()} side={isWide ? "right" : "bottom"} modal={false}>
      <DrawerContent
        data-train-panel=""
        data-collapsed={isCollapsed ? "" : undefined}
        style={isWide ? { marginTop: top, height: `calc(100dvh - ${top + bottom}px)` } : {}}
        className={cn(
          "z-30 m-0 flex max-w-none flex-col overflow-clip border-hairline-strong bg-ground p-0 text-ink shadow-lift",
          isWide
            ? // As wide as the list beside the map, so it covers that and never the map.
              cn("max-h-none w-94 border-l", bottom > 0 && "border-b")
            : cn("w-full rounded-t-lg border-t", isCollapsed ? "h-auto" : "h-[min(55dvh,var(--available-height,100dvh))]"),
        )}
      >
        <div
          className={cn(
            "flex shrink-0 items-start justify-between gap-2 py-3 pr-4 pl-5",
            !isCollapsed && "border-b border-hairline-strong",
          )}
        >
          <div className="grid min-w-0 gap-0.5 py-1.5">
            <DrawerTitle className="type-h3 lining-nums">
              {summary ? t(locale, "train.title", { headcode: summary.headcode, to: destination }) : shownName}
            </DrawerTitle>
            {!isCollapsed && (
              <>
                <DrawerDescription className="type-ui text-ink-2">
                  {summary?.operator && summary.origin
                    ? t(locale, "train.from", { operator: operatorName(summary.operator), from: localiseStationName(summary.origin, locale) })
                    : t(locale, "live.heading")}
                </DrawerDescription>
                {/* On a phone the panel hides the one on the page. */}
                <div className="mt-1.5 flex">
                  <FeedBadge locale={locale} live={live} />
                </div>
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {!isWide && (
              <Button
                variant="ghost"
                size="icon"
                aria-expanded={!isCollapsed}
                aria-label={t(locale, isCollapsed ? "train.expand" : "train.collapse")}
                onClick={() => setCollapsedFor(isCollapsed ? null : panelKey)}
                className="focus-visible:-outline-offset-2"
              >
                {isCollapsed ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
              </Button>
            )}
            <DrawerClose
              aria-label={t(locale, "train.close")}
              className={buttonVariants({ variant: "ghost", size: "icon", className: "focus-visible:-outline-offset-2" })}
            >
              <X aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>
        <div className={cn("relative min-h-0 flex-1 flex-col", isCollapsed ? "hidden" : "flex")}>
          <div
            ref={scrollRef}
            onScroll={measure}
            className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto overscroll-contain p-5"
          >
            <FeedWarning locale={locale} live={live} />
            {named.length > 1 && (
              <>
                <p className="text-row text-ink">{t(locale, "trains.several", { headcode: shownName })}</p>
                <ul className="grid list-none divide-y divide-hairline border-y border-hairline-strong p-0">
                  {named.map((each) => (
                    <li key={each.id}>
                      <TrainButton locale={locale} train={each} onChoose={onChoose} />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {named.length <= 1 && !summary && isPending && <Status live tone="busy">{t(locale, "train.loading")}</Status>}
            {!train && error && <Problem locale={locale} error={error} />}
            {!summary && data === null && <Status live tone="quiet">{t(locale, "trains.notRunning", { headcode: shownName })}</Status>}
            {summary && (
              <div className="grid gap-3">
                <p className="flex items-center gap-2 text-row font-semibold text-ink">
                  <TrainMark band={bandOf(summary)} />
                  {delayText(summary, locale)}
                  {summary.status === "part-cancelled" && ` · ${t(locale, "train.partCancelled")}`}
                </p>
                {summary.reason !== null && <p className="text-row text-ink-2">{localiseDelayReason(summary.reason, locale)}.</p>}
                <p className="text-row text-ink-2">{whereText(summary, locale)}</p>
                <div className="flex flex-wrap gap-2">
                  {/* Both labels hold their room, so toggling the button never shifts the controls beside it. */}
                  <Button size="sm" variant={isFollowed ? "primary" : "secondary"} aria-pressed={isFollowed} onClick={() => onFollow(!isFollowed)}>
                    <span className="grid">
                      <span className={cn("col-start-1 row-start-1", isFollowed && "invisible")} aria-hidden={isFollowed}>
                        {t(locale, "train.follow")}
                      </span>
                      <span className={cn("col-start-1 row-start-1", !isFollowed && "invisible")} aria-hidden={!isFollowed}>
                        {t(locale, "train.following")}
                      </span>
                    </span>
                  </Button>
                  {!isOnMap && (
                    <Button size="sm" onClick={() => onMap(summary)}>
                      {t(locale, "train.onMap")}
                    </Button>
                  )}
                  {isOnMap && area !== undefined && (
                    <Button size="sm" onClick={() => onSignals(area, summary)}>
                      {t(locale, "train.signals")}
                    </Button>
                  )}
                  <CopyButton
                    size="sm"
                    text={`${location.origin}/live?train=${encodeURIComponent(summary.rid ?? summary.headcode)}`}
                    doneLabel={t(locale, "train.copied")}
                    refusedLabel={t(locale, "train.copyRefused")}
                  >
                    {t(locale, "train.share")}
                  </CopyButton>
                </div>
              </div>
            )}
            {train && (
              <>
                <Section title={t(locale, "train.ahead")}>
                  <InFront locale={locale} train={train} />
                </Section>
                {train.calls.length > 0 && (
                  <Section title={t(locale, "train.calls")}>
                    <Calls locale={locale} train={train} />
                  </Section>
                )}
                <Section title={t(locale, "train.refund")}>
                  <DelayRepay locale={locale} train={train} />
                </Section>
                <Section title={t(locale, "train.coaches")}>
                  <Coaches locale={locale} train={train} />
                </Section>
              </>
            )}
          </div>
          {hasMore && <ScrollFade />}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
