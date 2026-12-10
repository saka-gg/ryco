import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * MCP Apps (https://github.com/modelcontextprotocol/ext-apps, SEP-1865): an MCP
 * tool that declares a `ui://` resource gets that resource rendered in the
 * thread, with the tool call's input and result handed to it.
 *
 * The flow is provider-agnostic. A provider adapter that sees such a tool call
 * finish reads the `ui://` document from its MCP server, stores it with the
 * call's input and result as one snapshot file (`McpAppSnapshotDocument`), and
 * names that snapshot on the tool's `item.completed` (`ItemLifecyclePayload.mcpApp`).
 * Ingestion turns it into an assistant message carrying the snapshot as a file
 * attachment with `ChatFileAttachment.mcpApp`, read by clients over the same
 * authorized attachment transport as any other attachment, and rendered in the
 * same sandboxed frame as an HTML render.
 */

/** The snapshot file's media type; never served or opened as HTML. */
export const MCP_APP_SNAPSHOT_MIME_TYPE = "application/vnd.ryco.mcp-app+json";
/** The snapshot format a server writes and a client reads. */
export const MCP_APP_SNAPSHOT_VERSION = 1;

const MCP_APP_MAX_NAME_CHARS = 256;
export const MCP_APP_MAX_RESOURCE_URI_CHARS = 4096;
const MCP_APP_MAX_DOMAINS = 32;
const MCP_APP_MAX_DOMAIN_CHARS = 256;

export const McpAppName = TrimmedNonEmptyString.check(Schema.isMaxLength(MCP_APP_MAX_NAME_CHARS));
const McpAppDomains = Schema.Array(
  Schema.String.check(Schema.isMaxLength(MCP_APP_MAX_DOMAIN_CHARS)),
).check(Schema.isMaxLength(MCP_APP_MAX_DOMAINS));

/**
 * The origins a `ui://` resource declared in `_meta.ui.csp`, already filtered
 * to scheme-qualified origins (`@ryco/shared/mcpApp` `readMcpAppCsp`). Clients
 * filter them again before building the app's policy from them.
 */
export const ChatMcpAppCsp = Schema.Struct({
  connectDomains: Schema.optional(McpAppDomains),
  resourceDomains: Schema.optional(McpAppDomains),
  frameDomains: Schema.optional(McpAppDomains),
  baseUriDomains: Schema.optional(McpAppDomains),
});
export type ChatMcpAppCsp = typeof ChatMcpAppCsp.Type;

/** What a client needs to know about an MCP app before reading its snapshot. */
export const ChatMcpAppMetadata = Schema.Struct({
  /** The MCP server's name, as the provider knows it. */
  server: McpAppName,
  /** The tool's own name on that server. */
  tool: McpAppName,
  resourceUri: TrimmedNonEmptyString.check(
    Schema.isMaxLength(MCP_APP_MAX_RESOURCE_URI_CHARS),
    Schema.isPattern(/^ui:\/\//),
  ),
  /** The provider's id of the tool call the app renders. */
  toolCallId: McpAppName,
  csp: Schema.optional(ChatMcpAppCsp),
  /** The resource's `_meta.ui.prefersBorder`. */
  prefersBorder: Schema.optional(Schema.Boolean),
});
export type ChatMcpAppMetadata = typeof ChatMcpAppMetadata.Type;

/**
 * A stored MCP app snapshot, named by the adapter that stored it on the tool's
 * `item.completed`. Ingestion checks the id belongs to the event's thread and
 * shows it as an attachment; only adapters set it, never tool output.
 */
export const McpAppSnapshotReference = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z0-9_-]+$/i),
  ),
  sizeBytes: NonNegativeInt,
  app: ChatMcpAppMetadata,
});
export type McpAppSnapshotReference = typeof McpAppSnapshotReference.Type;

/**
 * The tool definition an app is told about (`hostContext.toolInfo.tool`).
 * Providers that do not report a tool's input schema give the empty object
 * schema, which the MCP Apps SDK requires.
 */
export const McpAppToolDefinition = Schema.Struct({
  name: McpAppName,
  description: Schema.optional(Schema.String),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  annotations: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type McpAppToolDefinition = typeof McpAppToolDefinition.Type;

/** An MCP `CallToolResult`, as the app receives it in `ui/notifications/tool-result`. */
export const McpAppCallToolResult = Schema.Struct({
  content: Schema.Array(Schema.Unknown),
  structuredContent: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
  _meta: Schema.optional(Schema.Unknown),
});
export type McpAppCallToolResult = typeof McpAppCallToolResult.Type;

/** The snapshot file's JSON: the app's document and the tool call it renders. */
export const McpAppSnapshotDocument = Schema.Struct({
  version: Schema.Literal(MCP_APP_SNAPSHOT_VERSION),
  /** The `ui://` resource's HTML exactly as the server returned it. */
  html: Schema.String,
  tool: McpAppToolDefinition,
  toolInput: Schema.Record(Schema.String, Schema.Unknown),
  toolResult: McpAppCallToolResult,
});
export type McpAppSnapshotDocument = typeof McpAppSnapshotDocument.Type;

/**
 * The app an approval came from: shown with an approval an app's own call
 * (`mcpApp.call`, `@ryco/contracts/mcp-app-rpc`) raised, so it never reads as
 * the agent's request.
 */
export const McpAppOrigin = Schema.Struct({
  server: McpAppName,
  /** The tool whose result rendered the app. */
  tool: McpAppName,
});
export type McpAppOrigin = typeof McpAppOrigin.Type;
