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
import { McpAppSnapshotReference } from "./mcpApp.ts";
import { McpAppCallError } from "./mcpAppCallError.ts";
import { WS_METHODS } from "./rpc.ts";

export * from "./mcpAppCallError.ts";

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

/**
 * What the app asked of its server: a tool call (MCP `tools/call`) or a `ui://` resource read
 * (`resources/read`). The node speaks of kinds, not MCP method names: it answers no MCP method
 * itself; the session's provider calls the app's server.
 */
// The app's own fields: a tool name and a `ui://` URI as its snapshot names them.
const { tool: McpAppToolName, resourceUri: McpAppResourceUri } =
  McpAppSnapshotReference.fields.app.fields;

export const McpAppServerRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tool"),
    name: McpAppToolName,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("resource"),
    uri: McpAppResourceUri,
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
