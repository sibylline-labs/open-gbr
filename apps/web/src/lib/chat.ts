/**
 * The page's side of the concierge: what it asks, and what it makes of the answer.
 *
 * Invariants:
 *  - A question holds words, a language and the page it was asked on. There is no field a signature could travel in.
 *  - The conversation is kept in this page's memory alone, and only the latest of it is sent.
 */
import type { SplitSearchResult } from "@open-gbr/rail-tools";
import type * as Contract from "../../../chat/src/contract.ts";
import type { ChatEvent, ChatMessage, ChatRequest, MandateActionProposal } from "../../../chat/src/contract.ts";
import type { ChatToolResults } from "../../../chat/src/tools.ts";
import { ApiError, refusalIn } from "./api.ts";

/** The contract's own limits, held to it by type: its module is the Worker's, and only its types come to the page. */
export const MAX_MESSAGES: typeof Contract.MAX_MESSAGES = 20;
export const MAX_MESSAGE_CHARS: typeof Contract.MAX_MESSAGE_CHARS = 2_000;
const STREAM_END = "[DONE]";
const MAX_FRAME_BYTES = 262_144;
const MAX_ANSWER_BYTES = 4_194_304;

export type ToolResult = Extract<ChatEvent, { type: "tool_result" }>;
export type FoundResult = Extract<ToolResult, { ok: true }>;
export type Done = Extract<ChatEvent, { type: "done" }>;
export type Mode = Extract<ChatEvent, { type: "open" }>["mode"];
export type Question = Required<Pick<ChatRequest, "sessionId" | "messages" | "locale" | "route">>;

/** What a tool found, or null when it was another tool, or the answer was too large to send. */
export const foundBy = <N extends keyof ChatToolResults>(result: FoundResult, tool: N): ChatToolResults[N] | null =>
  result.tool === tool ? (result.data as ChatToolResults[N] | null) : null;

export type Item =
  /** `result` is null while the tool runs. */
  | { readonly kind: "lookup"; readonly id: string; readonly tool: string; readonly result: ToolResult | null }
  /** `quote` is the search an offer to buy came from. */
  | { readonly kind: "offer"; readonly id: string; readonly offer: MandateActionProposal; readonly quote: SplitSearchResult | null };

export interface Turn {
  readonly id: string;
  readonly question: string;
  readonly text: string;
  readonly items: readonly Item[];
  readonly state: "answering" | "done" | "stopped" | "failed";
  readonly finish: Done["finish"] | null;
  readonly error: unknown;
}

export const newTurn = (id: string, question: string): Turn => ({
  id,
  question,
  text: "",
  items: [],
  state: "answering",
  finish: null,
  error: null,
});

function quoteFor(items: readonly Item[], offer: MandateActionProposal): SplitSearchResult | null {
  if (offer.kind !== "rail:ticket_issue") return null;
  for (const item of items) {
    const quote = item.kind === "lookup" && item.result?.ok ? foundBy(item.result, "rail_search_split_tickets") : null;
    if (
      quote?.from === offer.from &&
      quote.to === offer.to &&
      quote.date === offer.date &&
      quote.departureTime === offer.departAfter &&
      quote.crsRoute === offer.crsRoute &&
      quote.totalPence === offer.maxPence
    ) {
      return quote;
    }
  }
  return null;
}

/** The turn once one more event of its answer has come. */
export function withEvent(turn: Turn, event: ChatEvent): Turn {
  switch (event.type) {
    case "text":
      return { ...turn, text: turn.text + event.delta };
    case "tool_call":
      return { ...turn, items: [...turn.items, { kind: "lookup", id: event.id, tool: event.tool, result: null }] };
    case "tool_result":
      return {
        ...turn,
        items: turn.items.map((item) => (item.kind === "lookup" && item.id === event.id ? { ...item, result: event } : item)),
      };
    case "action_proposal": {
      const { proposal: offer } = event;
      const id = `${turn.id}:${turn.items.length}`;
      return { ...turn, items: [...turn.items, { kind: "offer", id, offer, quote: quoteFor(turn.items, offer) }] };
    }
    case "done":
      return { ...turn, state: "done", finish: event.finish };
    default:
      return turn;
  }
}

/**
 * The latest of the conversation, ending with the new question. Whole exchanges only, so it also opens on the passenger.
 * A question that got no words back is left out.
 */
export function messagesFor(turns: readonly Turn[], question: string): readonly ChatMessage[] {
  const said = turns
    .filter(({ text }) => text.trim() !== "")
    .slice(-Math.floor((MAX_MESSAGES - 1) / 2))
    .flatMap((turn): ChatMessage[] => [
      { role: "user", content: turn.question },
      { role: "assistant", content: turn.text.trim().slice(0, MAX_MESSAGE_CHARS) },
    ]);
  return [...said, { role: "user" as const, content: question }];
}

/** Asks, and passes on each event of the answer as it comes. Throws what refused it or cut it short. */
export async function askConcierge(question: Question, onEvent: (event: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  // Only a question with a signal needs the reader, so it stays out of what every page loads.
  const reader = import("@sibylline-labs/hera/http");
  reader.catch(() => undefined);
  const response = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(question),
    signal,
  });
  if (!response.ok) {
    throw refusalIn(response.status, (await response.json().catch(() => null)) as Record<string, unknown> | null);
  }
  const { HeraHttp, HeraSseReadError } = await reader;
  try {
    const frames = HeraHttp.sseRead(response, { maxFrameBytes: MAX_FRAME_BYTES, maxBytes: MAX_ANSWER_BYTES, sentinel: STREAM_END, signal });
    for await (const frame of frames) {
      const event = JSON.parse(frame) as ChatEvent | { readonly error: { readonly code: string; readonly message: string } };
      if ("error" in event) throw new ApiError(0, event.error.code, event.error.message);
      onEvent(event);
    }
  } catch (error) {
    throw error instanceof HeraSseReadError ? new ApiError(0, "chat_stream_failed", error.message) : error;
  }
}
