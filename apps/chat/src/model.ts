/**
 * The one way to a language model: any service that speaks OpenAI's streaming chat completions.
 *
 * Invariants:
 *  - The key goes to the configured address and nowhere else. A redirect is refused.
 *  - What a model sends is text to show or the name of a tool to look up. It is decoded, capped, and never logged.
 */
import { type HeraHttpError, HeraHttp, type RateLimitedError } from "@sibylline-labs/hera/http";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Data, Effect, Result, Schema, Stream } from "effect";
import type { ToolDefinition } from "@open-gbr/rail-tools";
import { type ChatEnv, setting } from "./env.ts";

export interface ToolRequest {
  readonly id: string;
  readonly name: string;
  /** JSON, as the model wrote it. */
  readonly arguments: string;
  /** Opaque thinking-model signature echoed back on tool-result follow-ups (e.g. Gemini `thought_signature`). */
  readonly thoughtSignature?: string;
}
export type ModelMessage =
  | { readonly role: "system" | "user" | "assistant"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string | null; readonly toolRequests: readonly ToolRequest[] }
  | { readonly role: "tool"; readonly toolRequestId: string; readonly content: string };

export interface ModelCall {
  readonly messages: readonly ModelMessage[];
  /** None asks for an answer in words. */
  readonly tools: readonly ToolDefinition[];
}
export interface ModelReply {
  readonly text: string;
  readonly toolRequests: readonly ToolRequest[];
  /** Null when the service did not say, so what was reserved stands. */
  readonly usage: { readonly input: number; readonly output: number } | null;
  /** The answer stopped at the length cap. */
  readonly cut: boolean;
}
/** `billable` is false when the service refused before it began, so nothing was used. */
export class ModelFailedError extends Data.TaggedError("ModelFailedError")<{
  readonly reason: string;
  readonly billable: boolean;
}> {}

export interface ChatModelPort {
  /** Passes on words as they arrive, and answers when the reply has ended. */
  readonly reply: (
    call: ModelCall,
    onText: (delta: string) => Effect.Effect<unknown>,
    /** Aborting it hangs up on the service, which stops it writing. */
    signal: AbortSignal,
  ) => Effect.Effect<ModelReply, ModelFailedError>;
  /** The most one call can use, in tokens, and what tokens cost in millionths of a penny. */
  readonly ceiling: (call: ModelCall) => { readonly input: number; readonly output: number };
  readonly cost: (used: { readonly input: number; readonly output: number }) => number;
}

