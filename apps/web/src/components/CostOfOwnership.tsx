import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Mail } from "lucide-react";
import { useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import {
  CHECKLIST_ROWS,
  LEGACY_BLOAT_TAXES,
  pick,
  SCALE_TIERS,
  TCO_POSTURES,
  TCO_SOURCES,
  TEN_YEAR_STACKUP,
  type TcoPosture,
} from "../lib/tco-model.ts";
import { useApp } from "./AppState.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { SectionHeading } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { MetricStrip } from "@/components/ui/metric-strip";
import { SegmentedControl } from "@/components/ui/segmented-control";

function ChecklistTable({ posture, locale }: { readonly posture: TcoPosture; readonly locale: Locale }) {
  return (
    <ScrollRegion label={t(locale, "tco.checklistTitle")} className="mt-6 rounded-sm border border-hairline bg-panel">
      <table className="w-full min-w-[46rem] border-collapse text-left">
        <thead>
          <tr className="border-b border-hairline-strong bg-sunken">
            <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
              {t(locale, "tco.colDemand")}
            </th>
            <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
              {t(locale, "tco.colStack")}
            </th>
            <th scope="col" className="px-4 py-3 text-right type-eyebrow text-ink-2">
              {t(locale, "tco.colAnnualUsd")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {CHECKLIST_ROWS.map((row) => (
            <tr key={row.id} className="align-top">
              <th scope="row" className="px-4 py-3.5 text-row font-semibold text-ink">
                {pick(locale, row.demand)}
              </th>
              <td className="px-4 py-3.5">
                <p className="text-row text-ink">{pick(locale, row.stack)}</p>
                <p className="mt-1 text-micro text-ink-2">{pick(locale, row.note)}</p>
              </td>
              <td className="px-4 py-3.5 text-right font-mono text-code font-semibold whitespace-nowrap tabular-nums text-accent">
                {posture === "gold" ? row.goldUsd : row.standardUsd}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function ScalePanel({ locale }: { readonly locale: Locale }) {
  return (
    <div className="grid gap-6">
      <Card render={<section />} aria-label={t(locale, "tco.scaleDemandTitle")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="type-h3 text-ink">{t(locale, "tco.scaleDemandTitle")}</h3>
          <Badge tone="accent">ORR FY 2024–25</Badge>
        </div>
        <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.scaleDemandBody")}</p>
        <MetricStrip
          stack
          className="mt-5 sm:grid-cols-2 lg:grid-cols-4"
          metrics={[
            {
              label: t(locale, "tco.demandJourneys"),
              value: "1.73B / yr",
              note: t(locale, "tco.demandJourneysNote"),
            },
            {
              label: t(locale, "tco.demandAvg"),
              value: "10\u201316 TPS",
              note: t(locale, "tco.demandAvgNote"),
              tone: "accent",
            },
            {
              label: t(locale, "tco.demandPeak"),
              value: "80\u2013150 TPS",
              note: t(locale, "tco.demandPeakNote"),
            },
            {
              label: t(locale, "tco.demandSpike"),
              value: "300\u2013500 TPS",
              note: t(locale, "tco.demandSpikeNote"),
              tone: "warn",
            },
          ]}
        />
      </Card>

      <Card render={<section />} aria-label={t(locale, "tco.scaleTiersTitle")}>
        <h3 className="type-h3 text-ink">{t(locale, "tco.scaleTiersTitle")}</h3>
        <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.scaleTiersLead")}</p>
        <ScrollRegion label={t(locale, "tco.scaleTiersTitle")} className="mt-4 rounded-sm border border-hairline">
          <table className="w-full min-w-[46rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-hairline-strong bg-sunken">
                <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
                  {t(locale, "tco.colTier")}
                </th>
                <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
                  {t(locale, "tco.colReadQps")}
                </th>
                <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
                  {t(locale, "tco.colWriteTps")}
                </th>
                <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
                  {t(locale, "tco.colGbCost")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {SCALE_TIERS.map((row) => (
                <tr key={row.tier.en} className="align-top">
                  <th scope="row" className="px-4 py-3.5 text-row font-semibold text-ink">
                    <p>{pick(locale, row.tier)}</p>
                    <p className="mt-1 font-normal text-micro text-ink-2">{pick(locale, row.shape)}</p>
                  </th>
                  <td className="px-4 py-3.5 font-mono text-code whitespace-nowrap tabular-nums text-ink">
                    {row.readQps}
                  </td>
                  <td className="px-4 py-3.5 font-mono text-code font-semibold whitespace-nowrap tabular-nums text-accent">
                    {row.writeTps}
                  </td>
                  <td className="px-4 py-3.5">
                    <p className="font-mono text-code font-semibold tabular-nums text-ink">{row.gbVolumeCost}</p>
                    <p className="mt-1 text-micro text-ink-2">{pick(locale, row.sustainedMaxNote)}</p>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      </Card>
    </div>
  );
}

function UptimePanel({ locale }: { readonly locale: Locale }) {
  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card render={<article />}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 text-ink">{t(locale, "tco.uptimeSeriesTitle")}</h3>
            <Badge tone="warn">{t(locale, "tco.uptimeSeriesBadge")}</Badge>
          </div>
          <p className="mt-2 text-row text-ink-2">{t(locale, "tco.uptimeSeriesBody")}</p>
          <ul className="mt-4 grid list-disc gap-2 pl-5 text-micro text-ink-2">
            <li>{t(locale, "tco.uptimeCf1")}</li>
            <li>{t(locale, "tco.uptimeCf2")}</li>
            <li>{t(locale, "tco.uptimeCf3")}</li>
            <li>{t(locale, "tco.uptimePs1")}</li>
          </ul>
        </Card>

        <Card render={<article />}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 text-ink">{t(locale, "tco.uptimeParallelTitle")}</h3>
            <Badge tone="ok">{t(locale, "tco.uptimeParallelBadge")}</Badge>
          </div>
          <p className="mt-2 text-row text-ink-2">{t(locale, "tco.uptimeParallelBody")}</p>
          <ul className="mt-4 grid list-disc gap-2 pl-5 text-micro text-ink-2">
            <li>{t(locale, "tco.uptimeFix1")}</li>
            <li>{t(locale, "tco.uptimeFix2")}</li>
            <li>{t(locale, "tco.uptimeFix3")}</li>
            <li>{t(locale, "tco.uptimeFix4")}</li>
          </ul>
        </Card>
      </div>

      <Card on="night" render={<section />} aria-label={t(locale, "tco.offlineTitle")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="type-h3 text-ink">{t(locale, "tco.offlineTitle")}</h3>
          <Badge tone="accent">RSPS3001 v03-00</Badge>
        </div>
        <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.offlineBody")}</p>
      </Card>
    </div>
  );
}

function BloatPanel({ locale }: { readonly locale: Locale }) {
  return (
    <div className="grid gap-6">
      <Card render={<section />} aria-label={t(locale, "tco.stackupTitle")}>
        <h3 className="type-h3 text-ink">{t(locale, "tco.stackupTitle")}</h3>
        <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.stackupLead")}</p>
        <ScrollRegion label={t(locale, "tco.stackupTitle")} className="mt-4 rounded-sm border border-hairline">
          <table className="w-full min-w-[44rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-hairline-strong bg-sunken">
                <th scope="col" className="px-4 py-3 type-eyebrow text-ink-2">
                  {t(locale, "tco.colBucket")}
                </th>
                <th scope="col" className="px-4 py-3 text-right type-eyebrow text-ink-2">
                  {t(locale, "tco.colAnnualGbp")}
                </th>
                <th scope="col" className="px-4 py-3 text-right type-eyebrow text-ink-2">
                  {t(locale, "tco.colTenYearGbp")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {TEN_YEAR_STACKUP.map((row) => (
                <tr key={row.item.en} className="align-top">
                  <th scope="row" className="px-4 py-3.5 text-row font-semibold text-ink">
                    <p>{pick(locale, row.item)}</p>
                    <p className="mt-1 font-normal text-micro text-ink-2">{pick(locale, row.basis)}</p>
                  </th>
                  <td className="px-4 py-3.5 text-right font-mono text-code whitespace-nowrap tabular-nums text-ink">
                    {row.annual}
                  </td>
                  <td
                    className={`px-4 py-3.5 text-right font-mono text-code font-semibold whitespace-nowrap tabular-nums ${
                      row.tone === "warn" ? "text-danger" : row.tone === "accent" ? "text-accent" : "text-ink"
                    }`}
                  >
                    {row.tenYear}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
        <p className="mt-4 rounded-sm border border-hairline bg-sunken p-3.5 text-micro text-ink-2">
          <strong className="font-semibold text-ink">{t(locale, "tco.govPayTitle")}</strong>{" "}
          {t(locale, "tco.govPayNote")}
        </p>
      </Card>

      <div>
        <h3 className="type-h3 text-ink">{t(locale, "tco.bloatTitle")}</h3>
        <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.bloatLead")}</p>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {LEGACY_BLOAT_TAXES.map((tax) => (
            <Card key={tax.number} render={<article />}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold text-accent">{tax.number}</span>
                <div className="flex flex-wrap gap-1.5">
                  <Badge tone="danger">{tax.legacyCost}</Badge>
                  <Badge tone="ok">{tax.modernCost}</Badge>
                </div>
              </div>
              <h4 className="mt-3 type-h3 text-ink">{pick(locale, tax.title)}</h4>
              <p className="mt-2 text-row text-ink-2">{pick(locale, tax.explanation)}</p>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CostOfOwnership() {
  const { locale } = useApp();
  const [posture, setPosture] = useState<TcoPosture>("gold");
  const active = TCO_POSTURES[posture];

  return (
    <>
      <section aria-labelledby="tco-heading" className="reg-bone border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="tco-heading"
            eyebrow={t(locale, "tco.eyebrow")}
            title={t(locale, "tco.heading")}
            lead={t(locale, "tco.lead")}
            level={1}
          />
          <MetricStrip
            stack
            className="mt-8 sm:grid-cols-2 lg:grid-cols-4"
            metrics={[
              {
                label: t(locale, "tco.metricCeiling"),
                value: "\u00a3804m",
                note: t(locale, "tco.metricCeilingNote"),
              },
              {
                label: t(locale, "tco.metricInfra"),
                value: active.tenYearGbp,
                note: `${active.annualGbp} \u00b7 ${active.ceilingShare}`,
                tone: "accent",
              },
              {
                label: t(locale, "tco.metricAllIn"),
                value: active.allInTenYearGbp,
                note: t(locale, "tco.metricAllInNote"),
                tone: "accent",
              },
              {
                label: t(locale, "tco.metricGap"),
                value: "\u00a3500m+",
                note: t(locale, "tco.metricGapNote"),
                tone: "warn",
              },
            ]}
          />
        </div>
      </section>

      <section aria-labelledby="checklist-heading" className="border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="type-eyebrow eyebrow-dot mb-2 text-ink-3">{t(locale, "tco.checklistEyebrow")}</p>
              <h2 id="checklist-heading" className="type-h2 text-ink">
                {t(locale, "tco.checklistTitle")}
              </h2>
              <p className="mt-2 max-w-copy text-lead text-ink-2">{t(locale, "tco.checklistLead")}</p>
            </div>
            <SegmentedControl<TcoPosture>
              aria-label={t(locale, "tco.postureLabel")}
              value={posture}
              onValueChange={setPosture}
              options={[
                { value: "standard", label: pick(locale, TCO_POSTURES.standard.label) },
                { value: "gold", label: pick(locale, TCO_POSTURES.gold.label) },
              ]}
            />
          </div>

          <Card tone="sunken" className="mt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="type-h3 tabular-nums text-accent">{active.annualGbp}</span>
                <span className="font-mono text-code tabular-nums text-ink-2">({active.annualUsd})</span>
              </div>
              <Badge tone="ok">{pick(locale, active.badge)}</Badge>
            </div>
            <p className="mt-2 max-w-copy text-row text-ink">{pick(locale, active.summary)}</p>
            <p className="mt-1.5 text-micro text-ink-2">{pick(locale, active.rpoRto)}</p>
          </Card>

          <ChecklistTable posture={posture} locale={locale} />
        </div>
      </section>

      <section id="scale" aria-labelledby="scale-heading" className="reg-bone border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="scale-heading"
            eyebrow={t(locale, "tco.scaleEyebrow")}
            title={t(locale, "tco.tabScale")}
            lead={t(locale, "tco.scaleSectionLead")}
            level={2}
          />
          <div className="mt-8">
            <ScalePanel locale={locale} />
          </div>
        </div>
      </section>

      <section id="uptime" aria-labelledby="uptime-heading" className="border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="uptime-heading"
            eyebrow={t(locale, "tco.uptimeEyebrow")}
            title={t(locale, "tco.tabUptime")}
            lead={t(locale, "tco.uptimeSectionLead")}
            level={2}
          />
          <div className="mt-8">
            <UptimePanel locale={locale} />
          </div>
        </div>
      </section>

      <section id="where-it-goes" aria-labelledby="bloat-heading" className="reg-bone border-b border-hairline py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <SectionHeading
            id="bloat-heading"
            eyebrow={t(locale, "tco.bloatEyebrow")}
            title={t(locale, "tco.tabBloat")}
            lead={t(locale, "tco.bloatSectionLead")}
            level={2}
          />
          <div className="mt-8">
            <BloatPanel locale={locale} />
          </div>
        </div>
      </section>

      <section aria-labelledby="sources-heading" className="py-12 lg:py-16">
        <div className="mx-auto max-w-site px-4 sm:px-6">
          <h2 id="sources-heading" className="type-h3 text-ink">
            {t(locale, "tco.sourcesTitle")}
          </h2>
          <Disclosure summary={t(locale, "tco.sourcesToggle")} className="mt-3">
            <p className="max-w-copy text-row text-ink-2">{t(locale, "tco.sourcesNote")}</p>
            <ul className="mt-4 divide-y divide-hairline border-t border-hairline">
              {TCO_SOURCES.map((source) => (
                <li key={source.href}>
                  <a
                    href={source.href}
                    rel="noreferrer"
                    className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-2 text-ui font-medium text-ink no-underline"
                  >
                    <span>
                      {source.label}
                      <span className="mt-0.5 block text-micro font-normal text-ink-2">
                        {pick(locale, source.note)}
                      </span>
                    </span>
                    <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-accent" />
                  </a>
                </li>
              ))}
            </ul>
          </Disclosure>

          <Card render={<aside />} aria-labelledby="tco-protest-heading" className="mt-8 border-accent">
            <h3 id="tco-protest-heading" className="type-h3 text-ink">
              {t(locale, "tco.protestHeading")}
            </h3>
            <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "tco.protestBody")}</p>
            <div className="mt-4">
              <Link to="/open-letter" className={buttonVariants()}>
                <Mail aria-hidden="true" className="size-4" />
                {t(locale, "tco.protestCta")}
              </Link>
            </div>
          </Card>
        </div>
      </section>
    </>
  );
}
