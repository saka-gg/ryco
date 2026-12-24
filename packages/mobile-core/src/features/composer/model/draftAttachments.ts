import type { UploadChatImageAttachment } from "@ryco/contracts/orchestration";

import { attachesInline, composerAttachmentBudgetError } from "./composerAttachmentBudget.ts";

// What a draft and a queued message hold until the node has the attachment.

export interface DraftComposerImageAttachment extends UploadChatImageAttachment {
  readonly id: string;
  readonly previewUri: string;
}

/**
 * A non-image composer attachment that streams through the shared upload
 * engine. `readUri` is the local file the picked asset points at — it is
 * transient (never persisted) and read only while uploading.
 */
export interface DraftComposerFileAttachment {
  readonly type: "file";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly readUri: string;
  readonly uploadToken?: string;
  readonly expiresAt?: string;
  readonly uploadState?: "needsReattach";
}

export type DraftComposerAttachment = DraftComposerImageAttachment | DraftComposerFileAttachment;

export function isDraftComposerFileAttachment(
  attachment: DraftComposerAttachment,
): attachment is DraftComposerFileAttachment {
  return attachment.type === "file";
}

/**
 * Pure gate for one picked non-image file, mirroring the web composer's
 * streaming limits: the capability ceiling (already min-ed with the provider
 * send-turn file limit by the shared `resolveFileUploadMaxBytes`) bounds the
 * file, alongside the shared count and total-bytes budgets.
 */
export function resolveComposerFileAttachment(input: {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly readUri: string;
  readonly fileUploadMaxBytes: number;
  readonly existingCount: number;
  readonly existingTotalBytes: number;
  readonly newId: () => string;
}): {
  readonly attachment: DraftComposerFileAttachment | null;
  readonly error: string | null;
} {
  const name = input.name.trim() || "file";
  if (!/^[^/\\\p{Cc}]+$/u.test(name)) {
    return {
      attachment: null,
      error: `'${name}' has an unsafe filename. Rename it without path separators or control characters.`,
    };
  }
  const error = composerAttachmentBudgetError({
    kind: "file",
    name,
    sizeBytes: input.sizeBytes,
    fileUploadMaxBytes: input.fileUploadMaxBytes,
    existingCount: input.existingCount,
    existingTotalBytes: input.existingTotalBytes,
  });
  if (error) return { attachment: null, error };
  return {
    attachment: {
      type: "file",
      id: input.newId(),
      name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      readUri: input.readUri,
    },
    error: null,
  };
}

/**
 * How a file picked in the Files app is attached: a small common image goes
 * inline like a photo (with a preview), anything else streams as a file, and
 * without streaming support only inline images can be attached.
 */
export function classifyPickedDocument(input: {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly fileUploadMaxBytes: number | null;
}): "image" | "file" | { readonly error: string } {
  if (attachesInline(input.mimeType, input.sizeBytes)) return "image";
  if (input.fileUploadMaxBytes !== null) return "file";
  return {
    error: `'${input.name}' can't be attached: this machine only takes images in messages. Update Ryco on it to send files.`,
  };
}
