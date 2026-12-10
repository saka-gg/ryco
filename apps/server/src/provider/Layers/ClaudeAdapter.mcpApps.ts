/**
 * MCP Apps (SEP-1865) for Claude sessions: when a tool of a connected MCP
 * server declares a `ui://` resource, the adapter reads that resource through
 * Claude Code (which dialed the server) and stores it with the call's input
 * and result (`mcpApps/McpAppSnapshot`). The tool's `item.completed` then
 * names the snapshot, and the thread shows the app.
 *
 * Needs a Claude Code that reports tool UI metadata and can read `ui://`
 * resources (advertised on `system/init`); older ones keep a plain tool row.
 *
 * @module provider/Layers/ClaudeAdapter.mcpApps
 */
import type { McpAppSnapshotReference, McpAppToolDefinition } from "@ryco/contracts";
import {
  mcpAppToolResourceUri,
  normalizeMcpCallToolResult,
  readMcpAppResourceDocument,
} from "@ryco/shared/mcpApp";
import { Cause, Duration, Effect, Predicate } from "effect";

import { persistMcpAppSnapshot } from "../../mcpApps/McpAppSnapshot.ts";
import type { ClaudeMcpServerStatus, ClaudeQueryRuntime } from "./ClaudeAdapter.types.ts";

/** Tools carry their `_meta.ui` in `mcpServerStatus`. */
export const CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META = "mcp_tool_ui_meta_v1";
/** `readMcpResource` reads a `ui://` resource from a server Claude Code dialed. */
export const CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE = "mcp_read_resource_v1";

/**
 * How long a capture may take. It runs where the tool result is handled, so a
 * slow MCP server delays this session's later events by at most this long;
 * the tool row then shows without its app.
 */
const CLAUDE_MCP_APP_CAPTURE_TIMEOUT = Duration.seconds(10);

export function claudeSupportsMcpApps(capabilities: ReadonlySet<string> | undefined): boolean {
  return (
    capabilities?.has(CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META) === true &&
    capabilities.has(CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE)
  );
}

/** Claude Code replaces characters outside `[a-zA-Z0-9_-]` in MCP tool and server names. */
export const claudeMcpToolNamePart = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

/** Claude Code's `mcp__<server>__` prefix; it also collapses and trims `_` in `claude.ai ` connector names. */
export function claudeMcpToolPrefix(server: string): string {
  const part = claudeMcpToolNamePart(server);
  return `mcp__${server.startsWith("claude.ai ") ? part.replace(/_+/g, "_").replace(/^_|_$/g, "") : part}__`;
}

/**
 * The connected server and tool a Claude tool name (`mcp__<server>__<tool>`)
 * runs, or undefined when the name is not exactly one tool's. Claude Code
 * routes `mcp__a__b__tool` by prefix, so a server whose prefix overlaps
 * another's (`a` and `a__b`) is ambiguous and never matched: otherwise one
 * server's tool could present another server's app.
 */
export function findClaudeMcpTool(
  statuses: ReadonlyArray<ClaudeMcpServerStatus>,
  toolName: string,
):
  | {
      readonly server: string;
      readonly tool: NonNullable<ClaudeMcpServerStatus["tools"]>[number];
    }
  | undefined {
  const matches = statuses.flatMap((status) => {
    if (status.status !== "connected") return [];
    const prefix = claudeMcpToolPrefix(status.name);
    if (!toolName.startsWith(prefix)) return [];
    return (status.tools ?? [])
      .filter((tool) => `${prefix}${claudeMcpToolNamePart(tool.name)}` === toolName)
      .map((tool) => ({ server: status.name, tool }));
  });
  const [match, ...others] = matches;
  if (match === undefined || others.length > 0) return undefined;
  const prefix = claudeMcpToolPrefix(match.server);
  const overlaps = statuses.some((status) => {
    if (status.name === match.server) return false;
    const other = claudeMcpToolPrefix(status.name);
    return other.startsWith(prefix) || prefix.startsWith(other);
  });
  return overlaps ? undefined : match;
}

