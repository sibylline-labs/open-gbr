import { addPence, type Pence } from "./money.ts";

export interface CallingStop {
  readonly crs: string;
  readonly index: number;
}

export interface FareQuoteEdge {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly ticketType: string;
}

export interface SplitItinerary {
  readonly legs: readonly FareQuoteEdge[];
  readonly totalPence: Pence;
  readonly throughPence: Pence | null;
  readonly savingsPence: Pence;
}

/**
 * Pure dynamic-programming Condition 19 (NRCoT) split-ticketing optimizer:
 * finds the minimum-cost sequence of fares across ordered calling points where the train stops.
 */
export function findCheapestSplit(
  callingPoints: readonly string[],
  quotes: readonly FareQuoteEdge[],
): SplitItinerary | null {
  const n = callingPoints.length;
  if (n < 2) return null;

  const cheapestEdge = new Map<string, FareQuoteEdge>();
  for (const q of quotes) {
    const key = `${q.from}->${q.to}`;
    const prev = cheapestEdge.get(key);
    if (!prev || q.farePence < prev.farePence) {
      cheapestEdge.set(key, q);
    }
  }

  const dp = Array.from({ length: n }, () => Number.POSITIVE_INFINITY);
  const prevIdx = Array.from({ length: n }, () => -1);
  const prevEdge = Array.from({ length: n }, (): FareQuoteEdge | null => null);
  dp[0] = 0;

  for (let i = 0; i < n; i++) {
    const base = dp[i]!;
    if (!Number.isFinite(base)) continue;
    const from = callingPoints[i]!;
    for (let j = i + 1; j < n; j++) {
      const to = callingPoints[j]!;
      const edge = cheapestEdge.get(`${from}->${to}`);
      if (!edge) continue;
      const cand = base + edge.farePence;
      if (cand < dp[j]!) {
        dp[j] = cand;
        prevIdx[j] = i;
        prevEdge[j] = edge;
      }
    }
  }

  const total = dp[n - 1]!;
  if (!Number.isFinite(total)) return null;

  const legs: FareQuoteEdge[] = [];
  for (let cur = n - 1; cur > 0; cur = prevIdx[cur]!) {
    const edge = prevEdge[cur];
    if (!edge) return null;
    legs.push(edge);
  }
  legs.reverse();

  const totalPence = legs.reduce((acc, leg) => addPence(acc, leg.farePence), 0 as Pence);
  const through = cheapestEdge.get(`${callingPoints[0]!}->${callingPoints[n - 1]!}`) ?? null;
  const savingsPence = (through && through.farePence > totalPence
    ? through.farePence - totalPence
    : 0) as Pence;

  return {
    legs,
    totalPence,
    throughPence: through ? through.farePence : null,
    savingsPence,
  };
}
