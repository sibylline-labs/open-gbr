import { Clock, Radio } from "lucide-react";
import {
  formatGbp,
  type DepartureBoardRow,
  type PricedCorridorResult,
} from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import type { DataSourceMode } from "./JourneySearch.tsx";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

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
    <Card on="night" render={<aside />} className="specimen-reticles" aria-label={t(locale, "darwin.heading")}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
        <div>
          <p className="type-eyebrow eyebrow-dot text-ink-3">{t(locale, "darwin.eyebrow")}</p>
          <h2 className="mt-1.5 type-h3 text-ink">
            {t(locale, "darwin.heading")}
          </h2>
        </div>
        <Badge tone="accent">
          <Radio aria-hidden="true" />
          {corridor.scheme.toUpperCase()}
        </Badge>
      </div>

      <p className="mt-3 font-mono text-micro text-ink-3">
        {corridor.origin.crs} {"->"} {corridor.destination.crs} · {corridor.operator} ·{" "}
        {dataSource === "gateway-live"
          ? t(locale, "hero.gatewayLive")
          : t(locale, "hero.gatewaySeeded")}
      </p>

      <div className="mt-4">
        <table className="w-full border-collapse text-left font-mono text-micro tabular-nums sm:text-code">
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
                <tbody key={dep.serviceId} className="border-b border-hairline last:border-b-0">
                  <tr className="align-baseline">
                    <td className="pt-3 pr-3 font-semibold text-ink">{dep.scheduledTime}</td>
                    <td className="pt-3 pr-3 font-sans font-medium text-ink">
                      {dep.destinationName ||
                        (locale === "cy-GB"
                          ? corridor.destination.nameCy
                          : corridor.destination.nameEn)}
                    </td>
                    <td className="pt-3 pr-3 text-ink-2">{dep.platform}</td>
                    <td className={`pt-3 pr-3 font-medium ${statusColor}`}>{statusText}</td>
                    <td className="pt-3 text-right">
                      {dep.delayRepay === null ? (
                        <span className="text-ink-3">{t(locale, "darwin.claimTbc")}</span>
                      ) : dep.delayRepay.eligible ? (
                        <span className="font-semibold text-accent">
                          {formatGbp(dep.delayRepay.refundPence)}
                        </span>
                      ) : (
                        <span className="text-ink-3">{t(locale, "darwin.notEligible")}</span>
                      )}
                    </td>
                  </tr>
                  <tr className="text-micro text-ink-3">
                    <td className="pt-1 pr-3 pb-3">{dep.serviceId}</td>
                    <td colSpan={3} className="pt-1 pr-3 pb-3">
                      {dep.callingSummary}
                    </td>
                    <td className="pt-1 pb-3 text-right whitespace-nowrap">
                      {dep.delayRepay?.eligible
                        ? `${dep.delayRepay.percentage}% (${dep.delayRepay.bandMinutes}m)`
                        : null}
                    </td>
                  </tr>
                </tbody>
              );
            })}
        </table>
      </div>

      <div className="mt-4 flex items-center gap-2 border-t border-hairline pt-3 font-mono text-micro text-ink-3">
        <Clock aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
        <span>
          {t(locale, "darwin.schemeLabel")}: {corridor.scheme.toUpperCase()} ·{" "}
          15/30/60/120m integer-pence passenger-favouring rounding
        </span>
      </div>
    </Card>
  );
}
