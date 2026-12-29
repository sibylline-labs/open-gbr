import { SIX_REAL_WALLS } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";

export interface SixWallsProps {
  readonly locale: Locale;
}

export function SixWalls({ locale }: SixWallsProps) {
  return (
    <section
      id="six-walls"
      aria-labelledby="walls-heading"
      className="reg-bone scroll-mt-20 border-b border-hairline py-20 lg:py-24"
    >
      <div className="mx-auto max-w-wide px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <p className="eyebrow eyebrow-dot">{t(locale, "walls.eyebrow")}</p>
            <h2 id="walls-heading" className="mt-2 font-display text-h2 text-ink">
              {t(locale, "walls.heading")}
            </h2>
          </div>
          <div className="lg:col-span-7 lg:self-end">
            <p className="max-w-copy text-lead text-ink-2">
              {t(locale, "walls.lead")}
            </p>
          </div>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {SIX_REAL_WALLS.map((wall) => (
            <article
              key={wall.number}
              className="lit flex flex-col justify-between rounded-xl border border-hairline-strong bg-panel p-5"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-micro font-semibold text-gold">
                    WALL 0{wall.number}
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-mono text-micro ${
                      wall.kind === "commercial"
                        ? "border-warn/40 bg-sunken text-warn"
                        : "border-gold/35 bg-sunken text-gold"
                    }`}
                  >
                    {wall.kind === "commercial"
                      ? t(locale, "walls.gateCommercial")
                      : t(locale, "walls.gateDomain")}
                  </span>
                </div>
                <h3 className="mt-3 font-display text-lead font-medium text-ink">
                  {locale === "cy-GB" ? wall.titleCy : wall.titleEn}
                </h3>
                <p className="mt-2 text-ui text-ink-2">
                  {locale === "cy-GB" ? wall.summaryCy : wall.summaryEn}
                </p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
