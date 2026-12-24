import {
  buildSendTurnDispatchAttachment,
  buildSendTurnUploadTokenDispatchAttachment,
  isFileUploadTokenUsable,
} from "@ryco/client-runtime/state/composer";

import { isDraftComposerFileAttachment } from "../model/draftAttachments.ts";
import type { DraftComposerAttachment } from "../model/draftAttachments.ts";

/**
 * A draft's or a queued message's attachments as the turn carries them: an uploaded file by its
 * single-use token, an image inline. A file without a usable token fails the send, instead of
 * going out as a dead attachment.
 */
export function buildDispatchAttachments(attachments: ReadonlyArray<DraftComposerAttachment>) {
  return attachments.map((attachment) => {
    if (!isDraftComposerFileAttachment(attachment)) {
      return buildSendTurnDispatchAttachment({
        attachment: {
          id: attachment.id,
          mime: attachment.mimeType,
          size: attachment.sizeBytes,
          // The data URL, not the preview: it outlives the picker's cache.
          uri: attachment.dataUrl ?? "",
        },
        name: attachment.name,
      });
    }
    if (
      attachment.uploadToken === undefined ||
      (attachment.expiresAt !== undefined &&
        !isFileUploadTokenUsable(attachment.expiresAt, Date.now()))
    ) {
      throw new Error(`Attach '${attachment.name}' again to send this message.`);
    }
    return buildSendTurnUploadTokenDispatchAttachment({
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      uploadToken: attachment.uploadToken,
    });
  });
}
