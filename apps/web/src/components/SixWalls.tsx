import { SIX_REAL_WALLS } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { NOTICE_LINK } from "../lib/project-links.ts";
import { SectionHeading } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

export interface SixWallsProps {
  readonly locale: Locale;
}

export function SixWalls({ locale }: SixWallsProps) {
  return (
    <section
      id="six-walls"
      aria-labelledby="walls-heading"
      className="reg-bone border-b border-hairline py-14 lg:py-24"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="walls-heading"
          eyebrow={t(locale, "walls.eyebrow")}
          title={t(locale, "walls.heading")}
          lead={t(locale, "walls.lead")}
          level={2}
        />

        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {SIX_REAL_WALLS.map((wall) => (
            <Card key={wall.number} render={<article />}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold text-accent">WALL 0{wall.number}</span>
                <Badge tone={wall.kind === "commercial" ? "warn" : "accent"}>
                  {wall.kind === "commercial"
                    ? t(locale, "walls.gateCommercial")
                    : t(locale, "walls.gateDomain")}
                </Badge>
              </div>
              <h3 className="mt-3 type-h3 text-ink">
                {locale === "cy-GB" ? wall.titleCy : wall.titleEn}
              </h3>
              <p className="mt-2 text-row text-ink-2">
                {locale === "cy-GB" ? wall.summaryCy : wall.summaryEn}
              </p>
            </Card>
          ))}
        </div>
        <a href={NOTICE_LINK.href} rel="noreferrer" className="mt-8 inline-block text-ui font-semibold text-accent">
          {t(locale, "walls.notice")}
        </a>
      </div>
    </section>
  );
}
