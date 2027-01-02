/** The travel conditions in the reader's language. Clause summaries live in `@open-gbr/rail-core` and never quote the published text. */
import { type Citation, NRCOT_CLAUSES, welshCitationSummary } from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";

/** What a passenger most often needs with no signal. */
export const OFFLINE_CLAUSES: readonly Citation[] = (["28.3", "9.5", "14.2", "32.1", "30.1", "21.2"] as const).map(
  (clause) => NRCOT_CLAUSES[clause],
);

/** A clause's summary, and the language it is in: known clauses resolve in Welsh on `cy-GB`, and rail-core-localised citations stay in the reader's locale. */
export function summaryOf(citation: Citation, locale: Locale): { readonly text: string; readonly lang: Locale } {
  if (locale === "en-GB") return { text: citation.summary, lang: "en-GB" };
  const welsh = welshCitationSummary(citation);
  if (welsh !== null) return { text: welsh, lang: "cy-GB" };
  return { text: citation.summary, lang: locale };
}
