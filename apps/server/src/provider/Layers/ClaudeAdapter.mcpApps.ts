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
 * An app's own requests of its server (`tools/call`, `resources/read`) go
 * through the same live CLI connection: `mcp_call` with `check_permissions`,
 * so the CLI decides each call exactly as it decides the agent's own call to
 * that tool (rules, permission mode, hooks), and `mcp_read_resource`. No
 * second connection is opened and no credential leaves the CLI.
 *
 * @module provider/Layers/ClaudeAdapter.mcpApps
 */
import type { McpAppSnapshotReference, McpAppToolDefinition } from "@ryco/contracts";
import { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import { mcpAppToolCallableByApp } from "@ryco/shared/mcpAppCalls";
import {
  MCP_APP_RESOURCE_SCHEME,
  mcpAppToolResourceUri,
  normalizeMcpCallToolResult,
  readMcpAppResourceDocument,
} from "@ryco/shared/mcpApp";
import { Cause, Duration, Effect, Predicate } from "effect";

import { persistMcpAppSnapshot } from "../../mcpApps/McpAppSnapshot.ts";
import { canonicalJsonValue } from "../../canonicalJson.ts";
import type {
  ClaudeMcpAppCall,
  ClaudeMcpServerStatus,
  ClaudeQueryRuntime,
  ClaudeSessionContext,
} from "./ClaudeAdapter.types.ts";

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

/** `mcp_call` decides the call as the model's own call to the tool would be (`check_permissions`). */
export const CLAUDE_CLI_CAPABILITY_MCP_CALL_CHECK_PERMISSIONS = "mcp_call_check_permissions_v1";
/** `mcp_call` hands back the server's own result, untouched and out of the model's context. */
export const CLAUDE_CLI_CAPABILITY_MCP_CALL_RESULT_NOT_FOR_MODEL =
  "mcp_call_result_not_for_model_v1";
/** `mcp_call` hands back a tool's error result (`isError`) rather than only its text. */
export const CLAUDE_CLI_CAPABILITY_MCP_CALL_SOFT_ERROR_RESULT = "mcp_call_soft_error_result_v1";

/**
 * How long an app's call may take, the person's approval included. The CLI
 * bounds the tool itself (two minutes by default); this bounds a call whose
 * approval nobody answers.
 */
export const CLAUDE_MCP_APP_CALL_TIMEOUT = Duration.minutes(10);
const CLAUDE_MCP_APP_READ_TIMEOUT = Duration.seconds(30);
const MAX_ERROR_MESSAGE_CHARS = 500;

/**
 * Whether this CLI can serve an app's calls. Without `check_permissions` the
 * CLI would run the tool with no permission check at all, so a CLI that does
 * not say it honours it is never sent one.
 */
export function claudeSupportsMcpAppCalls(capabilities: ReadonlySet<string> | undefined): boolean {
  return (
    claudeSupportsMcpApps(capabilities) &&
    capabilities?.has(CLAUDE_CLI_CAPABILITY_MCP_CALL_CHECK_PERMISSIONS) === true &&
    capabilities.has(CLAUDE_CLI_CAPABILITY_MCP_CALL_RESULT_NOT_FOR_MODEL)
  );
}

const refused = (message: string) => new McpAppCallError({ reason: "refused", message });
const unavailable = (message: string) => new McpAppCallError({ reason: "unavailable", message });

/** An error's text, without control characters and bounded, for the app and the thread. */
function errorText(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const text = raw
    // oxlint-disable-next-line no-control-regex -- control characters are what it removes
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_MESSAGE_CHARS);
  return text === "" ? "The MCP server could not answer." : text;
}

/** Claude Code's words for a call its permission check (or the person) refused. */
const DID_NOT_RUN_PREFIX = "The tool did not run: ";

export function claudeMcpAppCallFailure(cause: unknown): McpAppCallError {
  const message = errorText(cause);
  if (message.startsWith(DID_NOT_RUN_PREFIX)) {
    const declined = /User (declined|cancelled) tool execution/.test(message);
    return new McpAppCallError({ reason: declined ? "declined" : "refused", message });
  }
  return new McpAppCallError({ reason: "failed", message });
}

