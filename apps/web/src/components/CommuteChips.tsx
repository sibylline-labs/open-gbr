import { Search } from "lucide-react";
import type { SavedCommute } from "../../../accounts/src/contract.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { commuteName } from "../lib/saved.ts";
import { stationName } from "../lib/stations.ts";
import { useSavedCommutes } from "../lib/use-saved.ts";

export interface CommuteChipsProps {
  readonly locale: Locale;
  readonly onPick: (commute: SavedCommute) => void;
  readonly className?: string;
}

/** A signed-in passenger's saved commutes, each one tap away. Nothing for anyone else. */
export function CommuteChips({ locale, onPick, className }: CommuteChipsProps) {
  const { data: commutes } = useSavedCommutes();
  if (commutes === undefined || commutes.length === 0) return null;
  const nameOf = (crs: string) => stationName(crs, locale);
  return (
    <section aria-labelledby="commute-chips-heading" {...(className === undefined ? {} : { className })}>
      <h2 id="commute-chips-heading" className="type-h3 text-ink">
        {t(locale, "saved.commutes.heading")}
      </h2>
      <ul className="mt-3 flex list-none flex-wrap gap-2 p-0">
        {commutes.map((commute) => (
          <li key={commute.id} className="max-sm:w-full">
            <button
              type="button"
              onClick={() => onPick(commute)}
              aria-label={t(locale, "saved.commutes.search", {
                name: commuteName(commute, nameOf),
                from: nameOf(commute.originCrs),
                to: nameOf(commute.destCrs),
              })}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm py-2 max-sm:w-full max-sm:justify-between border border-hairline-strong bg-panel px-4 text-row font-medium text-ink hover:border-ink"
            >
              <span className="grid text-left">
                <span className="wrap-anywhere">{commuteName(commute, nameOf)}</span>
                {commute.label !== "" && (
                  <span className="text-ui font-normal text-ink-2">
                    {nameOf(commute.originCrs)} {"\u2192"} {nameOf(commute.destCrs)}
                  </span>
                )}
              </span>
              <Search aria-hidden="true" className="size-4 shrink-0 text-accent" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
