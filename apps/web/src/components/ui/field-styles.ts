/** Shared by `Input`, `Select` and `StationCombobox`, so the three are one control visually. */
export const CONTROL_CLASS =
  "h-11 w-full min-w-0 rounded-sm border-(length:--control-border) border-control-line bg-control px-3 text-ui text-ink";

/** Labels grow upward, so controls sharing a row stay level. */
export const FIELD_CLASS = "flex min-w-0 flex-col justify-end gap-1.5";

export const LABEL_CLASS = "text-micro font-medium text-ink-2";

export const POPUP_CLASS =
  "ui-popup z-50 overflow-y-auto rounded-sm border border-control-line bg-panel p-0 font-sans text-ink shadow-panel";

export const OPTION_CLASS =
  "flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-ui text-ink data-highlighted:bg-segment data-highlighted:text-segment-ink";
