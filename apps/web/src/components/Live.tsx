import { useNavigate } from "@tanstack/react-router";
import type { LiveScope, LiveTrain } from "@open-gbr/live-rail";
import { useEffect, useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import { liveView, type LiveSearch, type LiveView } from "../lib/live-search.ts";
import { isHeadcode, trainRef, trainsNamed } from "../lib/live-trains.ts";
import { useLiveFeed, useTrainDetail } from "../lib/use-live-feed.ts";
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
  /** The train the address was last seen to name. `id` is `null` when none was running. */
  const [known, setKnown] = useState<{ readonly name: string; readonly id: string | null } | null>(null);
  // Only a picture of the whole country can say which train has a headcode.
  const isSought = name !== null && isHeadcode(name) && known?.name !== name;
  const scope = useMemo<LiveScope | null>(() => {
    // Boards come from another feed.
    if (view === "board") return null;
    return view === "signals" && area !== undefined && !isSought ? { kind: "area", area } : { kind: "gb" };
  }, [view, area, isSought]);
  const live = useLiveFeed(scope);
  const { snapshot } = live.picture;
  const named = name === null ? [] : trainsNamed(snapshot?.trains ?? [], name);
  const chosen = named.length === 1 ? named[0]! : null;
  if (name !== null && chosen && (known?.name !== name || known.id !== chosen.id)) setKnown({ name, id: chosen.id });
  else if (isSought && named.length === 0 && snapshot?.scope.kind === "gb") setKnown({ name, id: null });

  // A picture of one area loses a train that has left it. The feed still knows the train by its id.
  const id = named.length > 1 || isSought ? null : (chosen?.id ?? (known?.name === name ? known.id : null) ?? name);
  const { data: detail } = useTrainDetail(live, id);
  const current = chosen ?? (snapshot && named.length === 0 ? detail : null);
  // A link to a train opens already following it.
  const [isFollowed, setIsFollowed] = useState(name !== null);

  const go = (next: LiveSearch): void => void navigate({ to: "/live", search: next, replace: true, resetScroll: false });
  const open = (train: LiveTrain): void => {
    setIsFollowed(false);
    go({ ...search, view, train: trainRef(train) });
  };

  // The address follows a followed train into its next signalling area, and the diagram follows the address.
  const onward = view === "signals" && isFollowed ? current?.berths[0]?.area : undefined;
  useEffect(() => {
    if (onward !== undefined && onward !== area) go({ ...search, area: onward });
  }, [onward, area]);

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
                  onArea={(next) => {
                    // The train may be somewhere else, and would take the visitor back there.
                    setIsFollowed(false);
                    go({ ...search, view: "signals", area: next });
                  }}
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
                  chosen={id ?? name}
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
        id={id}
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
