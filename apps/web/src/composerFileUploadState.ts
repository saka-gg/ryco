import {
  isFileUploadTokenUsable,
  type ChatFileUploadStatus,
} from "@ryco/client-runtime/state/composer";

import type { ComposerImageAttachment } from "./composerDraftStore";

/** Where a draft's file stands: still going up, gone from this device, or ready to send. */
export function describeComposerFileUpload(
  file: ComposerImageAttachment,
  status: ChatFileUploadStatus | undefined,
  nowMs: number,
): "reattach" | "uploading" | "uploaded" | "ready" {
  if (status !== undefined) {
    if (status.kind === "needsReattach") return "reattach";
    if (status.kind === "uploading" || status.kind === "pending") return "uploading";
    return status.kind === "uploaded" ? "uploaded" : "ready";
  }
  // Without an engine record a file can still carry a valid upload token (a rolled-back send, a
  // stash), and a saved draft's file whose bytes are still loading is not missing them.
  const hasToken =
    file.uploadToken !== undefined &&
    file.expiresAt !== undefined &&
    isFileUploadTokenUsable(file.expiresAt, nowMs);
  return file.file === null && !file.bytesPending && !hasToken ? "reattach" : "ready";
}
