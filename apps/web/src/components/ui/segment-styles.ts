import { cva } from "class-variance-authority";

/** The shared frame of `SegmentedControl` and `Tabs`: equal columns, one hairline border. */
export const segmentFrame = cva(
  "grid overflow-hidden rounded-sm border border-control-line bg-sunken",
  {
    variants: {
      columns: { 2: "", 3: "", 5: "" },
      /** Full-width rows below `md`, for labels too long to share a row. */
      stack: {
        true: "[&>button:not(:last-of-type)]:border-b md:[&>button:not(:last-of-type)]:border-r md:[&>button:not(:last-of-type)]:border-b-0",
        false: "[&>button:not(:last-of-type)]:border-r",
      },
    },
    compoundVariants: [
      { columns: 2, stack: false, className: "grid-cols-2" },
      { columns: 2, stack: true, className: "grid-cols-1 md:grid-cols-2" },
      { columns: 3, stack: false, className: "grid-cols-3" },
      { columns: 3, stack: true, className: "grid-cols-1 md:grid-cols-3" },
      { columns: 5, stack: false, className: "grid-cols-5" },
      { columns: 5, stack: true, className: "grid-cols-1 md:grid-cols-5" },
    ],
  },
);

export const segmentItem = cva(
  "relative inline-flex min-w-0 cursor-pointer items-center justify-center border-control-line text-center font-sans font-semibold text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink focus-visible:outline-offset-[-4px]",
  {
    variants: {
      size: { sm: "min-h-10 px-2.5 text-micro", md: "min-h-11 px-3 py-2 text-ui sm:px-4" },
      danger: {
        true: "data-checked:bg-crimson data-checked:text-on-crimson",
        false:
          "data-checked:bg-segment data-checked:text-segment-ink data-selected:bg-segment data-selected:text-segment-ink",
      },
    },
    defaultVariants: { size: "md", danger: false },
  },
);

export type SegmentCount = 2 | 3 | 5;
