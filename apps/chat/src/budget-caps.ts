/** Which of the three caps a reservation would pass, decided from counts alone. The ledger reads them in one transaction. */
import type { BudgetTier } from "./contract.ts";

export const SESSION_TURNS = 20;
export const SESSION_TOKENS = 40_000;
export const SESSION_TOOL_CALLS = 16;
export const ACCOUNT_DAY_TOKENS = 100_000;
export const MICROPENCE = 1_000_000;

export interface Held {
  readonly global: number;
  /** Null for a guest, who has no account to count. */
  readonly account: number | null;
  readonly session: { readonly turns: number; readonly tokens: number; readonly tool_calls: number };
}
export interface Wanted {
  readonly turns: number;
  readonly toolCalls: number;
  readonly tokens: number;
  readonly micropence: number;
}

/** `capPence` of 0 refuses everything. */
export function capPassed(capPence: number, held: Held, wanted: Wanted): BudgetTier | null {
  if (capPence === 0 || held.global + wanted.micropence > capPence * MICROPENCE) return "global";
  if (held.account !== null && held.account + wanted.tokens > ACCOUNT_DAY_TOKENS) return "account";
  const { turns, tokens, tool_calls } = held.session;
  return turns + wanted.turns > SESSION_TURNS ||
    tokens + wanted.tokens > SESSION_TOKENS ||
    tool_calls + wanted.toolCalls > SESSION_TOOL_CALLS
    ? "session"
    : null;
}