/**
 * The tool as the app is told about it. Claude reports annotations as
 * `readOnly`/`destructive`/`openWorld`, MCP as `*Hint`; it reports no input
 * schema, and the MCP Apps SDK requires one.
 */
export function claudeMcpToolDefinition(
  tool: NonNullable<ClaudeMcpServerStatus["tools"]>[number],
): McpAppToolDefinition {
  const annotations = tool.annotations ?? {};
  const hints = {
    ...(annotations.readOnly === undefined ? {} : { readOnlyHint: annotations.readOnly }),
    ...(annotations.destructive === undefined ? {} : { destructiveHint: annotations.destructive }),
    ...(annotations.openWorld === undefined ? {} : { openWorldHint: annotations.openWorld }),
  };
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: { type: "object" },
    ...(Object.keys(hints).length === 0 ? {} : { annotations: hints }),
    ...(tool._meta === undefined ? {} : { _meta: tool._meta }),
  };
}

/** The raw `tool_use_result` of a tool result frame, whatever its shape. */
export function readClaudeRawToolUseResult(message: unknown): unknown {
  return Predicate.isObject(message)
    ? (message as { readonly tool_use_result?: unknown }).tool_use_result
    : undefined;
}

/**
 * Captures the app of a finished MCP tool call, or undefined when the tool
 * has none, the CLI cannot read it, or anything fails (logged; the tool row
 * shows as it always did).
 */
export const captureClaudeMcpApp = (input: {
  readonly query: Pick<ClaudeQueryRuntime, "mcpServerStatus" | "readMcpResource">;
  readonly capabilities: ReadonlySet<string> | undefined;
  /** MCP servers Ryco itself runs in the session; their tools are never apps. */
  readonly hostServers: ReadonlyArray<string>;
  readonly attachmentsDir: string;
  readonly threadId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolInput: Record<string, unknown>;
  /** The frame's `tool_use_result`, else the `tool_result` block's content. */
  readonly toolResult: unknown;
}): Effect.Effect<McpAppSnapshotReference | undefined> => {
  const { query } = input;
  // SDK Query methods: called on the query, never detached from it.
  const readMcpResource = query.readMcpResource?.bind(query);
  const mcpServerStatus = query.mcpServerStatus?.bind(query);
  if (
    !input.toolName.startsWith("mcp__") ||
    !claudeSupportsMcpApps(input.capabilities) ||
    readMcpResource === undefined ||
    mcpServerStatus === undefined ||
    input.hostServers.some((server) => input.toolName.startsWith(claudeMcpToolPrefix(server)))
  ) {
    return Effect.succeed(undefined);
  }
  return Effect.gen(function* () {
    const statuses = yield* Effect.tryPromise(() => mcpServerStatus());
    const match = findClaudeMcpTool(statuses, input.toolName);
    const resourceUri = mcpAppToolResourceUri(match?.tool._meta);
    if (match === undefined || resourceUri === undefined) return undefined;
    const { contents } = yield* Effect.tryPromise(() => readMcpResource(match.server, resourceUri));
    const document = readMcpAppResourceDocument(contents, resourceUri);
    if (document === undefined) return undefined;
    if ("tooLarge" in document) {
      yield* Effect.logWarning(
        "MCP app document exceeds the size limit; showing a plain tool row.",
        {
          server: match.server,
          resourceUri,
        },
      );
      return undefined;
    }
    return yield* persistMcpAppSnapshot({
      attachmentsDir: input.attachmentsDir,
      threadId: input.threadId,
      server: match.server,
      resourceUri,
      toolCallId: input.toolCallId,
      tool: claudeMcpToolDefinition(match.tool),
      document,
      toolInput: input.toolInput,
      toolResult: normalizeMcpCallToolResult(input.toolResult),
    });
  }).pipe(
    Effect.timeout(CLAUDE_MCP_APP_CAPTURE_TIMEOUT),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Failed to capture an MCP app; showing a plain tool row.", {
            toolName: input.toolName,
            cause,
          }).pipe(Effect.as(undefined)),
    ),
  );
};
