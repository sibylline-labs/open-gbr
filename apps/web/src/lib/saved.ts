/** What a passenger's saved travel data says about a search, kept free of React so it can be tested alone. */
import type { RailcardCode, SavedCommute, SavedRailcard } from "../../../accounts/src/contract.ts";

/** The default Railcard, unless it has run out. `today` is a railway date, `YYYY-MM-DD`. */
export function defaultRailcard(cards: readonly SavedRailcard[] | undefined, today: string): RailcardCode | null {
  const held = cards?.find(({ isDefault }) => isDefault);
  return held !== undefined && (held.expiresOn === null || held.expiresOn >= today) ? held.code : null;
}

/** Whether a Railcard's last day has gone. */
export const isExpired = (card: SavedRailcard, today: string): boolean => card.expiresOn !== null && card.expiresOn < today;

/** A commute's name: the one the passenger gave it, else its two stations. */
export const commuteName = (commute: SavedCommute, nameOf: (crs: string) => string): string =>
  commute.label !== "" ? commute.label : `${nameOf(commute.originCrs)} \u2192 ${nameOf(commute.destCrs)}`;
