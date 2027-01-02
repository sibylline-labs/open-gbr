/**
 * Answers one turn as a stream of events.
 *
 * Invariants:
 *  - Settings are checked, then the budget is reserved, then anything else happens. A refusal of either is problem+json.
 *  - Every further call to a model, and every batch of tools, is reserved before it is made.
 *  - A tool runs only when its name is one of `CHAT_TOOLS`, which all read. A model that asks for another is told there is none.
 */
import { Hera, HeraError } from "@sibylline-labs/hera";
import { HeraHttp, type HeraSseOutcome } from "@sibylline-labs/hera/http";
import type { RailReadPorts } from "@open-gbr/rail-tools";
import { Cause, Clock, Duration, Effect, Queue, Result, Stream } from "effect";
import { type ChatClients, openBarcode } from "./clients.ts";
import { ChatCodes, type ChatEvent, type ChatTurnInput, STREAM_END } from "./contract.ts";
import { copyFor, say } from "./copy.ts";
import { type ChatEnv, setting } from "./env.ts";
import { readQuestion } from "./intent.ts";
import { log, misconfigured } from "./log.ts";
import { type ChatModelPort, type ModelCall, ModelFailedError, type ModelMessage, type ModelReply } from "./model.ts";
import { type ChatBudget, chatBudget } from "./namer.ts";
import { promptFor } from "./prompt.ts";
import { proposalsFrom } from "./proposal.ts";
import type { PolicyFacts } from "./policy-tool.ts";
import { CHAT_TOOLS, type ChatToolName, isChatToolName } from "./tool-names.ts";
import { forCard, forModel, readArguments, sourceOf, type ToolAnswer, useTool } from "./tools.ts";

/** Calls to a model in one turn. The last is given no tools, so it has to answer. */
const MAX_ROUNDS = 4;
const MAX_TURN_MS = 60_000;
const KEEPALIVE = Duration.seconds(15);

const STREAM_ERRORS = {
  messages: {
    chat_stream_failed: "The concierge stopped part-way. Ask again",
    chat_model_unavailable: "The concierge cannot answer just now. Try again shortly",
    chat_timed_out: "The concierge took too long. Ask again",
  },
  classify: (cause: unknown) => {
    if (cause instanceof ModelFailedError) return "chat_model_unavailable" as const;
    if (cause instanceof DOMException && cause.name === "TimeoutError") return "chat_timed_out" as const;
    return "chat_stream_failed" as const;
  },
};

interface Tally {
  rounds: number;
  /** Tokens, under a name the logger does not take for a credential. */
  model_units: number;
  micropence: number;
  readonly tools: ChatToolName[];
}
type Finish = (ChatEvent & { readonly type: "done" })["finish"];

interface Turn {
  readonly input: ChatTurnInput;
  readonly question: string;
  readonly ports: RailReadPorts;
  readonly budget: ChatBudget;
  readonly tally: Tally;
  readonly emit: (event: ChatEvent) => Effect.Effect<unknown>;
  /** Aborted when the page has gone or the turn has run out of time. */
  readonly signal: AbortSignal;
  readonly today: string;
  /** What this turn's look-ups have read so far, for a rule to lean on. */
  readonly read: { readonly sources: string[]; board?: PolicyFacts["board"] };
}

const keys = ({ sessionKey, accountKey }: ChatTurnInput) => ({ sessionKey, accountKey });
const isSpent = (error: unknown): boolean => HeraError.is(error) && ChatCodes.codes.chat_budget_exhausted === error.code;

function noteRead(read: Turn["read"], answer: ToolAnswer & { readonly ok: true }) {
  const source = sourceOf(answer.data);
  if (source !== null) read.sources.push(source);
  if (answer.tool === "rail_live_departures" || answer.tool === "rail_check_delay_repay") {
    const { source: feed, generatedAt } = (answer as ToolAnswer<"rail_live_departures"> & { readonly ok: true }).data;
    read.board = { source: feed, observedAt: generatedAt };
  }
}

