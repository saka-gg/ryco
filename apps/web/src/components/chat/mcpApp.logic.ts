import type { ChatMcpAppMetadata } from "@ryco/contracts";

import type { ChatAttachment, ChatFileAttachment } from "../../types";

/** An attachment that holds an MCP app snapshot (`ChatFileAttachment.mcpApp`). */
export type McpAppAttachment = ChatFileAttachment & { readonly mcpApp: ChatMcpAppMetadata };

export function readMcpAppAttachment(attachment: ChatAttachment): McpAppAttachment | undefined {
  return attachment.type === "file" && (attachment as ChatFileAttachment).mcpApp !== undefined
    ? (attachment as McpAppAttachment)
    : undefined;
}
