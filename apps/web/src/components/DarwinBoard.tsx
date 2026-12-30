import { Clock, Radio } from "lucide-react";
import {
  formatGbp,
  type DepartureBoardRow,
  type PricedCorridorResult,
} from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import type { DataSourceMode } from "./JourneySearch.tsx";

export interface DarwinBoardProps {
  readonly locale: Locale;
  readonly priced: PricedCorridorResult;
  readonly departures?: readonly DepartureBoardRow[] | null;
  readonly dataSource: DataSourceMode;
}

export function DarwinBoard({ locale, priced, departures, dataSource }: DarwinBoardProps) {
  const { corridor } = priced;
  const rows = departures && departures.length > 0 ? departures : priced.departuresWithRepay;

  return (
    <aside
      aria-label={t(locale, "darwin.heading")}
      className="reg-night specimen-reticles rounded-xl border border-hairline-strong p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
        <div>
          <p className="eyebrow eyebrow-dot">{t(locale, "darwin.eyebrow")}</p>
          <h2 className="mt-1.5 font-display text-h3 font-medium text-ink">
            {t(locale, "darwin.heading")}
          </h2>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-panel px-3 py-1 font-mono text-micro text-gold">
          <Radio aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{corridor.scheme.toUpperCase()}</span>
        </span>
      </div>

      <p className="mt-3 font-mono text-micro text-ink-3">
        {corridor.origin.crs} {"->"} {corridor.destination.crs} · {corridor.operator} ·{" "}
        {dataSource === "gateway-live"
          ? t(locale, "hero.gatewayLive")
          : t(locale, "hero.gatewaySeeded")}
      </p>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-left font-mono text-code tabular-nums">
          <thead>
            <tr className="border-b border-hairline-strong text-micro text-ink-3">
              <th scope="col" className="py-2 pr-3 font-medium">
                {t(locale, "darwin.colTime")}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t(locale, "darwin.colDest")}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t(locale, "darwin.colPlat")}
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                {t(locale, "darwin.colStatus")}
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                {t(locale, "darwin.colRepay")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {rows.map((dep) => {
              const statusText =
                dep.status === "on-time"
                  ? t(locale, "darwin.onTime")
                  : dep.status === "cancelled"
                    ? t(locale, "darwin.cancelled")
                    : dep.delayMinutes !== null
                      ? `${t(locale, "darwin.delayed")} +${dep.delayMinutes}m`
                      : t(locale, "darwin.delayed");

              const statusColor =
                dep.status === "on-time"
                  ? "text-ok"
                  : dep.status === "cancelled"
                    ? "text-danger"
                    : "text-warn";

              return (
                <tr key={dep.serviceId} className="align-top">
                  <td className="py-3 pr-3 font-semibold text-ink">
                    <div>{dep.scheduledTime}</div>
                    <div className="text-micro text-ink-3">{dep.serviceId}</div>
                  </td>
                  <td className="py-3 pr-3">
                    <div className="text-ink">
                      {dep.destinationName ||
                        (locale === "cy-GB"
                          ? corridor.destination.nameCy
                          : corridor.destination.nameEn)}
                    </div>
                    <div className="text-micro text-ink-3">{dep.callingSummary}</div>
                  </td>
                  <td className="py-3 pr-3 text-ink-2">{dep.platform}</td>
                  <td className={`py-3 pr-3 font-medium ${statusColor}`}>
                    {statusText}
                  </td>
                  <td className="py-3 text-right">
                    {dep.delayRepay === null ? (
                      <span className="text-micro text-ink-3">
                        {t(locale, "darwin.claimTbc")}
                      </span>
                    ) : dep.delayRepay.eligible ? (
                      <div>
                        <span className="font-semibold text-gold">
                          {formatGbp(dep.delayRepay.refundPence)}
                        </span>
                        <div className="text-micro text-ink-3">
                          {dep.delayRepay.percentage}% ({dep.delayRepay.bandMinutes}m)
                        </div>
                      </div>
                    ) : (
                      <span className="text-micro text-ink-3">
                        {t(locale, "darwin.notEligible")}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center gap-2 border-t border-hairline pt-3 font-mono text-micro text-ink-3">
        <Clock aria-hidden="true" className="h-3.5 w-3.5 text-gold" />
        <span>
          {t(locale, "darwin.schemeLabel")}: {corridor.scheme.toUpperCase()} ·{" "}
          15/30/60/120m integer-pence passenger-favouring rounding
        </span>
      </div>
    </aside>
  );
}
