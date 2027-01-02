import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { formatGbp, type DelayRepayScheme } from "@open-gbr/rail-core";
import type { DepartureBoardRow } from "../lib/corridors.ts";
import { parsePounds, useBoard } from "../lib/departures.ts";
import { t, type Locale } from "../lib/i18n.ts";
import type { LiveSearch } from "../lib/live-search.ts";
import { operatorName } from "../lib/operators.ts";
import { localiseStationName, stationName } from "../lib/stations.ts";
import { useDelayRepayPreference } from "../lib/use-saved.ts";
import { useApp } from "./AppState.tsx";
import { DEFAULT_FARE, FareFields } from "./FareFields.tsx";
import { Problem } from "./Problem.tsx";
import { StationField } from "./StationField.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Status } from "@/components/ui/status";

const DEFAULT_STATION = "PAD";

function statusText(row: DepartureBoardRow, locale: Locale): { readonly text: string; readonly tone: string } {
  if (row.status === "cancelled") return { text: t(locale, "darwin.cancelled"), tone: "text-danger" };
  if (row.status === "scheduled") return { text: t(locale, "darwin.scheduled"), tone: "text-ink-2" };
  if (row.status === "delayed") {
    return row.delayMinutes !== null && row.delayMinutes > 0
      ? { text: t(locale, "darwin.late", { minutes: row.delayMinutes }), tone: "text-warn" }
      : { text: t(locale, "darwin.delayed"), tone: "text-warn" };
  }
  return { text: t(locale, "darwin.onTime"), tone: "text-ok" };
}

function Refund({ row, locale }: { readonly row: DepartureBoardRow; readonly locale: Locale }) {
  if (row.delayRepay === null) return <span className="text-ink-3">{t(locale, "darwin.claimTbc")}</span>;
  return row.delayRepay.eligible ? (
    <span className="font-semibold text-accent">{formatGbp(row.delayRepay.refundPence)}</span>
  ) : (
    <span className="text-ink-3">{t(locale, "darwin.notEligible")}</span>
  );
}

function BoardTable({ rows, locale }: { readonly rows: readonly DepartureBoardRow[]; readonly locale: Locale }) {
  const head = "py-2 pr-3 font-medium";
  return (
    <table className="w-full border-collapse text-left text-row tabular-nums">
      <caption className="sr-only">{t(locale, "live.departures")}</caption>
      <thead>
        <tr className="border-b border-hairline-strong text-micro text-ink-3">
          <th scope="col" className={head}>{t(locale, "darwin.colTime")}</th>
          <th scope="col" className={head}>{t(locale, "darwin.colDest")}</th>
          <th scope="col" className={`${head} max-sm:hidden`}>{t(locale, "darwin.colPlat")}</th>
          <th scope="col" className={head}>{t(locale, "darwin.colStatus")}</th>
          <th scope="col" className="py-2 text-right font-medium">{t(locale, "darwin.colRepay")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const { text, tone } = statusText(row, locale);
          return (
            <tr key={row.serviceId} className="border-b border-hairline align-baseline last:border-b-0">
              <td className="py-3 pr-3 font-mono font-semibold text-ink">{row.scheduledTime}</td>
              <td className="py-3 pr-3 font-medium text-ink">
                {localiseStationName(row.destinationName, locale)}
                <span className="block text-micro font-normal text-ink-3">{operatorName(row.operator)}</span>
                <span className="block text-micro font-normal text-ink-3 sm:hidden">
                  {t(locale, "results.platform", { platform: row.platform })}
                </span>
              </td>
              <td className="py-3 pr-3 font-mono text-ink-2 max-sm:hidden">{row.platform}</td>
              <td className={`py-3 pr-3 font-medium ${tone}`}>{text}</td>
              <td className="py-3 text-right font-mono">
                <Refund row={row} locale={locale} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The next departures from any station, and what each delay would pay back. */
export function LiveBoards({ search }: { readonly search: LiveSearch }) {
  const { locale } = useApp();
  const nameOf = (crs: string) => stationName(crs, locale);
  const navigate = useNavigate();
  const [fare, setFare] = useState(DEFAULT_FARE);
  const [scheme, setScheme] = useState<DelayRepayScheme>("dr15");
  const [pickedScheme, setPickedScheme] = useState(false);
  const preferred = useDelayRepayPreference().data?.scheme;
  // A signed-in passenger's own threshold, unless they have already chosen one here.
  useEffect(() => {
    if (!pickedScheme && preferred) setScheme(preferred);
  }, [pickedScheme, preferred]);
  const station = search.station ?? DEFAULT_STATION;
  const farePence = parsePounds(fare.text);
  const { data, error, isPending } = useBoard({ station, to: search.to, farePence: farePence ?? 0, ticket: fare.ticket, scheme });

  const show = (next: LiveSearch) =>
    void navigate({ to: "/live", search: { station, to: search.to, ...next }, replace: true, resetScroll: false });

  // On a phone the board comes straight after the station, and the calculator after the board.
  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[2fr_1fr] lg:grid-rows-[auto_1fr] lg:gap-x-8">
        <Card className="lg:col-start-2">
          <div className="grid gap-4">
            <StationField
              locale={locale}
              label={t(locale, "live.station")}
              value={station}
              onChange={(crs) => show({ station: crs })}
            />
            <StationField
              key={search.to ?? "any"}
              locale={locale}
              label={t(locale, "live.callingAt")}
              value={search.to ?? null}
              onChange={(crs) => show({ to: crs })}
            />
            {search.to && (
              <Button size="sm" onClick={() => show({ to: undefined })} className="justify-self-start">
                {t(locale, "live.anyStation")}
              </Button>
            )}
          </div>
        </Card>
        <Card className="max-lg:order-last lg:col-start-2">
          <h2 className="type-h3 text-ink">{t(locale, "live.calculator")}</h2>
          <p className="mt-2 text-row text-ink-2">{t(locale, "live.calculatorNote")}</p>
          <div className="mt-4 grid gap-4">
            <FareFields locale={locale} fare={fare} onChange={setFare} />
            <Field label={t(locale, "darwin.schemeLabel")}>
              <SegmentedControl
                value={scheme}
                onValueChange={(next) => {
                  setPickedScheme(true);
                  setScheme(next);
                }}
                options={[
                  { value: "dr15", label: t(locale, "live.from15") },
                  { value: "dr30", label: t(locale, "live.from30") },
                ]}
              />
            </Field>
          </div>
        </Card>
      <Card on="night" render={<section />} aria-label={t(locale, "live.departures")} className="lg:col-start-1 lg:row-span-2 lg:row-start-1">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
          <h2 className="type-h3 text-ink">
            {search.to
              ? t(locale, "home.route", { from: nameOf(station), to: nameOf(search.to) })
              : nameOf(station)}
          </h2>
          {data && (
            <Badge tone={data.source === "fixture" ? "warn" : "ok"}>
              {t(locale, data.source === "live" ? "live.sourceLive" : data.source === "published-timetable" ? "live.sourcePublished" : "live.sourceSample")}
            </Badge>
          )}
        </div>
        <div className="mt-2">
          {isPending && (
            <Status live tone="busy" className="py-4">
              {t(locale, "live.loading")}
            </Status>
          )}
          {error && <Problem locale={locale} error={error} />}
          {data &&
            (data.rows.length > 0 ? (
              <BoardTable rows={data.rows} locale={locale} />
            ) : (
              <p className="py-4 text-body text-ink-2">{t(locale, "live.none")}</p>
            ))}
        </div>
      </Card>
    </div>
  );
}