/**
 * The tool an app of `server` may call by `name`: on that same connected
 * server, named unambiguously (`findClaudeMcpTool`), and visible to apps.
 * Servers Ryco itself runs in the session never serve apps.
 */
export function resolveClaudeMcpAppTool(input: {
  readonly statuses: ReadonlyArray<ClaudeMcpServerStatus>;
  readonly hostServers: ReadonlyArray<string>;
  readonly server: string;
  readonly name: string;
}): { readonly toolName: string } | McpAppCallError {
  if (input.hostServers.includes(input.server)) {
    return refused("This server's tools are not available to apps.");
  }
  const status = input.statuses.find((candidate) => candidate.name === input.server);
  if (status === undefined || status.status !== "connected") {
    return unavailable(`The MCP server ${input.server} is not connected.`);
  }
  const toolName = `${claudeMcpToolPrefix(input.server)}${claudeMcpToolNamePart(input.name)}`;
  const match = findClaudeMcpTool(input.statuses, toolName);
  if (match === undefined || match.server !== input.server || match.tool.name !== input.name) {
    return refused(`The server has no tool ${input.name} this app can call.`);
  }
  if (!mcpAppToolCallableByApp(match.tool._meta)) {
    return refused(`The tool ${input.name} is not available to apps.`);
  }
  return { toolName };
}

/** A control response of `mcp_call` as an MCP `CallToolResult`. */
export function readClaudeMcpCallResponse(response: unknown): Record<string, unknown> {
  if (Predicate.isObject(response)) {
    const record = response as Record<string, unknown>;
    // A CLI's legacy shape: the tool's text alone.
    if (record.content === undefined && typeof record.toolResult === "string") {
      return normalizeMcpCallToolResult(record.toolResult) as Record<string, unknown>;
    }
  }
  return normalizeMcpCallToolResult(response) as Record<string, unknown>;
}

type McpAppQuery = Pick<ClaudeQueryRuntime, "mcpServerStatus" | "readMcpResource" | "request">;

/**
 * Calls a tool of the app's own server through the session's CLI, decided as
 * the agent's own call to it would be. An ask reaches the session's
 * `canUseTool` and shows as an approval; `registerApprovalOrigin` lets that
 * callback tell the app's call from the agent's.
 */
export const callClaudeMcpAppTool = (input: {
  readonly query: McpAppQuery;
  readonly capabilities: ReadonlySet<string> | undefined;
  readonly hostServers: ReadonlyArray<string>;
  readonly server: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** The call, registered in `calls` while the CLI may ask about it. */
  readonly call: ClaudeMcpAppCall;
  readonly calls: Set<ClaudeMcpAppCall>;
}): Effect.Effect<Record<string, unknown>, McpAppCallError> => {
  const { query } = input;
  const request = query.request?.bind(query);
  const mcpServerStatus = query.mcpServerStatus?.bind(query);
  if (
    !claudeSupportsMcpAppCalls(input.capabilities) ||
    request === undefined ||
    mcpServerStatus === undefined
  ) {
    return Effect.fail(
      unavailable("This Claude Code cannot run an app's tool calls. Update Claude Code."),
    );
  }
  return Effect.gen(function* () {
    const statuses = yield* Effect.tryPromise({
      try: () => mcpServerStatus(),
      catch: (cause) => unavailable(errorText(cause)),
    });
    const resolved = resolveClaudeMcpAppTool({
      statuses,
      hostServers: input.hostServers,
      server: input.server,
      name: input.name,
    });
    if (!("toolName" in resolved)) return yield* resolved;
    const { call, calls } = input;
    call.toolName = resolved.toolName;
    const response = yield* Effect.acquireUseRelease(
      Effect.sync(() => calls.add(call)),
      () =>
        Effect.tryPromise({
          try: () =>
            request({
              subtype: "mcp_call",
              tool: resolved.toolName,
              arguments: input.arguments,
              check_permissions: true,
              result_not_for_model: true,
              ...(input.capabilities?.has(CLAUDE_CLI_CAPABILITY_MCP_CALL_SOFT_ERROR_RESULT)
                ? { soft_error_result: true }
                : {}),
            }),
          catch: claudeMcpAppCallFailure,
        }).pipe(
          // The caller went away: withdraw any approval the call is waiting for, so the CLI
          // refuses it. A tool already running finishes in the CLI; its result is dropped.
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              call.cancelled = true;
              // Cancelling removes the entry, so iterate over a copy.
              for (const cancel of Array.from(call.approvals)) cancel();
            }),
          ),
        ),
      () => Effect.sync(() => calls.delete(call)),
    );
    return readClaudeMcpCallResponse(response.response);
  }).pipe(
    Effect.timeoutOrElse({
      duration: CLAUDE_MCP_APP_CALL_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new McpAppCallError({ reason: "failed", message: "The tool call took too long." }),
        ),
    }),
  );
};

