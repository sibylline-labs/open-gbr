import { ArrowRight, BookmarkCheck, BookmarkPlus, QrCode, Radio, TrainFront } from "lucide-react";
import {
  CORRIDOR_PRESETS,
  formatGbp,
  RAILCARDS,
  stationLabel,
  type FareBand,
  type PricedCorridorResult,
  type RailcardSelection,
} from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";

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
    <div className="lit rounded-xl border border-hairline-strong bg-panel p-6 shadow-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
        <div className="flex items-center gap-2">
          <TrainFront aria-hidden="true" className="h-5 w-5 text-gold" />
          <h2 className="font-display text-h3 font-medium text-ink">
            {t(locale, "search.heading")}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-sunken px-2.5 py-0.5 font-mono text-micro text-ink-2">
            <Radio
              aria-hidden="true"
              className={`h-3 w-3 ${dataSource === "gateway-live" ? "text-ok" : "text-warn"}`}
            />
            <span>
              {dataSource === "gateway-live"
                ? t(locale, "hero.gatewayLive")
                : t(locale, "hero.gatewaySeeded")}
            </span>
          </span>
          <span className="font-mono text-micro tabular-nums text-ink-3">
            {corridor.operator} · {departureTime}–{arrivalTime} ({durationMinutes}m)
          </span>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="corridor-select"
            className="block text-micro font-medium text-ink-2"
          >
            {t(locale, "search.corridorLabel")}
          </label>
          <select
            id="corridor-select"
            aria-label={t(locale, "a11y.corridorSelect")}
            value={corridorId}
            onChange={(e) => onCorridorChange(e.target.value)}
            className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-ground px-3 text-ui text-ink"
          >
            {CORRIDOR_PRESETS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.origin.crs} ({locale === "cy-GB" ? c.origin.nameCy : c.origin.nameEn})
                {" -> "}
                {c.destination.crs} ({locale === "cy-GB" ? c.destination.nameCy : c.destination.nameEn})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="railcard-select"
            className="block text-micro font-medium text-ink-2"
          >
            {t(locale, "search.railcardLabel")}
          </label>
          <select
            id="railcard-select"
            aria-label={t(locale, "a11y.railcardSelect")}
            value={railcard}
            onChange={(e) => onRailcardChange(e.target.value as RailcardSelection)}
            className="mt-1.5 h-11 w-full rounded-lg border border-hairline-strong bg-ground px-3 text-ui text-ink"
          >
            {RAILCARDS.map((r) => (
              <option key={r.id} value={r.id}>
                {locale === "cy-GB" ? r.labelCy : r.labelEn}
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset className="mt-4">
        <legend className="text-micro font-medium text-ink-2">
          {t(locale, "search.bandLabel")}
        </legend>
        <div
          role="group"
          aria-label={t(locale, "a11y.fareClassSelect")}
          className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {(
            [
              ["anytime", "search.bandAnytime"],
              ["offpeak", "search.bandOffPeak"],
              ["advance", "search.bandAdvance"],
            ] as const
          ).map(([value, labelKey]) => (
            <button
              key={value}
              type="button"
              aria-pressed={band === value}
              onClick={() => onBandChange(value)}
              className={`min-h-11 rounded-lg border px-3 py-2 text-left text-ui font-medium transition-colors ${
                band === value
                  ? "border-gold bg-teal text-paper"
                  : "border-hairline-strong bg-ground text-ink-2 hover:text-ink"
              }`}
            >
              {t(locale, labelKey)}
            </button>
          ))}
        </div>
      </fieldset>

      {railcard !== "none" ? (
        <p className="mt-3 rounded-lg border border-hairline bg-sunken px-3 py-2 text-micro text-ink-2">
          {t(locale, "search.railcardRuleNote")}
          {minFareApplied ? " (£12.00 floor applied on short legs.)" : ""}
        </p>
      ) : null}

      <div
        aria-live="polite"
        className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-hairline bg-sunken p-4 sm:grid-cols-3"
      >
        <div>
          <span className="block text-micro text-ink-3">
            {t(locale, "search.throughFare")}
          </span>
          <span
            className={`mt-1 block font-mono text-h3 tabular-nums text-ink-2 ${
              savingsPence > 0 ? "line-through" : ""
            }`}
          >
            {formatGbp(throughPence)}
          </span>
          {anytimeReturnBenchmarkPence !== null ? (
            <span className="mt-0.5 block font-mono text-micro tabular-nums text-ink-3">
              {t(locale, "search.anytimeReturnRef")}: {formatGbp(anytimeReturnBenchmarkPence)}
            </span>
          ) : null}
        </div>

        <div>
          <span className="block text-micro text-ink-3">
            {t(locale, "search.splitFare")}
          </span>
          <span className="mt-1 block font-display text-h2 font-medium tabular-nums text-ink">
            {formatGbp(splitTotalPence)}
          </span>
          {matchedMaps.length > 0 ? (
            <span className="mt-0.5 block font-mono text-micro text-ink-3">
              NRG Map: {matchedMaps.join(", ")}
            </span>
          ) : null}
        </div>

        <div className="rounded-lg border border-hairline bg-panel p-3">
          <span className="block text-micro text-ink-3">
            {t(locale, "search.youSave")}
          </span>
          <span className="mt-0.5 block font-mono text-lead font-semibold tabular-nums text-gold">
            {formatGbp(savingsPence)} ({savingsPercent}%)
          </span>
          <span className="block font-mono text-micro text-ink-3">
            {t(locale, "search.bookingFee")}: {formatGbp(bookingFeePence)}
          </span>
        </div>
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
                  className={`rounded-md px-2 py-0.5 ${
                    isSplitBoundary
                      ? "bg-lime font-semibold text-ink"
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
        <ul className="mt-2 divide-y divide-hairline rounded-lg border border-hairline bg-ground">
          {legs.map((leg, idx) => (
            <li
              key={`${leg.from}-${leg.to}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-ui"
            >
              <div className="flex items-center gap-2">
                <span className="rounded bg-sunken px-1.5 py-0.5 font-mono text-micro tabular-nums text-ink-3">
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
                <span className="rounded-full border border-hairline-strong px-2 py-0.5 text-micro text-ink-2">
                  {leg.ticketType}
                  {leg.restrictionCode ? ` · ${leg.restrictionCode}` : ""}
                </span>
                <span className="font-semibold text-ink">
                  {formatGbp(leg.farePence)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onInspectTicket}
          className="btn-primary"
        >
          <QrCode aria-hidden="true" className="h-4 w-4" />
          <span>{t(locale, "search.inspectTicket")}</span>
        </button>

        <button
          type="button"
          onClick={onSaveOffline}
          className="btn-secondary"
        >
          {savedRecently ? (
            <BookmarkCheck aria-hidden="true" className="h-4 w-4 text-ok" />
          ) : (
            <BookmarkPlus aria-hidden="true" className="h-4 w-4 text-gold" />
          )}
          <span>
            {savedRecently
              ? t(locale, "search.savedOffline")
              : t(locale, "search.saveOffline")}
          </span>
        </button>
      </div>
    </div>
  );
}
