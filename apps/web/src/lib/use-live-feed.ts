/** The live feed, as React reads it. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { LiveScope } from "@open-gbr/live-rail";
import { createLiveFeed, type LiveFeed, type LivePicture } from "./live-feed.ts";
import { startReplay } from "./live-replay.ts";

const DETAIL_MS = 4_000;
/** The track changes only when a train takes a way nobody has seen before. */
const TRACK_MS = 30_000;
const NOTHING: LivePicture = { snapshot: null, link: "connecting" };
const subscribeToNothing = () => () => {};
const nothing = () => NOTHING;

let opened: LiveFeed | null = null;
/** One feed for as long as the page is open. It has to remember that the service has answered, or an outage would bring in the replay. */
const openFeed = (): LiveFeed => (opened ??= createLiveFeed({ startReplay, origin: location.origin }));

export interface UsedFeed {
  /** `null` until the page runs in a browser, and while nothing on it needs the feed. */
  readonly feed: LiveFeed | null;
  readonly picture: LivePicture;
}

/** Follows the feed while `scope` is not `null` and the page can be seen. Give it the same `scope` object until it changes. */
export function useLiveFeed(scope: LiveScope | null): UsedFeed {
  const [feed, setFeed] = useState<LiveFeed | null>(null);
  const isNeeded = scope !== null;

  useEffect(() => {
    if (!isNeeded) return undefined;
    const used = openFeed();
    const follow = () => (document.hidden ? used.stop() : used.start());
    document.addEventListener("visibilitychange", follow);
    setFeed(used);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      used.stop();
      setFeed(null);
    };
  }, [isNeeded]);

  // Before the feed starts, so its first request is for the right scope.
  useEffect(() => {
    if (!feed || scope === null) return;
    feed.setScope(scope);
    if (!document.hidden) feed.start();
  }, [feed, scope]);

  const picture = useSyncExternalStore(feed?.subscribe ?? subscribeToNothing, feed?.getPicture ?? nothing, nothing);
  return { feed, picture };
}

/** Everything known about one train, read again every few seconds. `null` once it is no longer running. */
export const useTrainDetail = ({ feed, picture }: UsedFeed, id: string | null) =>
  useQuery({
    queryKey: ["live-train", id, picture.link === "replay"],
    enabled: feed !== null && id !== null && picture.snapshot !== null,
    staleTime: 0,
    refetchInterval: DETAIL_MS,
    queryFn: () => feed!.readTrain(id!),
  });

/** The track in a signalling area. `null` while no train has been seen there. */
export const useArea = ({ feed, picture }: UsedFeed, area: string) =>
  useQuery({
    queryKey: ["live-area", area, picture.link === "replay"],
    enabled: feed !== null && picture.snapshot !== null,
    staleTime: TRACK_MS,
    refetchInterval: TRACK_MS,
    queryFn: () => feed!.readArea(area),
  });
