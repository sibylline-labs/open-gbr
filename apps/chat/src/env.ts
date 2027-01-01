import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { parsePenceDigits, pence, type Pence } from "@open-gbr/rail-core";
import type { HeraRpcInvokeMeta, HeraRpcResult, HttpRpcReply, HttpRpcRequest } from "@sibylline-labs/hera";
import type { ChatBudgetDO } from "./budget-do.ts";

export const SERVICE = "open-gbr-chat";

export interface ChatEnv extends Record<string, unknown> {
  readonly CHAT_BUDGET: DurableObjectNamespace<ChatBudgetDO>;
  readonly JOURNEY?: { handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>> };
  readonly DARWIN?: DarwinBoardBinding;
  readonly LIVE_INGEST?: { fetch(request: Request): Promise<Response> };
  /** `deterministic` answers from the tools alone, with no model. Blank uses the model. Nothing else is accepted. */
  readonly CHAT_MODE?: string;
  /** An OpenAI-compatible address up to, and not including, `/chat/completions`. */
  readonly CHAT_LLM_BASE_URL?: string;
  readonly CHAT_LLM_MODEL?: string;
  /** @pragma:key srn:secret:open-gbr-chat/CHAT_LLM_API_KEY */
  readonly CHAT_LLM_API_KEY?: string;
  readonly CHAT_LLM_INPUT_PENCE_PER_MILLION?: string;
  readonly CHAT_LLM_OUTPUT_PENCE_PER_MILLION?: string;
  /** Whole pence for a UTC day. Unset is 500, `0` refuses every turn, and so does a blank. */
  readonly CHAT_DAILY_BUDGET_PENCE?: string;
}

/** The value of a setting, or null when it is unset or blank. */
export const setting = (value: string | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const DEFAULT_DAILY_BUDGET = pence(500);
/** £10,000. More than this is a slip of the keyboard. */
const MOST_DAILY_BUDGET = 1_000_000;

/** The day's cap, or null when what is set is not a whole number of pence, which turns the concierge off. */
export function dailyBudget(env: Pick<ChatEnv, "CHAT_DAILY_BUDGET_PENCE">): Pence | null {
  // Blank is not unset: someone meant to write a number, so it is refused like any other that cannot be read.
  if (env.CHAT_DAILY_BUDGET_PENCE === undefined) return DEFAULT_DAILY_BUDGET;
  const cap = parsePenceDigits(env.CHAT_DAILY_BUDGET_PENCE.trim());
  return cap !== null && cap <= MOST_DAILY_BUDGET ? cap : null;
}
