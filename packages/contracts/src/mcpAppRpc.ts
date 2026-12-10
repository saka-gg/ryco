/**
 * MCP app RPCs: an app's requests of its own MCP server (MCP Apps
 * `tools/call` and `resources/read`), made through the node. The frame posts
 * them to its host, the host sends them here, and the node makes them through
 * the provider session that dialed the server (docs/mcp-apps.md). Their method
 * names stay in `WS_METHODS` (`rpc.ts`).
 *
 * A group of its own so the app's boot never loads their schemas: the server
 * serves it with the rest (`WsApplicationRpcGroup`, `nodeRpc.ts`), and a client
 * builds this group's RPC client with its first call (`lazyRpcGroup.ts`).
 *
 * Exported as `@ryco/contracts/mcp-app-rpc`.
 *
 * @module mcpAppRpc
 */
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { AuthRpcError } from "./auth.ts";
import { MessageId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  MCP_APP_MAX_RESOURCE_URI_CHARS,
  McpAppName,
  McpAppOrigin,
  McpAppSnapshotReference,
} from "./mcpApp.ts";
import { WS_METHODS } from "./rpc.ts";

/**
 * An app's requests of its own MCP server (MCP Apps `tools/call` and
 * `resources/read`), made through the node: the frame posts them to its host,
 * the host sends them here, and the node makes them through the provider
 * session that dialed the server. See docs/mcp-apps.md.
 */
const McpAppCallId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);

/** What the app asked of its server. */
export const McpAppServerRequest = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("tools/call"),
    name: McpAppName,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    method: Schema.Literal("resources/read"),
    uri: TrimmedNonEmptyString.check(
      Schema.isMaxLength(MCP_APP_MAX_RESOURCE_URI_CHARS),
      Schema.isPattern(/^ui:\/\//),
    ),
  }),
]);
export type McpAppServerRequest = typeof McpAppServerRequest.Type;

export const McpAppCallInput = Schema.Struct({
  threadId: ThreadId,
  /** The assistant message that shows the app. */
  messageId: MessageId,
  /** The snapshot attachment of the app making the call; it names the app's server. */
  attachmentId: McpAppSnapshotReference.fields.attachmentId,
  /**
   * Chosen by the client, unique per call. A retry with the same id (after a
   * reconnect) joins or answers the first call and never runs it again.
   */
  callId: McpAppCallId,
  request: McpAppServerRequest,
});
export type McpAppCallInput = typeof McpAppCallInput.Type;

/** The server's result as the app receives it: a `CallToolResult` or a `ReadResourceResult`. */
export const McpAppCallResult = Schema.Struct({
  result: Schema.Record(Schema.String, Schema.Unknown),
});
export type McpAppCallResult = typeof McpAppCallResult.Type;

export const McpAppCancelInput = Schema.Struct({
  threadId: ThreadId,
  callIds: Schema.Array(McpAppCallId).check(Schema.isMaxLength(32)),
});
export type McpAppCancelInput = typeof McpAppCancelInput.Type;

/**
 * Why a call did not produce a result:
 * - `refused`: Ryco or the thread's access mode does not allow it (another
 *   server, a tool not visible to apps, a mode that forbids it).
 * - `declined`: the person declined the approval, or it was cancelled.
 * - `unavailable`: the thread has no running session that can reach the
 *   server (or its provider cannot).
 * - `rateLimited`: too many calls from this app.
 * - `tooLarge`: the result is over the size limit (the tool did run).
 * - `interrupted`: the node lost the call (a restart) and does not know
 *   whether it ran; it is not run again.
 * - `failed`: the server or the provider failed it.
 */
export const McpAppCallErrorReason = Schema.Literals([
  "refused",
  "declined",
  "unavailable",
  "rateLimited",
  "tooLarge",
  "interrupted",
  "failed",
]);
export type McpAppCallErrorReason = typeof McpAppCallErrorReason.Type;

export class McpAppCallError extends Schema.TaggedError<McpAppCallError>()("McpAppCallError", {
  reason: McpAppCallErrorReason,
  message: TrimmedNonEmptyString,
}) {}

/** The activity kind that records an app's call in its thread (one row per call). */
export const MCP_APP_CALL_ACTIVITY_KIND = "mcp-app.call";

/** The payload of an `mcp-app.call` activity: what the app asked and how it ended. */
export const McpAppCallActivityPayload = Schema.Struct({
  callId: McpAppCallId,
  app: McpAppOrigin,
  attachmentId: McpAppSnapshotReference.fields.attachmentId,
  method: Schema.Literals(["tools/call", "resources/read"]),
  /** The tool name or the resource URI. */
  target: TrimmedNonEmptyString.check(Schema.isMaxLength(MCP_APP_MAX_RESOURCE_URI_CHARS)),
  /** What the row shows: the call's arguments as JSON (cut at 4,000 characters) or its outcome. */
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  status: Schema.Literals(["started", "completed", "failed"]),
  reason: Schema.optional(McpAppCallErrorReason),
  /** The tool reported an error result (`isError`). */
  toolError: Schema.optional(Schema.Boolean),
});
export type McpAppCallActivityPayload = typeof McpAppCallActivityPayload.Type;

export const WsMcpAppCallRpc = Rpc.make(WS_METHODS.mcpAppCall, {
  payload: McpAppCallInput,
  success: McpAppCallResult,
  error: Schema.Union([McpAppCallError, AuthRpcError]),
});

export const WsMcpAppCancelRpc = Rpc.make(WS_METHODS.mcpAppCancel, {
  payload: McpAppCancelInput,
  success: Schema.Struct({}),
  error: AuthRpcError,
});

export const WsMcpAppRpcGroup = RpcGroup.make(WsMcpAppCallRpc, WsMcpAppCancelRpc);
