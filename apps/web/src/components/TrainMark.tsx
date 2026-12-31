import type { Band } from "../lib/live-trains.ts";
import { TRAIN_MARKS } from "../lib/train-marks.ts";
import { cn } from "@/lib/sibylline-cn";

const FILL = { ok: "fill-ok", warn: "fill-warn", danger: "fill-danger", "ink-2": "fill-ink-2" } as const;

/** The shape the map draws for a train running this late. The words beside it say the same. */
export const TrainMark = ({ band, className }: { readonly band: Band; readonly className?: string }) => (
  <svg aria-hidden="true" data-band={band} viewBox="-1.25 -1.25 2.5 2.5" className={cn("size-3.5 shrink-0", FILL[TRAIN_MARKS[band].token], className)}>
    <path d={TRAIN_MARKS[band].path} />
  </svg>
);
