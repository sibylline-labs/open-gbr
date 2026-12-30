/** The live feed, as React reads it. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { LiveScope } from "@open-gbr/live-rail";
import { createLiveFeed, type LiveFeed, type LivePicture } from "./live-feed.ts";
import { startReplay } from "./live-replay.ts";

const DETAIL_MS = 4_000;
const NOTHING: LivePicture = { snapshot: null, link: "connecting" };
const subscribeToNothing = () => () => {};
const nothing = () => NOTHING;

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
    const opened = createLiveFeed({ startReplay, origin: location.origin });
    const follow = () => (document.hidden ? opened.stop() : opened.start());
    document.addEventListener("visibilitychange", follow);
    setFeed(opened);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      opened.stop();
      setFeed(null);
    };
  }, [isNeeded]);

  // After the feed is made and before it starts, so its first request is for the right scope.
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
