import { useNavigate } from "@tanstack/react-router";
import type { LiveScope, LiveTrain } from "@open-gbr/live-rail";
import { useEffect, useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import { liveView, type LiveSearch, type LiveView } from "../lib/live-search.ts";
import { trainRef, trainsNamed } from "../lib/live-trains.ts";
import { useLiveFeed } from "../lib/use-live-feed.ts";
import { useApp } from "./AppState.tsx";
import { FeedStatus } from "./FeedStatus.tsx";
import { LiveBoards } from "./LiveBoards.tsx";
import { LiveMap } from "./LiveMap.tsx";
import { LiveSignals } from "./LiveSignals.tsx";
import { LiveTrainPanel } from "./LiveTrainPanel.tsx";
import { Page } from "./Page.tsx";
import { Tabs } from "@/components/ui/tabs";

/** Trains on a map, trains on the track in each signalling area, and departure boards. The address says which, and which train is open. */
export function Live({ search }: { readonly search: LiveSearch }) {
  const { locale } = useApp();
  const navigate = useNavigate();
  const view = liveView(search);
  const { area, train: name = null } = search;
  const scope = useMemo<LiveScope | null>(() => {
    // Boards come from another feed.
    if (view === "board") return null;
    return view === "signals" && area !== undefined ? { kind: "area", area } : { kind: "gb" };
  }, [view, area]);
  const live = useLiveFeed(scope);
  const trains = live.picture.snapshot?.trains ?? [];
  const named = name === null ? [] : trainsNamed(trains, name);
  // A link to a train opens already following it.
  const [isFollowed, setIsFollowed] = useState(name !== null);

  const go = (next: LiveSearch): void => void navigate({ to: "/live", search: next, replace: true, resetScroll: false });
  const open = (train: LiveTrain): void => {
    setIsFollowed(false);
    go({ ...search, view, train: trainRef(train) });
  };
  const chosen = named.length === 1 ? named[0]! : null;

  // The address follows a followed train into its next signalling area, and the diagram follows the address.
  const onward = view === "signals" && isFollowed ? chosen?.berths[0]?.area : undefined;
  useEffect(() => {
    if (onward !== undefined && onward !== area) go({ ...search, area: onward });
  }, [onward]);

  return (
    <Page title={t(locale, "live.heading")} lead={t(locale, "live.lead")}>
      <Tabs<LiveView>
        label={t(locale, "live.views")}
        value={view}
        onValueChange={(next) => go({ ...search, view: next })}
        items={[
          {
            value: "map",
            label: t(locale, "live.viewMap"),
            panel: (
              <div className="grid gap-5">
                <FeedStatus locale={locale} live={live} />
                <LiveMap
                  locale={locale}
                  live={live}
                  chosen={chosen?.id ?? null}
                  isFollowed={isFollowed}
                  area={area}
                  onTrain={open}
                  onStation={(station) => go({ view: "board", station })}
                  onArea={(next) => go({ ...search, view: "signals", area: next })}
                  onUnfollow={() => setIsFollowed(false)}
                />
              </div>
            ),
          },
          {
            value: "signals",
            label: t(locale, "live.viewSignals"),
            panel: (
              <div className="grid gap-5">
                <FeedStatus locale={locale} live={live} />
                <LiveSignals
                  locale={locale}
                  area={area}
                  live={live}
                  chosen={chosen?.id ?? null}
                  isFollowed={isFollowed}
                  onTrain={open}
                  onUnfollow={() => setIsFollowed(false)}
                />
              </div>
            ),
          },
          { value: "board", label: t(locale, "live.viewBoard"), panel: <LiveBoards search={search} /> },
        ]}
      />
      <LiveTrainPanel
        locale={locale}
        live={live}
        name={view === "board" ? null : name}
        named={named}
        isFollowed={isFollowed}
        onFollow={setIsFollowed}
        onChoose={open}
        isOnMap={view === "map"}
        onMap={(train) => go({ view: "map", train: trainRef(train) })}
        onSignals={(next, train) => go({ ...search, view: "signals", area: next, train: trainRef(train) })}
        onClose={() => {
          setIsFollowed(false);
          go({ ...search, view, train: undefined });
        }}
      />
    </Page>
  );
}
