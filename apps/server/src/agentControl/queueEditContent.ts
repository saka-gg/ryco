import type { QueuedFollowUp, ThreadId } from "@ryco/contracts";
import type { extractThreadReferences } from "@ryco/shared/threadMentions";

/** Only the text and its thread mentions change, never the existing modes or attachments. */
export function queueEditContent(
  entry: QueuedFollowUp,
  text: string,
  threadId: ThreadId,
  references: typeof extractThreadReferences,
) {
  const threadReferences = references(text, threadId);
  return {
    messageId: entry.messageId,
    expectedRevision: entry.revision,
    text: text,
    attachments: [] as const,
    keptAttachmentIds: entry.attachments.flatMap((attachment) =>
      attachment.id === undefined ? [] : [attachment.id],
    ),
    modelSelection: entry.modelSelection,
    runtimeMode: entry.runtimeMode,
    interactionMode: entry.interactionMode,
    ...(entry.tokenMode === undefined ? {} : { tokenMode: entry.tokenMode }),
    ...(threadReferences.length > 0 ? { threadReferences } : {}),
  };
}