/** Reads a `ui://` resource of the app's own server through the session's CLI. */
export const readClaudeMcpAppResource = (input: {
  readonly query: McpAppQuery;
  readonly capabilities: ReadonlySet<string> | undefined;
  readonly hostServers: ReadonlyArray<string>;
  readonly server: string;
  readonly uri: string;
}): Effect.Effect<Record<string, unknown>, McpAppCallError> => {
  const { query } = input;
  const readMcpResource = query.readMcpResource?.bind(query);
  if (!claudeSupportsMcpApps(input.capabilities) || readMcpResource === undefined) {
    return Effect.fail(unavailable("This Claude Code cannot read an app's resources."));
  }
  if (input.hostServers.includes(input.server)) {
    return Effect.fail(refused("This server's resources are not available to apps."));
  }
  if (!input.uri.startsWith(MCP_APP_RESOURCE_SCHEME)) {
    return Effect.fail(refused("Only ui:// resources can be read."));
  }
  return Effect.tryPromise({
    try: () => readMcpResource(input.server, input.uri),
    catch: (cause) => new McpAppCallError({ reason: "failed", message: errorText(cause) }),
  }).pipe(
    Effect.map(({ contents }) => ({ contents: Array.isArray(contents) ? contents : [] })),
    Effect.timeoutOrElse({
      duration: CLAUDE_MCP_APP_READ_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new McpAppCallError({ reason: "failed", message: "The resource read took too long." }),
        ),
    }),
  );
};

/** A call's arguments as the key an approval's input is matched against. */
export function claudeMcpAppCallInputKey(input: unknown): string {
  return JSON.stringify(canonicalJsonValue(input ?? {}));
}

/**
 * The app call an approval the CLI asks for belongs to: one running for this
 * tool with these arguments, when the tool use id is none of the agent's own
 * tools in flight. Undefined for the agent's own calls.
 */
export function findClaudeMcpAppCallForApproval(
  context: {
    readonly mcpAppCalls: ReadonlySet<ClaudeMcpAppCall>;
    readonly inFlightTools: ReadonlyMap<number, { readonly itemId: string }>;
  },
  input: {
    readonly toolName: string;
    readonly toolInput: Record<string, unknown>;
    readonly toolUseId: string | undefined;
  },
): ClaudeMcpAppCall | undefined {
  if (context.mcpAppCalls.size === 0 || !input.toolName.startsWith("mcp__")) return undefined;
  if (input.toolUseId !== undefined) {
    for (const tool of context.inFlightTools.values()) {
      if (tool.itemId === input.toolUseId) return undefined;
    }
  }
  const key = claudeMcpAppCallInputKey(input.toolInput);
  for (const call of context.mcpAppCalls) {
    if (call.toolName === input.toolName && call.inputKey === key) return call;
  }
  return undefined;
}

/**
 * Whether an app's resource read runs at once or asks first: as the session's
 * access mode treats a read-only MCP call. Full access and Auto run it; the
 * modes that ask before an MCP tool (approval-required, auto-accept-edits,
 * and Auto that Claude Code refused) ask.
 */
export function claudeMcpAppReadPolicy(context: {
  readonly runtimeMode: ClaudeSessionContext["session"]["runtimeMode"];
  readonly basePermissionMode: ClaudeSessionContext["basePermissionMode"];
}): "allow" | "ask" {
  if (context.runtimeMode === "full-access") return "allow";
  return context.basePermissionMode === "auto" ? "allow" : "ask";
}
