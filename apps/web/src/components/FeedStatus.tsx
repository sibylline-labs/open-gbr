import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { pictureStatus, type FeedStatus as Status } from "../lib/feed-status.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import type { UsedFeed } from "../lib/use-live-feed.ts";
import { Badge, type BadgeProps } from "@/components/ui/badge";

const CHECK_MS = 15_000;

export interface FeedStatusProps {
  readonly locale: Locale;
  readonly live: UsedFeed;
}

/** The word on the badge. Simulated comes first, so an invented train can never stand under "Live". */
function badgeOf({ isSimulated, state, age }: Status, locale: Locale): { readonly tone: BadgeProps["tone"]; readonly text: string } {
  if (isSimulated) return { tone: "warn", text: t(locale, "feed.simulated") };
  if (state === "connecting") return { tone: "warn", text: t(locale, "feed.refreshingNow") };
  if (state === "fresh") return { tone: "ok", text: t(locale, "feed.fresh") };
  if (state === "stale") {
    const text =
      age !== null && age >= 60
        ? t(locale, "feed.refreshing", { minutes: Math.floor(age / 60) })
        : t(locale, "feed.refreshingNow");
    return { tone: "warn", text };
  }
  return { tone: "danger", text: t(locale, "feed.unavailable") };
}

function warningOf({ isSimulated, state }: Status, lastGood: number | null, locale: Locale): { readonly title: string; readonly text: string } | null {
  if (state !== "stale" && state !== "unavailable") return null;
  const title = t(locale, state === "stale" ? "feed.stale" : "feed.unavailable");
  if (lastGood === null) return { title, text: t(locale, "feed.offNote") };
  const { time } = londonNow(new Date(lastGood));
  if (isSimulated) return { title: t(locale, "feed.replayStopped"), text: t(locale, "feed.replayNote", { time }) };
  return { title, text: t(locale, state === "stale" ? "feed.staleNote" : "feed.unavailableNote", { time }) };
}

function useStatus({ feed, picture }: UsedFeed): Status {
  // Check periodically so silence still turns the badge to refreshing without ticking every second.
  const [, setTicks] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTicks((ticks) => ticks + 1), CHECK_MS);
    return () => clearInterval(timer);
  }, []);
  return pictureStatus(picture, feed?.now() ?? 0);
}

/** Whether what is on the screen is live, refreshing, or unavailable, in a word or two. */
export function FeedBadge({ locale, live }: FeedStatusProps) {
  const status = useStatus(live);
  const { tone, text } = badgeOf(status, locale);
  return (
    <Badge tone={tone} data-feed={status.state}>
      {text}
    </Badge>
  );
}

/** Why it cannot be trusted. Nothing while it can. */
export function FeedWarning({ locale, live }: FeedStatusProps) {
  const warning = warningOf(useStatus(live), live.picture.snapshot?.feed.lastFreshAt ?? null, locale);
  if (warning === null) return null;
  return (
    <p className="flex items-start gap-3 rounded-sm border-2 border-warn bg-panel p-4 text-row text-ink">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warn" />
      <span>
        <strong className="font-semibold">{warning.title}.</strong> {warning.text}
      </span>
    </p>
  );
}

/** All that can be said about the feed. It reads itself out when there is something to warn about. */
export function FeedStatus({ locale, live }: FeedStatusProps) {
  const { isSimulated } = useStatus(live);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <FeedBadge locale={locale} live={live} />
        {isSimulated && <p className="text-ui text-ink-2">{t(locale, "feed.simulatedNote")}</p>}
      </div>
      <div role="status">
        <FeedWarning locale={locale} live={live} />
      </div>
    </div>
  );
}
