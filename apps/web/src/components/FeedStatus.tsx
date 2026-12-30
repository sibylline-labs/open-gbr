import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { feedStatus, type FeedStatus as Status } from "../lib/feed-status.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import type { UsedFeed } from "../lib/use-live-feed.ts";
import { Badge, type BadgeProps } from "@/components/ui/badge";

const SECOND_MS = 1_000;

/** The word on the badge. Simulated comes first, so an invented train can never stand under "Live". */
function badgeOf({ isSimulated, state, age }: Status, locale: Locale): { readonly tone: BadgeProps["tone"]; readonly text: string } {
  if (state === "connecting") return { tone: "neutral", text: t(locale, "feed.connecting") };
  if (isSimulated) return { tone: "warn", text: t(locale, "feed.simulated") };
  if (state === "fresh") return { tone: "ok", text: t(locale, "feed.fresh", { seconds: age ?? 0 }) };
  return state === "stale"
    ? { tone: "warn", text: t(locale, "feed.stale") }
    : { tone: "danger", text: t(locale, "feed.unavailable") };
}

function warningOf(state: Status["state"], lastGood: number | null, locale: Locale): string | null {
  if (state !== "stale" && state !== "unavailable") return null;
  if (lastGood === null) return t(locale, "feed.offNote");
  const { time } = londonNow(new Date(lastGood));
  return t(locale, state === "stale" ? "feed.staleNote" : "feed.unavailableNote", { time });
}

/** Says whether what is on the screen is live, how old it is, and warns when it can no longer be trusted. */
export function FeedStatus({ locale, live: { feed, picture } }: { readonly locale: Locale; readonly live: UsedFeed }) {
  // The age has to grow by itself, most of all when nothing arrives any more.
  const [, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((seconds) => seconds + 1), SECOND_MS);
    return () => clearInterval(timer);
  }, []);

  const health = picture.link === "connecting" ? null : (picture.snapshot?.feed ?? null);
  const status = feedStatus(health, feed?.now() ?? 0);
  const { tone, text } = badgeOf(status, locale);
  const warning = warningOf(status.state, health?.lastFreshAt ?? null, locale);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge tone={tone} data-feed={status.state}>
          {text}
        </Badge>
        {status.isSimulated && status.state !== "connecting" && (
          <p className="text-ui text-ink-2">{t(locale, "feed.simulatedNote")}</p>
        )}
      </div>
      <div role="status">
        {warning !== null && (
          <p className="flex items-start gap-3 rounded-sm border-2 border-warn bg-panel p-4 text-row text-ink">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warn" />
            <span>
              <strong className="font-semibold">{t(locale, status.state === "stale" ? "feed.stale" : "feed.unavailable")}.</strong> {warning}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