/** Runs one tool, and tells the page what was asked, what came back and what may be signed. */
const lookUp = Hera.fn("Chat.lookUp")(function* (turn: Turn, id: string, tool: ChatToolName, args: unknown) {
  const { emit, ports, question, input, tally, today, read } = turn;
  tally.tools.push(tool);
  yield* emit({ type: "tool_call", id, tool });
  const answer: ToolAnswer = yield* useTool(
    ports,
    tool,
    args,
    {
      passenger: input.passenger,
      route: input.route,
      today,
      feedSources: read.sources,
      ...(read.board === undefined ? {} : { board: read.board }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    },
    input.aftercare,
  );
  if (answer.ok) noteRead(read, answer);
  yield* emit(
    answer.ok
      ? { type: "tool_result", id, tool, ok: true, provenance: answer.provenance, data: forCard(answer.data) }
      : { type: "tool_result", id, tool, ok: false, code: answer.code, message: answer.message },
  );
  const offers = proposalsFrom(question, args, answer, input.passenger, input.messages);
  for (const proposal of offers) yield* emit({ type: "action_proposal", proposal });
  return { answer, offers: offers.length };
});

/** True when the calls fit the conversation's cap, and false when they do not. */
const reserveTools = (turn: Turn, toolCalls: number) =>
  turn.budget.reserve({ ...keys(turn.input), turns: 0, toolCalls, tokens: 0, micropence: 0 }).pipe(
    Effect.as(true),
    Effect.catch((error) => (isSpent(error) ? Effect.succeed(false) : Effect.fail(error))),
  );

/** Reads the question by rule and answers from one tool. It costs nothing, and needs no key. */
const answerByRule = Hera.fn("Chat.answerByRule")(function* (turn: Turn) {
  const { input, question, emit } = turn;
  const reading = readQuestion(question, input.route, input.passenger);
  if ("say" in reading) {
    yield* emit({ type: "text", delta: copyFor(input.locale)[reading.say] });
    return "complete" as Finish;
  }
  if (!(yield* reserveTools(turn, 1))) return "budget" as Finish;
  const { answer, offers } = yield* lookUp(turn, "call_1", reading.tool, reading.args);
  yield* emit({ type: "text", delta: say(answer, input.locale, offers) });
  return "complete" as Finish;
});

/** What a call may use at most, as the budget counts it. */
const ceilingOf = (model: ChatModelPort, call: ModelCall) => {
  const most = model.ceiling(call);
  return { tokens: most.input + most.output, micropence: model.cost(most) };
};

/** Makes one reserved call and settles it for what it used. */
const callModel = Hera.fn("Chat.callModel")(function* (
  { budget, emit, tally, signal }: Turn,
  model: ChatModelPort,
  call: ModelCall,
  reservationId: string | null,
) {
  const settle = (tokens: number, micropence: number) => {
    tally.model_units += tokens;
    tally.micropence += micropence;
    return reservationId === null
      ? Effect.void
      : budget.settle({ reservationId, tokens, micropence }).pipe(
          // What was reserved stays charged, which is the safe way to be wrong.
          Effect.catch(() => log.warn("chat.unsettled", {})),
        );
  };
  const held = ceilingOf(model, call);
  tally.rounds += 1;
  const reply: ModelReply = yield* model.reply(call, (delta) => emit({ type: "text", delta }), signal).pipe(
    Effect.tapError(({ reason, billable }) =>
      Effect.andThen(log.error("chat.model_failed", { reason }), billable ? settle(held.tokens, held.micropence) : settle(0, 0)),
    ),
  );
  yield* reply.usage === null
    ? settle(held.tokens, held.micropence)
    : settle(reply.usage.input + reply.usage.output, model.cost(reply.usage));
  return reply;
});

const answerByModel = Hera.fn("Chat.answerByModel")(function* (
  turn: Turn,
  model: ChatModelPort,
  prompt: ReturnType<typeof promptFor>,
  first: string | null,
) {
  const { input, budget } = turn;
  const messages: ModelMessage[] = [...prompt.messages];
  let reservationId = first;
  for (let round = 1; ; round += 1) {
    const call: ModelCall = { messages, tools: round < MAX_ROUNDS ? CHAT_TOOLS : [] };
    if (round > 1) {
      const reserved = yield* budget.reserve({ ...keys(input), turns: 0, toolCalls: 0, ...ceilingOf(model, call) }).pipe(
        Effect.catch((error) => (isSpent(error) ? Effect.succeed(null) : Effect.fail(error))),
      );
      if (reserved === null) return "budget" as Finish;
      reservationId = reserved.reservationId;
    }
    const reply = yield* callModel(turn, model, call, reservationId);
    if (reply.cut) return "length" as Finish;
    if (reply.toolRequests.length === 0 || call.tools.length === 0) return "complete" as Finish;

    messages.push({ role: "assistant", content: reply.text === "" ? null : reply.text, toolRequests: reply.toolRequests });
    const allowed = reply.toolRequests.filter(({ name }) => isChatToolName(name)).length;
    if (allowed > 0 && !(yield* reserveTools(turn, allowed))) return "budget" as Finish;
    for (const { id, name, arguments: written } of reply.toolRequests) {
      if (!isChatToolName(name)) {
        // The name is the model's own words, so it is not written down.
        yield* log.warn("chat.tool_refused", { round });
        messages.push({ role: "tool", toolRequestId: id, content: '{"error":"There is no such tool"}' });
        continue;
      }
      const { answer } = yield* lookUp(turn, id, name, readArguments(prompt.reveal(written)) ?? null);
      messages.push({ role: "tool", toolRequestId: id, content: forModel(answer) });
    }
  }
});

/** The concierge's answer to one turn, or why there is none. */
export const answerTurn = Hera.fn("Chat.answerTurn")(function* (
  { env, clients }: { readonly env: ChatEnv; readonly clients: ChatClients },
  input: ChatTurnInput,
) {
  const mode = setting(env.CHAT_MODE);
  if (mode !== null && mode !== "deterministic") return yield* misconfigured("CHAT_MODE");
  const started = yield* Clock.currentTimeMillis;
  const prompt = promptFor(input, new Date(started).toISOString().slice(0, 10));

  let model: ChatModelPort | null = null;
  if (mode === null) {
    if (Result.isFailure(clients.aiGateway)) return yield* misconfigured(clients.aiGateway.failure);
    model = clients.aiGateway.success;
  }
  const budget = chatBudget(env);
  const { reservationId, turnsLeft } = yield* budget.reserve({
    ...keys(input),
    turns: 1,
    toolCalls: 0,
    ...(model === null ? { tokens: 0, micropence: 0 } : ceilingOf(model, { messages: prompt.messages, tools: CHAT_TOOLS })),
  });

  const tally: Tally = { rounds: 0, model_units: 0, micropence: 0, tools: [] };
  const { journey, darwin, live } = clients;
  const events = (signal: AbortSignal) => Stream.callback<ChatEvent, unknown>((queue) => {
    const emit = (event: ChatEvent) => Queue.offer(queue, event);
    const turn: Turn = {
      input,
      question: input.messages.at(-1)!.content,
      ports: { journey, darwin, live, openBarcode },
      budget,
      tally,
      emit,
      signal,
      today: new Date(started).toISOString().slice(0, 10),
      read: { sources: [] },
    };
    return Effect.gen(function* () {
      yield* emit({ type: "open", mode: model === null ? "deterministic" : "model", signedIn: input.accountKey !== null });
      const finish = yield* model === null ? answerByRule(turn) : answerByModel(turn, model, prompt, reservationId);
      yield* emit({ type: "done", finish, turnsLeft });
      yield* Queue.end(queue);
    }).pipe(Effect.catchCause((cause) => Queue.failCause(queue, cause as Cause.Cause<unknown>)));
  });

  return yield* HeraHttp.sse(events, {
    sentinel: STREAM_END,
    keepalive: { interval: KEEPALIVE },
    errors: STREAM_ERRORS,
    signal: AbortSignal.timeout(MAX_TURN_MS),
    onEnd: ({ _tag: ended, ...rest }: HeraSseOutcome<keyof typeof STREAM_ERRORS.messages>) =>
      log.sync.info("chat.turn", {
        mode: model === null ? "deterministic" : "model",
        outcome: "code" in rest ? rest.code : ended,
        signed_in: input.accountKey !== null,
        messages: input.messages.length,
        latency_ms: Date.now() - started,
        ...tally,
      }),
  });
});
