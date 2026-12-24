import type { ChatFileUploadStatus } from "@ryco/client-runtime/state/composer";
import type { ScopedThreadRef } from "@ryco/contracts";

import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { composerAttachmentBudgetError } from "./model/composerAttachmentBudget.ts";
import {
  classifyPickedDocument,
  isDraftComposerFileAttachment,
  resolveComposerFileAttachment,
  type DraftComposerAttachment,
} from "./model/draftAttachments.ts";
import { composerAttachmentsTotalBytes } from "./model/threadComposerModel.ts";

/** Marks the attachments a queued message already has on the node. */
export const KEPT_ATTACHMENT_PREFIX = "kept:";

export interface PickedFile {
  readonly reference: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export type AttachmentStatus = "ready" | "waiting" | "uploading" | "failed" | "attach-again";

function progressOf(
  attachment: DraftComposerAttachment,
  status: ChatFileUploadStatus | undefined,
): {
  readonly status: AttachmentStatus;
  readonly progress: number | null;
  readonly problem: string | null;
  readonly canRetry: boolean;
} {
  const at = (
    state: AttachmentStatus,
    more: {
      readonly progress?: number;
      readonly problem?: string;
      readonly canRetry?: boolean;
    } = {},
  ) => ({ status: state, progress: null, problem: null, canRetry: false, ...more });
  if (!isDraftComposerFileAttachment(attachment)) return at("ready");
  switch (status?.kind) {
    case undefined:
      return at(attachment.uploadState === "needsReattach" ? "attach-again" : "ready");
    case "pending":
      return at("waiting");
    case "uploading":
      return at("uploading", { progress: status.progress });
    case "uploaded":
      return at("ready");
    case "failed":
      return at("failed", { problem: status.message, canRetry: status.retryable });
    case "needsReattach":
      return at("attach-again", { problem: status.message });
  }
}

/** The draft's attachments, after those a queued message being edited keeps. */
export function attachmentRowsOf(chat: ChatFacts, services: ComposerServices) {
  const kept = chat.editAttachments.map(({ id, name, kind }) => ({
    id: `${KEPT_ATTACHMENT_PREFIX}${id}`,
    kind,
    name,
    sizeBytes: null,
    reference: null,
    kept: true,
    status: "ready" as const,
    progress: null,
    problem: null,
    canRetry: false,
  }));
  const own = chat.draft.attachments.map((attachment) => {
    const file = isDraftComposerFileAttachment(attachment);
    const reference = file ? attachment.readUri : attachment.previewUri;
    return {
      id: attachment.id,
      kind: attachment.type,
      name: attachment.name,
      sizeBytes: attachment.sizeBytes,
      // An image that came back from the outbox carries its bytes: they do not cross the bridge.
      reference: reference && !reference.startsWith("data:") ? reference : null,
      kept: false,
      ...progressOf(attachment, services.uploads.engine.get(attachment.id)?.status),
    };
  });
  return [...kept, ...own];
}

export function createAttachmentActions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { drafts, sessions, uploads, files, newId } = services;

  return {
    /** Adds what fits; the reason the first one did not is shown. */
    add: (ref: ScopedThreadRef, picked: ReadonlyArray<PickedFile>): number => {
      const { key, draft } = read(ref);
      const maxBytes = uploads.maxBytes(ref.environmentId);
      const added: DraftComposerAttachment[] = [];
      const errors: string[] = [];
      for (const { reference, ...file } of files ? picked : []) {
        const existing = [...draft.attachments, ...added];
        const budget = {
          existingCount: existing.length,
          existingTotalBytes: composerAttachmentsTotalBytes(existing),
        };
        const kind = classifyPickedDocument({ ...file, fileUploadMaxBytes: maxBytes });
        if (typeof kind === "object") {
          errors.push(kind.error);
        } else if (kind === "image") {
          const error = composerAttachmentBudgetError({
            ...file,
            ...budget,
            kind,
            fileUploadMaxBytes: maxBytes,
          });
          if (error) errors.push(error);
          else {
            added.push({ ...file, type: "image", id: newId(), dataUrl: "", previewUri: reference });
          }
        } else if (maxBytes !== null) {
          const { attachment, error } = resolveComposerFileAttachment({
            ...file,
            ...budget,
            readUri: reference,
            fileUploadMaxBytes: maxBytes,
            newId,
          });
          if (error) errors.push(error);
          if (attachment) added.push(attachment);
        }
      }
      if (!files) errors.push("Attachments are not available in this version of the app.");
      sessions.update(ref, { error: errors[0] ?? null });
      if (added.length > 0) {
        drafts.setAttachments(key, (current) => [...current, ...added]);
        for (const attachment of added) uploads.add(ref, attachment);
      }
      return added.length;
    },
    remove: (ref: ScopedThreadRef, id: string): boolean => {
      const { key, draft } = read(ref);
      const removed = draft.attachments.filter((attachment) => attachment.id === id);
      if (removed.length === 0) return false;
      drafts.setAttachments(key, (current) => current.filter((attachment) => attachment.id !== id));
      uploads.release(removed);
      return true;
    },
    retry: (ref: ScopedThreadRef, id: string): boolean => {
      if (!read(ref).draft.attachments.some((attachment) => attachment.id === id)) return false;
      uploads.engine.retry(id);
      return true;
    },
  };
}
