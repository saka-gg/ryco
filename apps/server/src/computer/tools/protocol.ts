// Adapted from Synara v0.9.1; see docs/licenses/synara-computer-use.txt.
/**
 * MCP (Model Context Protocol) tool shapes the computer tools return.
 *
 * Ryco serves these tools through its Agent Control MCP endpoint, whose
 * JSON-RPC handling lives in agentControl/Mcp/jsonRpc.ts.
 *
 * @module computer/tools/protocol
 */

export type JsonRpcId = string | number | null;

/**
 * MCP `_meta` on a tool definition: namespaced hints a client may honour.
 *
 * The spec reserves `_meta` for exactly this and requires clients to ignore
 * namespaces they do not know, so every key here is inert for every consumer
 * except the one that defined it. The shape is closed rather than an open
 * record: each key has to be a documented, verified contract with some client,
 * and a typo in a namespaced string key is otherwise undetectable.
 *
 * - `anthropic/alwaysLoad`: the Claude Code harness includes this tool's schema
 *   in the prompt instead of deferring it behind its tool-search indirection
 *   (equivalent to `defer_loading: false` on the API). Verified against the
 *   2.1.x CLI's generic MCP tool normalization, which reads it for any server
 *   type, and documented in `@anthropic-ai/claude-agent-sdk`.
 * - `anthropic/searchHint`: replaces the description the same harness indexes
 *   (and sends) for a *deferred* tool. Unused today — see computerTools.ts.
 */
export interface McpToolMeta {
  readonly "anthropic/alwaysLoad"?: boolean;
  readonly "anthropic/searchHint"?: string;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  readonly _meta?: McpToolMeta;
}

export interface McpToolCallResult {
  readonly content: ReadonlyArray<
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  >;
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
}

export function mcpToolResultError(text: string): McpToolCallResult {
  return { content: [{ type: "text", text }], isError: true };
}
