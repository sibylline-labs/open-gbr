import { ArrowRight, BookmarkCheck, BookmarkPlus, QrCode, Radio, TrainFront } from "lucide-react";
import {
  formatGbp,
  RAILCARDS,
  stationLabel,
  type FareBand,
  type PricedCorridorResult,
  type RailcardSelection,
} from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { CorridorPicker } from "./CorridorPicker.tsx";
import { Badge } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { Card } from "./ui/Card.tsx";
import { MetricStrip } from "./ui/MetricStrip.tsx";
import { SegmentedControl } from "./ui/SegmentedControl.tsx";
import { Select } from "./ui/Select.tsx";

export type DataSourceMode = "gateway-live" | "rail-core-local-fallback";

export interface JourneySearchProps {
  readonly locale: Locale;
  readonly corridorId: string;
  readonly band: FareBand;
  readonly railcard: RailcardSelection;
  readonly priced: PricedCorridorResult;
  readonly dataSource: DataSourceMode;
  readonly savedRecently: boolean;
  readonly onCorridorChange: (id: string) => void;
  readonly onBandChange: (band: FareBand) => void;
  readonly onRailcardChange: (railcard: RailcardSelection) => void;
  readonly onInspectTicket: () => void;
  readonly onSaveOffline: () => void;
}

export function JourneySearch({
  locale,
  corridorId,
  band,
  railcard,
  priced,
  dataSource,
  savedRecently,
  onCorridorChange,
  onBandChange,
  onRailcardChange,
  onInspectTicket,
  onSaveOffline,
}: JourneySearchProps) {
  const {
    corridor,
    throughPence,
    splitTotalPence,
    savingsPence,
    savingsPercent,
    bookingFeePence,
    anytimeReturnBenchmarkPence,
    legs,
    callingPoints,
    splitStations,
    departureTime,
    arrivalTime,
    durationMinutes,
    minFareApplied,
    matchedMaps,
  } = priced;

  const splitStationSet = new Set(splitStations);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
        <div className="flex items-center gap-2">
          <TrainFront aria-hidden="true" className="h-5 w-5 text-gold" />
          <h2 className="font-display text-h3 text-ink">
            {t(locale, "search.heading")}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            icon={
              <Radio
                aria-hidden="true"
                className={`h-3 w-3 shrink-0 ${dataSource === "gateway-live" ? "text-ok" : "text-warn"}`}
              />
            }
          >
            {dataSource === "gateway-live"
              ? t(locale, "hero.gatewayLive")
              : t(locale, "hero.gatewaySeeded")}
          </Badge>
          <span className="font-mono text-micro tabular-nums text-ink-3">
            {corridor.operator} · {departureTime}–{arrivalTime} ({durationMinutes}m)
          </span>
        </div>
      </div>

      <div className="mt-5 space-y-4">
        <CorridorPicker locale={locale} corridorId={corridorId} onChange={onCorridorChange} />
        <Select
          label={t(locale, "search.railcardLabel")}
          value={railcard}
          onChange={onRailcardChange}
          options={RAILCARDS.map((r) => ({
            value: r.id,
            label: locale === "cy-GB" ? r.labelCy : r.labelEn,
          }))}
        />
        <div>
          <p aria-hidden="true" className="mb-1.5 text-micro font-medium text-ink-2">
            {t(locale, "search.bandLabel")}
          </p>
          <SegmentedControl
            stack
            label={t(locale, "search.bandLabel")}
            value={band}
            onChange={onBandChange}
            segments={[
              { value: "anytime", label: t(locale, "search.bandAnytime") },
              { value: "offpeak", label: t(locale, "search.bandOffPeak") },
              { value: "advance", label: t(locale, "search.bandAdvance") },
            ]}
          />
        </div>
      </div>

      {railcard !== "none" ? (
        <p className="mt-3 rounded-sm border border-hairline bg-sunken px-3 py-2 text-micro text-ink-2">
          {t(locale, "search.railcardRuleNote")}
          {minFareApplied ? " (£12.00 floor applied on short legs.)" : ""}
        </p>
      ) : null}

      <div aria-live="polite" className="mt-5 rounded-sm border border-hairline-strong bg-sunken p-4">
        <MetricStrip
          stack
          metrics={[
            {
              label: t(locale, "search.throughFare"),
              value: formatGbp(throughPence),
              tone: "muted",
              struck: savingsPence > 0,
              note:
                anytimeReturnBenchmarkPence !== null
                  ? `${t(locale, "search.anytimeReturnRef")}: ${formatGbp(anytimeReturnBenchmarkPence)}`
                  : null,
            },
            {
              label: t(locale, "search.splitFare"),
              value: formatGbp(splitTotalPence),
              note: matchedMaps.length > 0 ? `NRG Map: ${matchedMaps.join(", ")}` : null,
            },
            {
              label: `${t(locale, "search.youSave")} (${savingsPercent}%)`,
              value: formatGbp(savingsPence),
              tone: "accent",
              note: `${t(locale, "search.bookingFee")}: ${formatGbp(bookingFeePence)}`,
            },
          ]}
        />
      </div>

      <div className="mt-5">
        <p className="text-micro font-medium text-ink-2">
          {t(locale, "search.callingPoints")}
        </p>
        <ol className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-micro">
          {callingPoints.map((crs, idx) => {
            const isSplitBoundary = splitStationSet.has(crs);
            return (
              <li key={`${crs}-${idx}`} className="inline-flex items-center gap-1.5">
                <span
                  className={`rounded-xs px-2 py-0.5 ${
                    isSplitBoundary
                      ? "border border-transparent bg-segment font-semibold text-segment-ink"
                      : "border border-hairline bg-ground text-ink-2"
                  }`}
                >
                  {crs}
                </span>
                {idx < callingPoints.length - 1 ? (
                  <ArrowRight aria-hidden="true" className="h-3 w-3 text-ink-3" />
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>

      <div className="mt-5">
        <h3 className="font-sans text-ui font-semibold text-ink">
          {t(locale, "search.legBreakdown")}
        </h3>
        <ul className="mt-2 divide-y divide-hairline rounded-sm border border-hairline-strong bg-ground">
          {legs.map((leg, idx) => (
            <li
              key={`${leg.from}-${leg.to}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-ui"
            >
              <div className="flex items-center gap-2">
                <span className="rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-micro tabular-nums text-ink-3">
                  #{idx + 1}
                </span>
                <span className="font-medium text-ink">
                  {stationLabel(leg.from, locale)} ({leg.from})
                </span>
                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                <span className="font-medium text-ink">
                  {stationLabel(leg.to, locale)} ({leg.to})
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono tabular-nums">
                <Badge>
                  {leg.ticketType}
                  {leg.restrictionCode ? ` · ${leg.restrictionCode}` : ""}
                </Badge>
                <span className="font-semibold text-ink">
                  {formatGbp(leg.farePence)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={onInspectTicket} className="max-sm:w-full">
          <QrCode aria-hidden="true" className="h-4 w-4" />
          {t(locale, "search.inspectTicket")}
        </Button>
        <Button onClick={onSaveOffline} className="max-sm:w-full">
          {savedRecently ? (
            <BookmarkCheck aria-hidden="true" className="h-4 w-4 text-ok" />
          ) : (
            <BookmarkPlus aria-hidden="true" className="h-4 w-4 text-gold" />
          )}
          {savedRecently ? t(locale, "search.savedOffline") : t(locale, "search.saveOffline")}
        </Button>
      </div>
    </Card>
  );
}
