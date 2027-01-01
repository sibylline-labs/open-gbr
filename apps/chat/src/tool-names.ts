/** Every tool the concierge can name: the nine that read the railway, and the one that reads its rules. None changes anything. */
import { isReadOnlyToolName, READ_ONLY_TOOLS, type ReadOnlyToolName, type ToolDefinition } from "@open-gbr/rail-tools/catalog";
import { POLICY_TOOL, POLICY_TOOL_NAME } from "./policy-tool.ts";

export type ChatToolName = ReadOnlyToolName | typeof POLICY_TOOL_NAME;

/** Every tool a model is offered. */
export const CHAT_TOOLS: ReadonlyArray<ToolDefinition<ChatToolName>> = [...READ_ONLY_TOOLS, POLICY_TOOL];
export const isChatToolName = (name: string): name is ChatToolName => name === POLICY_TOOL_NAME || isReadOnlyToolName(name);
