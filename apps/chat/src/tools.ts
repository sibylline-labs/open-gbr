/** The tools the concierge may run, and how far each answer can be trusted. */
import { HeraError } from "@sibylline-labs/hera";
import type { PolicyResult } from "@open-gbr/rail-core";
import { type ReadOnlyToolResults, type RailReadPorts, runReadOnlyTool } from "@open-gbr/rail-tools";
import { Effect, Option, Schema } from "effect";
import type { AftercareSnapshot, Provenance } from "./contract.ts";
import { type AftercareToolResults, isAftercareToolName, runAftercareTool } from "./aftercare-tools.ts";
import { lookUpPolicy, POLICY_TOOL_NAME, type PolicyFacts } from "./policy-tool.ts";
import type { ChatToolName } from "./tool-names.ts";

export type ChatToolResults = ReadOnlyToolResults & AftercareToolResults & { readonly rail_lookup_policy: PolicyResult };

/** What a page is sent of one answer, and what a model is. A whole map of Great Britain is neither's business. */
const MAX_CARD_CHARS = 65_536;
const MAX_MODEL_CHARS = 6_000;

export type ToolAnswer<N extends ChatToolName = ChatToolName> =
  | { readonly ok: true; readonly tool: N; readonly data: ChatToolResults[N]; readonly provenance: Provenance }
  | { readonly ok: false; readonly tool: N; readonly code: string; readonly message: string };

/** Hera's routes put an answer beside its own members. Only the answer is wanted. */
const Enveloped = Schema.Struct({ ok: Schema.Literal(true), data: Schema.Unknown, request_id: Schema.String });
const unwrap = (answer: unknown): unknown =>
  Option.match(Schema.decodeUnknownOption(Enveloped)(answer), { onNone: () => answer, onSome: ({ data }) => data });

const TRUST: Readonly<Record<string, Provenance>> = {
  live: "live",
  "rdm-live-snapshot": "live",
  "published-timetable": "timetable",
  "exact-corridor-timetable": "timetable",
  "national-network-model": "estimate",
  // The times are published and the fares are not, and it is the fare a card shows.
  "published-timetable-modelled-fares": "estimate",
  fixture: "sample",
  simulated: "sample",
};
const Sourced = Schema.Struct({
  source: Schema.optionalKey(Schema.String),
  dataSource: Schema.optionalKey(Schema.String),
  feed: Schema.optionalKey(Schema.Struct({ mode: Schema.String, health: Schema.String })),
});
/** The feed's own word for where an answer came from, or null when it does not say. */
export function sourceOf(data: unknown): string | null {
  const said = Option.getOrNull(Schema.decodeUnknownOption(Sourced)(data));
  // A rule leaning on this must warn, as for any feed that is not live.
  if (said?.feed?.mode === "live" && said.feed.health !== "fresh") return "stale";
  return said?.feed?.mode ?? said?.dataSource ?? said?.source ?? null;
}
function provenanceOf(data: unknown): Provenance {
  const said = Option.getOrNull(Schema.decodeUnknownOption(Sourced)(data));
  if (said === null) return "unstated";
  // A live feed that has gone quiet is not showing trains as they are now.
  if (said.feed?.mode === "live") return said.feed.health === "fresh" ? "live" : "unstated";
  return TRUST[sourceOf(data) ?? ""] ?? "unstated";
}

const refusal = (error: unknown): { readonly code: string; readonly message: string } =>
  HeraError.is(error) || HeraError.isDefinedError(error)
    ? { code: error.code, message: error.publicMessage }
    : { code: "internal_unavailable", message: "That could not be looked up" };

/** Never fails: a tool that could not answer is an answer too. */
export const useTool = (
  ports: RailReadPorts,
  tool: ChatToolName,
  args: unknown,
  facts: PolicyFacts,
  aftercare?: AftercareSnapshot,
): Effect.Effect<ToolAnswer> =>
  tool === POLICY_TOOL_NAME
    ? // A rule has no feed of its own. What its answer leans on is said in its warnings.
      Effect.map(lookUpPolicy(args, facts), (data) => ({ ok: true as const, tool, data, provenance: "unstated" as const }))
    : isAftercareToolName(tool)
      ? runAftercareTool(tool, args, aftercare)
      : runReadOnlyTool(ports, tool, args).pipe(
          Effect.map((answer) => {
            const data = unwrap(answer) as ReadOnlyToolResults[typeof tool];
            return { ok: true as const, tool, data, provenance: provenanceOf(data) };
          }),
          Effect.catch((error) => Effect.succeed({ ok: false as const, tool, ...refusal(error) })),
        );

/** The answer for a page's card, or null when it is too large for one. */
export const forCard = (data: unknown): unknown => (JSON.stringify(data).length > MAX_CARD_CHARS ? null : data);

/** What identifies a ticket, an order or a passenger's health stays out of the model's sight. */
const PRIVATE = new Set([
  "utn",
  "ubi",
  "sequence9",
  "barcode",
  "barcode233",
  "payload",
  "assistFlags",
  "requestId",
  "reconcileKey",
  "notes",
  "needs",
]);
export function forModel(answer: ToolAnswer): string {
  if (!answer.ok) return JSON.stringify({ error: answer.message });
  const { data, provenance } = answer;
  const json = JSON.stringify({ provenance, data }, (key, value: unknown) => (PRIVATE.has(key) ? undefined : value));
  return json.length > MAX_MODEL_CHARS ? `${json.slice(0, MAX_MODEL_CHARS)} [cut short]` : json;
}

/** The arguments a model wrote, or undefined when they are not JSON. */
export const readArguments = (json: string): unknown => {
  try {
    return JSON.parse(json === "" ? "{}" : json) as unknown;
  } catch {
    return undefined;
  }
};
