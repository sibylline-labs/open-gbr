import { Link } from "@tanstack/react-router";
import type { LiveBerth, LiveSignal, LiveSnapshot, LiveTrain, Schematic } from "@open-gbr/live-rail";
import { ArrowLeft, ArrowRight, Maximize, Minus, Plus, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { BOX, drawDiagram, signalSpot, type Berth, type Diagram, type Exit, type Spot } from "../lib/berth-diagram.ts";
import { listenForGestures, type Point } from "../lib/gestures.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { bandOf, delayText, type Band } from "../lib/live-trains.ts";
import { coverOf, whenStill } from "../lib/panel-cover.ts";
import { areaName, placeName } from "../lib/signal-areas.ts";
import { TRAIN_MARKS } from "../lib/train-marks.ts";
import { LiveFrame } from "./LiveFrame.tsx";
import { TrainMark } from "./TrainMark.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/sibylline-cn";

/** A long area may have to go further out than this to be seen whole. */
const LEAST_ZOOM = 0.3;
const MOST_ZOOM = 2;
/** A whole area is shown at once only while its headcodes can still be read. */
const READABLE_ZOOM = 0.8;
const ZOOM_STEP = 1.3;

const isWide = (): boolean => matchMedia("(min-width: 64rem)").matches;
const isStill = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

export type SignalState = LiveSignal["state"] | "unknown";

/**
 * A signal as the feed knows it: at red, or not, or not reported. A clear signal has no colour, because the feed does not
 * tell yellow from green. Each has a shape of its own as well.
 */
export const SignalMark = ({ state }: { readonly state: SignalState }) => {
  if (state === "danger") {
    return (
      <>
        <circle r={6.5} className="signal-red" />
        <path d="M-3.5 0H3.5" className="stroke-sunken" strokeWidth={2.5} />
      </>
    );
  }
  return state === "clear" ? (
    <circle r={5.25} className="fill-sunken stroke-ink" strokeWidth={2.5} />
  ) : (
    <circle r={4.5} className="fill-sunken stroke-ink-3" strokeWidth={1.5} strokeDasharray="2 2" />
  );
};

/** Keeps a line that passes behind a name from running through its letters. */
const halo = "stroke-sunken [paint-order:stroke] [stroke-linejoin:round]";

/** What does not change from one second to the next. */
const Track = memo(function Track({ locale, diagram, hasNumbers }: { readonly locale: Locale; readonly diagram: Diagram; readonly hasNumbers: boolean }) {
  return (
    <>
      <path d={diagram.track} className="fill-none stroke-ink-3" strokeWidth={3} strokeLinejoin="round" />
      {[...diagram.berths.values()].map(({ berth, platform, x, y }) => (
        <g key={berth} transform={`translate(${x} ${y})`} className="font-mono" textAnchor="middle">
          {platform !== null && (
            <>
              <rect x={-BOX.width / 2} y={-34} width={BOX.width} height={14} className="fill-hairline-strong" />
              <text y={-23} className="fill-ink text-[11px]">{platform}</text>
            </>
          )}
          {hasNumbers && <text y={28} className={cn("fill-ink-2 text-[11px]", halo)} strokeWidth={4}>{berth}</text>}
        </g>
      ))}
      <g className={cn("fill-ink font-sans text-[13px] font-semibold", halo)} strokeWidth={4} textAnchor="middle">
        {diagram.stations.map(({ tiploc, hasPlatform, x, y, letters }) => {
          const name = placeName(tiploc, locale);
          return <text key={tiploc} x={x} y={y - (hasPlatform ? 40 : 22)}>{name.length > letters ? `${name.slice(0, letters - 1).trimEnd()}…` : name}</text>;
        })}
      </g>
    </>
  );
});

function Signal({ berth, signal, hasNumbers }: { readonly berth: Berth; readonly signal: LiveSignal | undefined; readonly hasNumbers: boolean }) {
  const { x, y } = signalSpot(berth);
  const state: SignalState = signal?.state ?? "unknown";
  return (
    <g data-signal-at={berth.berth} data-state={state} transform={`translate(${x} ${y})`}>
      <path d={`M0 0V${berth.y - y}`} className="stroke-ink-3" strokeWidth={1.5} />
      <SignalMark state={state} />
      {hasNumbers && signal && (
        <text x={berth.way * -4} y={berth.way > 0 ? -11 : 19} textAnchor={berth.way > 0 ? "start" : "end"} className={cn("fill-ink-2 font-mono text-[11px]", halo)} strokeWidth={4}>
          {signal.signal}
        </text>
      )}
    </g>
  );
}

const EDGE: Readonly<Record<(typeof TRAIN_MARKS)[Band]["token"], string>> = { ok: "border-ok", warn: "border-warn", danger: "border-danger", "ink-2": "border-ink-2" };
// CUSTOM_STYLE: type in the diagram is sized in the diagram's own units, because the zoom scales it.
const box = "absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-xs font-mono text-[14px] font-semibold text-ink motion-safe:transition-[left,top] motion-safe:duration-500";

interface OccupantProps {
  readonly locale: Locale;
  readonly spot: Berth;
  readonly occupant: LiveBerth;
  readonly train: LiveTrain | undefined;
  readonly isChosen: boolean;
  readonly onTrain: (train: LiveTrain) => void;
}

function Occupant({ locale, spot, occupant: { berth, description, kind }, train, isChosen, onTrain }: OccupantProps) {
  const place = { left: spot.x, top: spot.y, width: BOX.width, height: BOX.height };
  const marker = description ?? "";
  if (!train) {
    return (
      <span
        data-berth={berth}
        style={place}
        title={kind === "train" ? undefined : t(locale, kind === "possession" ? "signals.closed" : "signals.marker", { marker })}
        className={cn(box, "border-2 bg-ground", kind === "possession" ? "border-dashed border-ink" : "border-hairline-strong")}
      >
        {marker}
      </span>
    );
  }
  const band = bandOf(train);
  return (
    <button
      type="button"
      data-berth={berth}
      aria-current={isChosen}
      aria-label={`${train.headcode}, ${delayText(train, locale)}`}
      onClick={() => onTrain(train)}
      style={place}
      className={cn(box, "cursor-pointer gap-1 border-2 bg-panel hover:bg-raised aria-current:outline-3 aria-current:outline-offset-2 aria-current:outline-focus", EDGE[TRAIN_MARKS[band].token])}
    >
      <TrainMark band={band} className="size-3" />
      {train.headcode}
    </button>
  );
}

function ExitLink({ locale, exit: { area, side, x, y }, onLeave }: { readonly locale: Locale; readonly exit: Exit; readonly onLeave: () => void }) {
  const station = areaName(area, locale);
  const Arrow = side < 0 ? ArrowLeft : ArrowRight;
  return (
    <Link
      to="/live"
      search={{ view: "signals", area }}
      resetScroll={false}
      onClick={onLeave}
      style={{ left: x, top: y, width: 100, height: 44 }}
      className="absolute grid -translate-x-1/2 -translate-y-1/2 content-center justify-items-center rounded-xs border border-action-line bg-panel px-1.5 text-ink no-underline hover:bg-raised"
    >
      <span className="flex items-center gap-1 font-mono text-[14px] font-semibold">
        {side < 0 && <Arrow aria-hidden="true" className="size-3.5" />}
        {area}
        {side > 0 && <Arrow aria-hidden="true" className="size-3.5" />}
      </span>
      {station !== null && <span className="w-full truncate text-center text-[11px] text-ink-2">{station}</span>}
    </Link>
  );
}

export interface BerthDiagramProps {
  readonly locale: Locale;
  readonly area: string;
  /** `null` while there is nothing to draw, and `status` says why. */
  readonly schematic: Schematic | null;
  readonly status: ReactNode;
  readonly snapshot: LiveSnapshot | null;
  /** The train whose panel is open: its id, or its name while nobody knows which train that is. */
  readonly chosen: string | null;
  readonly isFollowed: boolean;
  readonly hasNumbers: boolean;
  readonly onTrain: (train: LiveTrain) => void;
  /** The visitor moved the diagram, so it should stop following. */
  readonly onGrab: () => void;
}

/** One signalling area: its track, platforms and signals, and the train in each berth. It scrolls, and it zooms. */
export function BerthDiagram({ locale, area, schematic, status, snapshot, chosen, isFollowed, hasNumbers, onTrain, onGrab }: BerthDiagramProps) {
  const region = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  /** The zoom, and the area it was chosen for. Until the two match, an area has yet to be opened. */
  const [{ zoom, opened }, setView] = useState<{ readonly zoom: number; readonly opened: string | null }>({ zoom: 1, opened: null });
  const diagram = useMemo(() => (schematic ? drawDiagram(schematic) : null), [schematic]);

  const trains = new Map(snapshot?.trains.map((train) => [train.id, train]));
  const signals = new Map(snapshot?.signals.map((signal) => [signal.berth, signal]));
  const occupied = (snapshot?.berths ?? []).flatMap((occupant) => {
    const spot = occupant.description === null ? undefined : diagram?.berths.get(occupant.berth);
    return spot ? [{ occupant, spot }] : [];
  });
  const seat = chosen === null ? undefined : trains.get(chosen)?.berths.find((berth) => berth.area === area)?.berth;
  const isDrawn = diagram !== null;
  const isOccupied = snapshot !== null;

  /**
   * Keeps what is under `at`, or else the middle of the region, where it is. What is measured here has `transition-none`:
   * with motion turned down every other element takes a moment to change size, and would be measured too soon.
   */
  const zoomTo = (next: number, at?: Point): void => {
    const view = region.current!.getBoundingClientRect();
    const { clientX, clientY } = at ?? { clientX: view.left + view.width / 2, clientY: view.top + view.height / 2 };
    const before = sheet.current!.getBoundingClientRect();
    const [x, y] = [(clientX - before.left) / zoom, (clientY - before.top) / zoom];
    const to = Math.min(MOST_ZOOM, Math.max(Math.min(LEAST_ZOOM, fitZoom()), next));
    flushSync(() => setView({ zoom: to, opened }));
    const after = sheet.current!.getBoundingClientRect();
    region.current!.scrollBy({ left: after.left + x * to - clientX, top: after.top + y * to - clientY, behavior: "instant" });
  };
  const fitZoom = (): number => {
    const { clientWidth, clientHeight } = region.current!;
    return Math.min(1, clientWidth / diagram!.width, clientHeight / diagram!.height);
  };

  const latest = useRef({ zoom, zoomTo, onGrab });
  useEffect(() => {
    latest.current = { zoom, zoomTo, onGrab };
  });

  // The gestures belong to the browser's scrolling region.
  useEffect(() => {
    const life = new AbortController();
    listenForGestures(region.current!, {
      onZoom: (factor, at) => latest.current.zoomTo(latest.current.zoom * factor, at),
      onGrab: () => latest.current.onGrab(),
      signal: life.signal,
    });
    return () => life.abort();
  }, []);

  // A new area opens whole, if it can be read that way. Measured before it is painted, so that it does not jump.
  useLayoutEffect(() => {
    if (!isDrawn) return;
    const fit = fitZoom();
    setView({ zoom: fit >= READABLE_ZOOM ? fit : 1, opened: area });
  }, [area, isDrawn]);

  /** Draws the region in to what the train's panel leaves clear, and scrolls a place to the middle of it. */
  const centreOn = (spot: Spot | undefined, behavior: ScrollBehavior): void => {
    const view = region.current!;
    const { right, bottom } = coverOf(view.parentElement!);
    view.style.margin = `0 ${right}px ${bottom}px 0`;
    if (!spot) return;
    const [from, to] = [view.getBoundingClientRect(), sheet.current!.getBoundingClientRect()];
    view.scrollBy({
      left: to.left + spot.x * zoom - (from.left + from.width / 2),
      top: to.top + spot.y * zoom - (from.top + from.height / 2),
      behavior,
    });
  };

  // A new area opens at the chosen train, or else at its first station. After that the diagram moves only for a train that
  // has just been chosen, and at each step of one that is followed.
  const shown = useRef<{ readonly area: string | null; readonly chosen: string | null }>({ area: null, chosen: null });
  useLayoutEffect(() => {
    if (!isDrawn || opened !== area) return undefined;
    const spot = seat === undefined ? undefined : diagram.berths.get(seat);
    const [isNewArea, isNewTrain] = [shown.current.area !== area, shown.current.chosen !== chosen];
    // The track can be drawn before anyone knows where the train is.
    shown.current = { area, chosen: isOccupied ? chosen : null };
    if (isNewArea) centreOn(spot ?? diagram.stations[0], "instant");
    let isDue = isNewArea || isNewTrain || isFollowed;
    const life = new AbortController();
    // A panel that is only now opening has yet to get its size, and on a phone it moves the frame up as well.
    whenStill(() => {
      const behavior = isStill() ? "instant" : "smooth";
      centreOn(isDue ? spot : undefined, behavior);
      // On a low window the train may still be under its lower edge.
      if (isDue && (isNewArea || isNewTrain) && isWide()) region.current!.querySelector("[data-berth][aria-current=true]")?.scrollIntoView({ block: "nearest", behavior });
      isDue = false;
    }, life.signal);
    return () => life.abort();
  }, [area, opened, isDrawn, isOccupied, chosen, isFollowed && seat]);

  const press = ({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): void => {
    if (ctrlKey || metaKey || altKey) return;
    if (!isDrawn) return;
    if (key === "+" || key === "=") zoomTo(zoom * ZOOM_STEP);
    else if (key === "-") zoomTo(zoom / ZOOM_STEP);
    else if (key === "0") zoomTo(fitZoom());
  };

  const stations = areaName(area, locale);
  return (
    <LiveFrame chosen={isDrawn ? chosen : null} className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-hairline-strong bg-panel py-2 pr-2 pl-2 sm:gap-3 sm:pl-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link
            to="/live"
            search={{ view: "signals" }}
            resetScroll={false}
            aria-label={t(locale, "signals.back")}
            className={buttonVariants({ size: "sm", variant: "secondary", className: "shrink-0 px-2.5 sm:px-3" })}
          >
            <ArrowLeft aria-hidden="true" />
            <span className="hidden sm:inline">{t(locale, "signals.back")}</span>
          </Link>
          <div className="min-w-0">
            <h2 className="truncate text-row font-semibold text-ink lining-nums sm:type-h3">{t(locale, "signals.area", { area })}</h2>
            {stations !== null && <p className="truncate text-micro text-ink-2 sm:text-ui">{stations}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Button size="icon" aria-label={t(locale, "map.zoomIn")} disabled={!isDrawn} onClick={() => zoomTo(zoom * ZOOM_STEP)}>
            <Plus aria-hidden="true" />
          </Button>
          <Button size="icon" aria-label={t(locale, "map.zoomOut")} disabled={!isDrawn} onClick={() => zoomTo(zoom / ZOOM_STEP)}>
            <Minus aria-hidden="true" />
          </Button>
          <Button size="icon" aria-label={t(locale, "signals.fit")} disabled={!isDrawn} onClick={() => zoomTo(fitZoom())}>
            <Maximize aria-hidden="true" />
          </Button>
          <span aria-hidden="true" className="mx-0.5 h-6 w-px bg-hairline-strong" />
          <Link
            to="/live"
            search={{ view: "signals" }}
            resetScroll={false}
            aria-label={t(locale, "signals.close")}
            className={buttonVariants({ size: "icon", variant: "ghost" })}
          >
            <X aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div
        ref={region}
        role="region"
        aria-label={t(locale, "signals.diagram", { area })}
        tabIndex={0}
        onKeyDown={press}
        className="relative flex min-h-0 flex-1 cursor-grab transition-none touch-pan-x touch-pan-y overflow-auto overscroll-x-contain focus-visible:-outline-offset-4 active:cursor-grabbing"
      >
        {diagram ? (
          // Sticky, though it has nowhere to stick, marks it as a layer of its own. What is scrolled out of the region is cut
          // off, and a check of the page's layout would otherwise find it lying across the list.
          <div ref={sheet} className="sticky m-auto shrink-0 transition-none" style={{ width: diagram.width * zoom, height: diagram.height * zoom }}>
            <div className="absolute top-0 left-0 origin-top-left transition-none select-none" style={{ width: diagram.width, height: diagram.height, transform: `scale(${zoom})` }}>
              <svg aria-hidden="true" viewBox={`0 0 ${diagram.width} ${diagram.height}`} className="absolute inset-0 size-full">
                <Track locale={locale} diagram={diagram} hasNumbers={hasNumbers} />
                <g className="fill-none stroke-ink" strokeWidth={6} strokeLinejoin="round">
                  {snapshot?.routes
                    .filter(({ isSet }) => isSet)
                    .map(({ from, to }) => <path key={`${from}>${to}`} data-route={`${from}>${to}`} d={diagram.routes.get(`${from}>${to}`)} />)}
                </g>
                {snapshot && [...diagram.berths.values()].map((berth) => <Signal key={berth.berth} berth={berth} signal={signals.get(berth.berth)} hasNumbers={hasNumbers} />)}
              </svg>
              {occupied.map(({ occupant, spot }) => {
                const train = occupant.trainId === null ? undefined : trains.get(occupant.trainId);
                // A train crossing a boundary can be in two berths here, and only the newest is keyed to it.
                const isNewest = train?.berths.find((berth) => berth.area === area)?.berth === occupant.berth;
                return (
                  <Occupant
                    key={isNewest ? train!.id : occupant.berth}
                    locale={locale}
                    spot={spot}
                    occupant={occupant}
                    train={train}
                    isChosen={train !== undefined && train.id === chosen}
                    onTrain={onTrain}
                  />
                );
              })}
              {diagram.exits.map((exit) => (
                <ExitLink
                  key={`${exit.area} ${exit.x} ${exit.y}`}
                  locale={locale}
                  exit={exit}
                  // The link goes with its area, so the keyboard stays with the diagram.
                  onLeave={() => region.current!.focus({ preventScroll: true })}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="m-auto p-6">{status}</div>
        )}
      </div>
    </LiveFrame>
  );
}
