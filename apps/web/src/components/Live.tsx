import { useNavigate } from "@tanstack/react-router";
import type { LiveScope, LiveTrain } from "@open-gbr/live-rail";
import { useEffect, useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import { liveView, type LiveSearch, type LiveView } from "../lib/live-search.ts";
import { isHeadcode, trainRef, trainsNamed } from "../lib/live-trains.ts";
import { GREAT_BRITAIN } from "../lib/map-scope.ts";
import { useLiveFeed, useTrainDetail } from "../lib/use-live-feed.ts";
import { useApp } from "./AppState.tsx";
import { CommuteChips } from "./CommuteChips.tsx";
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
  /** The part of the country the map is on. */
  const [mapScope, setMapScope] = useState(GREAT_BRITAIN);
  // Only a picture of the whole country can say which train has a headcode.
  const isSought = name !== null && isHeadcode(name) && known?.name !== name;
  const scope = useMemo<LiveScope | null>(() => {
    // Boards come from another feed.
    if (view === "board") return null;
    if (isSought) return GREAT_BRITAIN;
    if (view === "map") return mapScope;
    return area === undefined ? GREAT_BRITAIN : { kind: "area", area };
  }, [view, area, isSought, mapScope]);
  const live = useLiveFeed(scope);
  const { snapshot } = live.picture;
  // Others may have the same headcode, so once one is chosen it is known by its id.
  const knownId = known?.name === name ? known?.id : null;
  const canName = snapshot !== null && (!isSought || snapshot.scope.kind === "gb");
  const named = name !== null && canName ? trainsNamed(snapshot.trains, knownId ?? name) : [];
  const chosen = named.length === 1 ? named[0]! : null;
  if (name !== null && chosen && (known?.name !== name || known.id !== chosen.id)) setKnown({ name, id: chosen.id });
  else if (isSought && named.length === 0 && canName) setKnown({ name, id: null });

  // A picture of one place loses a train that has left it. The feed still knows the train by its id.
  const id = named.length > 1 || isSought ? null : (chosen?.id ?? knownId ?? name);
  const { data: detail } = useTrainDetail(live, id);
  // Two records of one train may turn out to be the same, and one id then goes. The headcode finds the other.
  if (knownId != null && !chosen && detail === null && isHeadcode(name!)) setKnown(null);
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
      <CommuteChips
        locale={locale}
        className="mb-6"
        onPick={({ originCrs, destCrs }) => go({ view: "board", station: originCrs, to: destCrs })}
      />
      <Tabs<LiveView>
        label={t(locale, "live.views")}
        value={view}
        onValueChange={(next) =>
          go(
            next === "board"
              ? {
                  view: "board",
                  ...(search.station ? { station: search.station } : {}),
                  ...(search.to ? { to: search.to } : {}),
                }
              : { ...search, view: next },
          )
        }
        onReselect={(same) => {
          setIsFollowed(false);
          go(same === "board" ? {} : { view: same });
        }}
        items={[
          { value: "board", label: t(locale, "live.viewBoard"), panel: <LiveBoards search={search} /> },
          {
            value: "map",
            label: t(locale, "live.viewMap"),
            panel: (
              <div className="grid gap-5">
                <FeedStatus locale={locale} live={live} />
                <LiveMap
                  locale={locale}
                  live={live}
                  chosen={current ?? null}
                  isFollowed={isFollowed}
                  area={area}
                  scope={mapScope}
                  onScope={setMapScope}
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
