import {
  SegmentedControl as UiSegmentedControl,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { cn } from "../../lib/utils.ts";
import { segmentFrame, segmentItem, type SegmentCount } from "./segment-styles.ts";

export interface Segment<V extends string> {
  readonly value: V;
  readonly label: string;
  /** Marks a destructive choice: its checked block is crimson. */
  readonly danger?: boolean;
  readonly lang?: string;
}

export interface SegmentedControlProps<V extends string> {
  readonly label: string;
  readonly value: V;
  readonly segments: readonly Segment<V>[] & { readonly length: SegmentCount };
  readonly onChange: (next: V) => void;
  readonly stack?: boolean;
  readonly size?: "sm" | "md";
  readonly className?: string;
}

/** Picks one of a few options. For switching panels, use `Tabs`. */
export function SegmentedControl<V extends string>({
  label,
  value,
  segments,
  onChange,
  stack = false,
  size,
  className,
}: SegmentedControlProps<V>) {
  return (
    <UiSegmentedControl
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const chosen = segments.find((segment) => segment.value === next);
        if (chosen) onChange(chosen.value);
      }}
      className={cn(segmentFrame({ columns: segments.length, stack }), className)}
    >
      {segments.map((segment) => (
        <SegmentedControlItem
          key={segment.value}
          value={segment.value}
          lang={segment.lang}
          className={segmentItem({ size, danger: segment.danger ?? false })}
        >
          {segment.label}
        </SegmentedControlItem>
      ))}
    </UiSegmentedControl>
  );
}