/** Leaves headroom for brief thinking tokens plus a phone-sized reply without cutting mid-sentence. */
const MAX_OUTPUT_TOKENS = 2_048;
/** English runs at four bytes or so to a token, and JSON nearer three. */
const BYTES_PER_TOKEN = 3;
const MAX_FRAME_BYTES = 65_536;
const MAX_REPLY_BYTES = 1_048_576;
const MAX_TOOL_REQUESTS = 8;
const MAX_ARGUMENT_CHARS = 4_096;
const MAX_THOUGHT_SIGNATURE_CHARS = 32_768;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const maybe = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));
const ExtraContent = Schema.Struct({
  google: maybe(Schema.Struct({ thought_signature: maybe(Schema.String) })),
});
const Chunk = Schema.Struct({
  choices: maybe(
    Schema.Array(
      Schema.Struct({
        finish_reason: maybe(Schema.String),
        delta: maybe(
          Schema.Struct({
            content: maybe(Schema.String),
            tool_calls: maybe(
              Schema.Array(
                Schema.Struct({
                  index: maybe(Count),
                  id: maybe(Schema.String),
                  function: maybe(Schema.Struct({ name: maybe(Schema.String), arguments: maybe(Schema.String) })),
                  extra_content: maybe(ExtraContent),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
  usage: maybe(Schema.Struct({ prompt_tokens: Count, completion_tokens: Count, total_tokens: maybe(Count) })),
});

const wireMessage = (message: ModelMessage) => {
  if (message.role === "tool") return { role: "tool", tool_call_id: message.toolRequestId, content: message.content };
  if (!("toolRequests" in message)) return message;
  return {
    role: "assistant",
    content: message.content,
    tool_calls: message.toolRequests.map(({ id, name, arguments: args, thoughtSignature }) => ({
      id,
      type: "function",
      function: { name, arguments: args },
      ...(thoughtSignature === undefined ? {} : { extra_content: { google: { thought_signature: thoughtSignature } } }),
    })),
  };
};

const wireBody = (model: string, { messages, tools }: ModelCall) => ({
  model,
  stream: true,
  stream_options: { include_usage: true },
  max_tokens: MAX_OUTPUT_TOKENS,
  reasoning_effort: "low",
  messages: messages.map(wireMessage),
  ...(tools.length === 0
    ? {}
    : {
        tools: tools.map(({ name, description, inputSchema }) => ({
          type: "function",
          function: { name, description, parameters: inputSchema },
        })),
      }),
});

const failure = (error: RateLimitedError | HeraHttpError): ModelFailedError => {
  if (HeraHttp.RateLimitedError.is(error)) return new ModelFailedError({ reason: "rate_limited", billable: false });
  const refused = error.reason === "HttpStatusError" || error.reason === "RedirectRefused";
  return new ModelFailedError({ reason: error.reason, billable: !refused });
};
const broken = (error: unknown) =>
  new ModelFailedError({ reason: error instanceof Error ? error.name : "unreadable", billable: true });

export interface ModelSettings {
  readonly url: string;
  readonly model: string;
  readonly apiKey: string;
  readonly inputPencePerMillion: number;
  readonly outputPencePerMillion: number;
}

/** The model's settings, or the name of the first that is missing or wrong. */
export function modelSettings(env: ChatEnv): Result.Result<ModelSettings, string> {
  const apiKey = setting(env.CHAT_LLM_API_KEY);
  if (apiKey === null) return Result.fail("CHAT_LLM_API_KEY");
  const model = setting(env.CHAT_LLM_MODEL);
  if (model === null) return Result.fail("CHAT_LLM_MODEL");
  const base = HeraHttp.bearerOrigin(setting(env.CHAT_LLM_BASE_URL) ?? "");
  if (Result.isFailure(base)) return Result.fail("CHAT_LLM_BASE_URL");
  const prices = [env.CHAT_LLM_INPUT_PENCE_PER_MILLION, env.CHAT_LLM_OUTPUT_PENCE_PER_MILLION].map((raw) =>
    /^[1-9]\d{0,5}$/.test(setting(raw) ?? "") ? Number(raw) : null,
  );
  const [inputPencePerMillion, outputPencePerMillion] = prices;
  // A model priced at nothing would never reach the daily cap.
  if (inputPencePerMillion == null) return Result.fail("CHAT_LLM_INPUT_PENCE_PER_MILLION");
  if (outputPencePerMillion == null) return Result.fail("CHAT_LLM_OUTPUT_PENCE_PER_MILLION");
  const url = `${base.success.href.replace(/\/+$/, "")}/chat/completions`;
  return Result.succeed({ url, model, apiKey, inputPencePerMillion, outputPencePerMillion });
}

export function openAiCompatible(settings: ModelSettings, fetcher?: typeof fetch): ChatModelPort {
  const { url, model, apiKey, inputPencePerMillion, outputPencePerMillion } = settings;
  // Cloudflare AI Gateway's BYOK flow authenticates the gateway with `cf-aig-authorization` and injects the stored provider key.
  const authHeader: Record<string, string> =
    new URL(url).hostname === "gateway.ai.cloudflare.com"
      ? { "cf-aig-authorization": `Bearer ${apiKey}` }
      : { authorization: `Bearer ${apiKey}` };

  const reply: ChatModelPort["reply"] = (call, onText, signal) =>
    Effect.gen(function* () {
      const response = yield* HeraHttp.stream({
        url,
        method: "POST",
        headers: { ...authHeader, "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(wireBody(model, call)),
        redirect: "refuse",
        signal,
        ...(fetcher === undefined ? {} : { fetch: fetcher }),
      }).pipe(Effect.mapError(failure));

      let text = "";
      let usage: ModelReply["usage"] = null;
      let cut = false;
      const requests = new Map<number, { id: string; name: string; arguments: string; thoughtSignature?: string }>();

      const frames = Stream.fromAsyncIterable(
        HeraHttp.sseRead(response, { maxFrameBytes: MAX_FRAME_BYTES, maxBytes: MAX_REPLY_BYTES, sentinel: "[DONE]", signal }),
        broken,
      );
      yield* Stream.runForEach(frames, (frame) =>
        Effect.gen(function* () {
          const json = yield* Effect.try({ try: (): unknown => JSON.parse(frame), catch: broken });
          const chunk = yield* HeraSchema.decode(Chunk, json).pipe(Effect.mapError(broken));
          if (chunk.usage) {
            const { prompt_tokens: input, completion_tokens, total_tokens } = chunk.usage;
            // Some services leave a model's thinking out of `completion_tokens`, and charge for it.
            usage = { input, output: Math.max(completion_tokens, (total_tokens ?? 0) - input) };
          }
          const choice = chunk.choices?.[0];
          if (choice?.finish_reason === "length") cut = true;
          for (const part of choice?.delta?.tool_calls ?? []) {
            const index = part.index ?? requests.size;
            const held = requests.get(index) ?? { id: "", name: "", arguments: "" };
            held.id ||= part.id ?? "";
            held.name += part.function?.name ?? "";
            held.arguments += part.function?.arguments ?? "";
            const signature = part.extra_content?.google?.thought_signature;
            if (typeof signature === "string" && signature !== "") {
              if (signature.length > MAX_THOUGHT_SIGNATURE_CHARS) {
                return yield* new ModelFailedError({ reason: "signature_too_long", billable: true });
              }
              held.thoughtSignature ??= signature;
            }
            if (held.arguments.length > MAX_ARGUMENT_CHARS) return yield* new ModelFailedError({ reason: "arguments_too_long", billable: true });
            requests.set(index, held);
            if (requests.size > MAX_TOOL_REQUESTS) return yield* new ModelFailedError({ reason: "too_many_tools", billable: true });
          }
          const delta = choice?.delta?.content ?? "";
          if (delta !== "") {
            text += delta;
            yield* onText(delta);
          }
        }),
      );
      const toolRequests = [...requests.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(([index, held]) => ({ ...held, id: held.id === "" ? `call_${index}` : held.id }));
      return { text, toolRequests, usage, cut };
    });

  return {
    reply,
    ceiling: (call) => ({
      input: Math.ceil(new TextEncoder().encode(JSON.stringify(wireBody(model, call))).byteLength / BYTES_PER_TOKEN),
      output: MAX_OUTPUT_TOKENS,
    }),
    cost: ({ input, output }) => input * inputPencePerMillion + output * outputPencePerMillion,
  };
}
