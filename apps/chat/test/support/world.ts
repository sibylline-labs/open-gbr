/** The real entrypoint over the real budget class on in-memory SQLite, and the real Journey and Darwin entrypoints. */
import "@sibylline-labs/hera/testing/bun-preload";
import type { ChatEvent, ChatTurnInput } from "../../src/contract.ts";
import type { ChatEnv } from "../../src/env.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { ChatBudgetDO, ChatEntrypoint } = await import("../../src/index.ts");
const { DarwinEntrypoint } = await import("../../../darwin-ingest/src/index.ts");
const { JourneyEntrypoint } = await import("../../../journey/src/index.ts");

export const SESSION = "a".repeat(64);
export const ACCOUNT = "b".repeat(64);
export const HOUR = 60 * 60 * 1000;
/** 09:00 on a Tuesday. */
export const MORNING = Date.UTC(2027, 0, 12, 9);

export function makeBudget(settings: Partial<ChatEnv> = {}) {
  const harness = HeraTest.makeTestDurableObjectState({ idName: "chat-budget:global", initialTimeMs: MORNING });
  const object = new ChatBudgetDO(harness.state, settings as ChatEnv);
  return {
    object,
    advance: (ms: number) => harness.advanceClock(ms),
    rows: (table: string) => harness.state.storage.sql.exec(`SELECT * FROM ${table}`).toArray(),
    alarm: () => object.alarm(),
  };
}

export function makeWorld(settings: Partial<ChatEnv> = {}) {
  const budget = makeBudget(settings);
  const regions: string[] = [];
  const namespace = {
    jurisdiction: (where: string) => {
      regions.push(where);
      return namespace;
    },
    idFromName: (name: string) => name,
    get: () => budget.object,
  };
  const env = {
    JOURNEY: Reflect.construct(JourneyEntrypoint, [{}, {}]),
    DARWIN: new DarwinEntrypoint({} as never, {} as never),
    ...settings,
    CHAT_BUDGET: namespace,
  } as unknown as ChatEnv;
  const entrypoint = new ChatEntrypoint({} as ExecutionContext, env);
  const send = (turn: Partial<ChatTurnInput> & { readonly ask?: string }) => {
    const { ask, ...rest } = turn;
    return entrypoint.fetch(
      new Request("https://open-gbr-chat/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionKey: SESSION,
          accountKey: null,
          passenger: null,
          messages: [{ role: "user", content: ask ?? "help" }],
          ...rest,
        }),
      }),
    );
  };
  return { budget, env, regions, send };
}

export type Frame = ChatEvent | { readonly error: { readonly code: string; readonly message: string } };
/** Every `data:` line of a stream. It must end as the contract says. */
export async function framesOf(response: Response): Promise<Frame[]> {
  const body = await response.text();
  const lines = body.split("\n\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  const last = lines.at(-1)!;
  if (last === "[DONE]") lines.pop();
  else if (!last.startsWith('{"error"')) throw new Error(`stream ended with ${last}`);
  return lines.map((line) => JSON.parse(line) as Frame);
}
export const ofType = <T extends ChatEvent["type"]>(frames: readonly Frame[], type: T) =>
  frames.filter((frame): frame is ChatEvent & { readonly type: T } => "type" in frame && frame.type === type);

/** A model's reply as an OpenAI-compatible service streams it. */
export function modelStream(...chunks: readonly unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}
export const words = (content: string) => ({ choices: [{ delta: { content } }] });
export const asks = (name: string, args: unknown, index = 0) => ({
  choices: [{ delta: { tool_calls: [{ index, id: `t${index}`, function: { name, arguments: JSON.stringify(args) } }] } }],
});
export const used = (prompt_tokens: number, completion_tokens: number) => ({ choices: [], usage: { prompt_tokens, completion_tokens } });

export const MODEL_SETTINGS = {
  CHAT_LLM_API_KEY: "test-model-key",
  CHAT_LLM_BASE_URL: "https://model.example/v1",
  CHAT_LLM_MODEL: "test/model",
  CHAT_LLM_INPUT_PENCE_PER_MILLION: "25",
  CHAT_LLM_OUTPUT_PENCE_PER_MILLION: "210",
} as const;

/** Stands in for the model's address until `restore`, and keeps what was sent to it. */
export function scriptModel(...replies: readonly (() => Response | Promise<Response>)[]) {
  const real = globalThis.fetch;
  const sent: { readonly url: string; readonly headers: Headers; readonly body: any; readonly signal: AbortSignal }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({ url: request.url, headers: request.headers, body: JSON.parse(await request.text()), signal: init!.signal! });
    const reply = replies[sent.length - 1];
    if (reply === undefined) throw new Error("the model was called more often than the test expects");
    return reply();
  }) as typeof fetch;
  return { sent, restore: () => void (globalThis.fetch = real) };
}
