export const SKIN_NAMES = ["sibylline", "gbr", "govuk"] as const;
export type SkinName = (typeof SKIN_NAMES)[number];

export const SKIN_LABELS = { sibylline: "Sibylline", gbr: "GBR", govuk: "GOV.UK" } as const satisfies Readonly<
  Record<SkinName, string>
>;

/** The skin a page gets when `<html>` names none. */
export const DEFAULT_SKIN: SkinName = "sibylline";

export const isSkinName = (value: unknown): value is SkinName => SKIN_NAMES.some((name) => name === value);
