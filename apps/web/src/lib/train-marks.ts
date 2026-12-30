/** The shape of each kind of train, in a box from -1 to 1. Shape says what colour says, for anyone who cannot tell the colours apart. */
import type { Band } from "./live-trains.ts";
import type { TranslationKey } from "./i18n.ts";

export interface TrainMark {
  readonly path: string;
  /** The design token it is filled with. */
  readonly token: "ok" | "warn" | "danger" | "ink-2";
  readonly labelKey: TranslationKey;
}

export const TRAIN_MARKS: Readonly<Record<Band, TrainMark>> = {
  "on-time": { path: "M-.9 0A.9 .9 0 1 1 .9 0A.9 .9 0 1 1 -.9 0Z", token: "ok", labelKey: "map.bandOnTime" },
  late: { path: "M0 -1.05L1.05 .85L-1.05 .85Z", token: "warn", labelKey: "map.bandLate" },
  "very-late": { path: "M0 -1.2L1.2 0L0 1.2L-1.2 0Z", token: "danger", labelKey: "map.bandVeryLate" },
  cancelled: {
    path: "M-1 -.6L-.6 -1L0 -.4L.6 -1L1 -.6L.4 0L1 .6L.6 1L0 .4L-.6 1L-1 .6L-.4 0Z",
    token: "danger",
    labelKey: "map.bandCancelled",
  },
  unknown: { path: "M-.85 -.85H.85V.85H-.85Z", token: "ink-2", labelKey: "map.bandUnknown" },
};
