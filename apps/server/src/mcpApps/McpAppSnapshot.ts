/**
 * Stores an MCP app (SEP-1865) a provider captured from a tool call: the
 * `ui://` document with the call's input and result, as one JSON snapshot
 * attachment of the thread (`McpAppSnapshotDocument`). Any provider adapter
 * that can read a tool's `ui://` resource stores it through here and names
 * the result on the tool's `item.completed` (`ItemLifecyclePayload.mcpApp`).
 *
 * @module mcpApps/McpAppSnapshot
 */
import {
  type ChatFileAttachment,
  type ChatMcpAppMetadata,
  MessageId,
  MCP_APP_SNAPSHOT_MIME_TYPE,
  MCP_APP_SNAPSHOT_VERSION,
  type McpAppCallToolResult,
  type McpAppSnapshotDocument,
  type McpAppSnapshotReference,
  type McpAppToolDefinition,
} from "@ryco/contracts";
import type { McpAppResourceDocument } from "@ryco/shared/mcpApp";
import { Effect } from "effect";

import { persistGeneratedAssistantAttachment } from "../assistantAttachments.ts";
import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";

/**
 * The largest snapshot stored: the 5 MiB document cap plus room for the tool
 * result. Clients load attachments up to 8 MiB without asking, so an app
 * always shows by itself.
 */
export const MCP_APP_MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const encoder = new TextEncoder();

export class McpAppSnapshotError extends Error {
  override readonly name = "McpAppSnapshotError";
}

/** A snapshot file's display name: the tool's name, kept to safe characters. */
export function mcpAppSnapshotName(tool: string): string {
  const base =
    tool
      .replace(/[^\w.-]+/g, "-")
      .replace(/^[-.]+/, "")
      .slice(0, 80) || "app";
  return `${base}.mcp-app.json`;
}

export const persistMcpAppSnapshot = (input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
  readonly server: string;
  readonly resourceUri: string;
  /** The provider's id of the tool call; it also makes a retried store resolve to the same id. */
  readonly toolCallId: string;
  readonly tool: McpAppToolDefinition;
  readonly document: Extract<McpAppResourceDocument, { readonly html: string }>;
  readonly toolInput: Record<string, unknown>;
  readonly toolResult: McpAppCallToolResult;
}): Effect.Effect<McpAppSnapshotReference, McpAppSnapshotError> =>
  Effect.gen(function* () {
    const snapshot: McpAppSnapshotDocument = {
      version: MCP_APP_SNAPSHOT_VERSION,
      html: input.document.html,
      tool: input.tool,
      toolInput: input.toolInput,
      toolResult: input.toolResult,
    };
    const bytes = yield* Effect.try({
      try: () => encoder.encode(JSON.stringify(snapshot)),
      catch: () => new McpAppSnapshotError("The MCP app's tool call could not be serialized."),
    });
    if (bytes.byteLength > MCP_APP_MAX_SNAPSHOT_BYTES) {
      return yield* Effect.fail(new McpAppSnapshotError("The MCP app is too large to show."));
    }
    const app: ChatMcpAppMetadata = {
      server: input.server,
      tool: input.tool.name,
      resourceUri: input.resourceUri,
      toolCallId: input.toolCallId,
      ...(input.document.csp === undefined ? {} : { csp: input.document.csp }),
      ...(input.document.prefersBorder === undefined
        ? {}
        : { prefersBorder: input.document.prefersBorder }),
    };
    const { attachment } = yield* Effect.tryPromise({
      try: (signal) =>
        persistGeneratedAssistantAttachment({
          attachmentsDir: input.attachmentsDir,
          threadId: input.threadId,
          deliveryId: `mcp-app:${input.toolCallId}`,
          name: mcpAppSnapshotName(input.tool.name),
          mimeType: MCP_APP_SNAPSHOT_MIME_TYPE,
          extensionSegment: "json",
          bytes,
          signal,
        }),
      catch: () => new McpAppSnapshotError("The MCP app could not be stored."),
    });
    return { attachmentId: attachment.id, sizeBytes: attachment.sizeBytes, app };
  });

/**
 * The attachment that shows a snapshot an adapter named on a tool's
 * `item.completed`, or undefined when the snapshot is not this thread's.
 */
export function mcpAppSnapshotAttachment(
  threadId: string,
  reference: McpAppSnapshotReference,
): ChatFileAttachment | undefined {
  const thread = toSafeThreadAttachmentSegment(threadId);
  if (thread === null || parseThreadSegmentFromAttachmentId(reference.attachmentId) !== thread) {
    return undefined;
  }
  return {
    type: "file",
    id: reference.attachmentId,
    name: mcpAppSnapshotName(reference.app.tool),
    mimeType: MCP_APP_SNAPSHOT_MIME_TYPE,
    sizeBytes: reference.sizeBytes,
    mcpApp: reference.app,
  };
}

/** The assistant message that shows a tool call's app: one per call, so a replay finds it. */
export function mcpAppMessageId(toolCallId: string): MessageId {
  return MessageId.make(`assistant:${toolCallId}:mcp-app`);
}
