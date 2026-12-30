import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

export interface Metric {
  readonly label: string;
  readonly value: string;
  readonly note?: ReactNode;
  readonly tone?: "ink" | "accent" | "muted";
  readonly struck?: boolean;
}

export interface MetricStripProps {
  readonly metrics: readonly Metric[];
  /** Below `sm`, lay each metric out as a label/value row instead of a column. */
  readonly stack?: boolean;
  readonly className?: string;
}

const TONES = { ink: "text-ink", accent: "text-gold", muted: "text-ink-2" } as const;

const COLUMNS: Readonly<Record<number, readonly [always: string, stacked: string]>> = {
  3: ["grid-cols-3", "sm:grid-cols-3"],
  4: ["grid-cols-2 lg:grid-cols-4", "sm:grid-cols-2 lg:grid-cols-4"],
};

/**
 * Figures in columns that share label, value and note rows through subgrid, so every value
 * sits on one baseline however many lines its label wraps to.
 */
export function MetricStrip({ metrics, stack = false, className }: MetricStripProps) {
  return (
    <dl
      className={cn(
        "grid gap-x-4 sm:gap-x-6",
        COLUMNS[metrics.length]?.[stack ? 1 : 0],
        stack && "max-sm:divide-y max-sm:divide-hairline",
        className,
      )}
    >
      {metrics.map((metric) => (
        <div
          key={metric.label}
          className={cn(
            "row-span-3 grid min-w-0 grid-rows-subgrid gap-y-1",
            stack &&
              "max-sm:row-span-1 max-sm:grid-cols-[1fr_auto] max-sm:grid-rows-none max-sm:items-baseline max-sm:gap-x-4 max-sm:py-3 max-sm:first:pt-0 max-sm:last:pb-0",
          )}
        >
          <dt className={cn("self-end text-micro text-ink-3", stack && "max-sm:self-auto")}>
            {metric.label}
          </dt>
          <dd
            data-metric-value=""
            className={cn(
              "font-sans text-h3 font-semibold tracking-tight whitespace-nowrap tabular-nums",
              TONES[metric.tone ?? "ink"],
              metric.struck && "line-through decoration-1",
            )}
          >
            {metric.value}
          </dd>
          {metric.note ? (
            <dd className={cn("text-micro text-ink-3", stack && "max-sm:col-span-2")}>{metric.note}</dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
