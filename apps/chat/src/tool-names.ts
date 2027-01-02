/** Every tool the concierge can name: the nine that read the railway, the one that reads its rules, and four read-only Aftercare lookups. None changes anything. */
import { isReadOnlyToolName, READ_ONLY_TOOLS, type ReadOnlyToolName, type ToolDefinition } from "@open-gbr/rail-tools/catalog";
import { AFTERCARE_TOOLS, type AftercareToolName, isAftercareToolName } from "./aftercare-tools.ts";
import { POLICY_TOOL, POLICY_TOOL_NAME } from "./policy-tool.ts";

export type ChatToolName = ReadOnlyToolName | typeof POLICY_TOOL_NAME | AftercareToolName;

/** Every tool a model is offered. */
export const CHAT_TOOLS: ReadonlyArray<ToolDefinition<ChatToolName>> = [...READ_ONLY_TOOLS, POLICY_TOOL, ...AFTERCARE_TOOLS];
export const isChatToolName = (name: string): name is ChatToolName =>
  name === POLICY_TOOL_NAME || isAftercareToolName(name) || isReadOnlyToolName(name);
