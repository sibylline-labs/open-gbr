import { Link } from "@tanstack/react-router";
import type { LiveTrain } from "@open-gbr/live-rail";
import { Maximize, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import type { Bounds } from "../lib/map-scope.ts";
import type { MapReport, MapView } from "../lib/map-view.ts";
import { areaOf } from "../lib/signal-areas.ts";
import { stationName } from "../lib/stations.ts";
import { LiveFrame } from "./LiveFrame.tsx";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { useSkin } from "@/lib/sibylline-skin";

export interface RailMapProps {
  readonly locale: Locale;
  readonly trains: readonly LiveTrain[];
  /** The id of the train to ring. */
  readonly chosen: string | null;
  readonly isFollowed: boolean;
  /** The signalling area to open on. */
  readonly area: string | undefined;
  /** The time by the feed's clock. */
  readonly now: () => number;
  readonly onTrain: (train: LiveTrain) => void;
  readonly onStation: (crs: string) => void;
  readonly onArea: (area: string) => void;
  /** Called about once a second with what the map shows. */
  readonly onView: (view: Bounds) => void;
  /** The visitor took hold of the map, so it should stop following. */
  readonly onGrab: () => void;
}

/** The live map. It and its library load after the page, and only here. */
export function RailMap(props: RailMapProps) {
  const { locale, trains, chosen, isFollowed } = props;
  const holder = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<MapView | null>(null);
  const [isFailed, setIsFailed] = useState(false);
  const [report, setReport] = useState<MapReport | null>(null);
  const skin = useSkin();
  const drawnSkin = useRef(skin);

  // The map keeps the handlers it was given, so it is given ones that look up the latest.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    // Never true in an effect. It keeps the map's library out of the Worker's own bundle.
    if (import.meta.env.SSR) return undefined;
    const life = new AbortController();
    const { signal } = life;
    const open = async (): Promise<void> => {
      const { createMapView } = await import("../lib/map-view.ts");
      const opened = await createMapView({
        container: holder.current!,
        canvas: overlay.current!,
        label: t(locale, "map.label"),
        locale,
        area: latest.current.area,
        now: () => latest.current.now(),
        onTrain: (train) => latest.current.onTrain(train),
        onStation: (crs) => latest.current.onStation(crs),
        onArea: (area) => latest.current.onArea(area),
        onGrab: () => latest.current.onGrab(),
        onReport: (next) => {
          setReport(next);
          latest.current.onView(next.view);
        },
        signal,
      });
      if (!signal.aborted) setView(opened);
    };
    open().catch(() => {
      if (!signal.aborted) setIsFailed(true);
    });
    return () => {
      life.abort();
      setView(null);
    };
  }, [locale]);

  useEffect(() => view?.setTrains(trains), [view, trains]);
  useEffect(() => view?.setChosen(chosen, isFollowed), [view, chosen, isFollowed]);
  useEffect(() => {
    if (drawnSkin.current === skin) return;
    drawnSkin.current = skin;
    view?.restyle();
  }, [view, skin]);

  const near = report?.near ? areaOf(report.near) : null;
  const control = "bg-panel";
  return (
    <div className="grid gap-2">
      <LiveFrame chosen={view ? chosen : null}>
        <div ref={holder} className="size-full" />
        <canvas ref={overlay} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" />
        {!view && (
          <div className="absolute inset-0 grid place-items-center p-6">
            {isFailed ? (
              <Status live tone="bad">{t(locale, "map.failed")}</Status>
            ) : (
              <Status live tone="busy">{t(locale, "map.loading")}</Status>
            )}
          </div>
        )}
        {view && (
          <div className="absolute top-3 right-3 grid gap-2">
            <Button size="icon" className={control} aria-label={t(locale, "map.zoomIn")} onClick={() => view.zoomBy(1)}>
              <Plus aria-hidden="true" />
            </Button>
            <Button size="icon" className={control} aria-label={t(locale, "map.zoomOut")} onClick={() => view.zoomBy(-1)}>
              <Minus aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              className={control}
              aria-label={t(locale, "map.showAll")}
              onClick={() => {
                latest.current.onGrab();
                view.showAll();
              }}
            >
              <Maximize aria-hidden="true" />
            </Button>
          </div>
        )}
      </LiveFrame>
      {report && (
        <p data-map-report className="text-ui text-ink-2 tabular-nums">
          {t(locale, "map.inView", { count: report.trains })}
          {report.near !== null && ` ${t(locale, "map.near", { station: stationName(report.near, locale) })}`}
          {near !== null && (
            <>
              {" "}
              <Link to="/live" search={{ view: "signals", area: near }} resetScroll={false} className="font-semibold text-accent underline">
                {t(locale, "map.signalsNear", { area: near })}
              </Link>
            </>
          )}
        </p>
      )}
    </div>
  );
}
