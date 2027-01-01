/** Runs a tool for the concierge, and says how far its answer can be trusted. */
import { HeraError } from "@sibylline-labs/hera";
import { type ReadOnlyToolName, type ReadOnlyToolResults, type RailReadPorts, runReadOnlyTool } from "@open-gbr/rail-tools";
import { Effect, Option, Schema } from "effect";
import type { Provenance } from "./contract.ts";

/** What a page is sent of one answer, and what a model is. A whole map of Great Britain is neither's business. */
const MAX_CARD_CHARS = 65_536;
const MAX_MODEL_CHARS = 6_000;

export type ToolAnswer<N extends ReadOnlyToolName = ReadOnlyToolName> =
  | { readonly ok: true; readonly tool: N; readonly data: ReadOnlyToolResults[N]; readonly provenance: Provenance }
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
  fixture: "sample",
  simulated: "sample",
};
const Sourced = Schema.Struct({
  source: Schema.optionalKey(Schema.String),
  dataSource: Schema.optionalKey(Schema.String),
  feed: Schema.optionalKey(Schema.Struct({ mode: Schema.String, health: Schema.String })),
});
function provenanceOf(data: unknown): Provenance {
  const said = Option.getOrNull(Schema.decodeUnknownOption(Sourced)(data));
  if (said === null) return "unstated";
  // A live feed that has gone quiet is not showing trains as they are now.
  if (said.feed?.mode === "live") return said.feed.health === "fresh" ? "live" : "unstated";
  return TRUST[said.feed?.mode ?? said.dataSource ?? said.source ?? ""] ?? "unstated";
}

const refusal = (error: unknown): { readonly code: string; readonly message: string } =>
  HeraError.is(error) || HeraError.isDefinedError(error)
    ? { code: error.code, message: error.publicMessage }
    : { code: "internal_unavailable", message: "That could not be looked up" };

/** Never fails: a tool that could not answer is an answer too. */
export const useTool = <N extends ReadOnlyToolName>(ports: RailReadPorts, tool: N, args: unknown): Effect.Effect<ToolAnswer<N>> =>
  runReadOnlyTool(ports, tool, args).pipe(
    Effect.map((answer) => {
      const data = unwrap(answer) as ReadOnlyToolResults[N];
      return { ok: true as const, tool, data, provenance: provenanceOf(data) };
    }),
    Effect.catch((error) => Effect.succeed({ ok: false as const, tool, ...refusal(error) })),
  );

/** The answer for a page's card, or null when it is too large for one. */
export const forCard = (data: unknown): unknown => (JSON.stringify(data).length > MAX_CARD_CHARS ? null : data);

/** What identifies a ticket stays out of the model's sight. */
const PRIVATE = new Set(["utn", "ubi", "sequence9", "barcode", "barcode233", "payload"]);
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
