import type { ChatFileUploadStatus } from "@ryco/client-runtime/state/composer";
import type { ScopedThreadRef } from "@ryco/contracts";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@ryco/contracts/orchestration";

import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { composerAttachmentBudgetError } from "./model/composerAttachmentBudget.ts";
import {
  classifyPickedDocument,
  isDraftComposerFileAttachment,
  resolveComposerFileAttachment,
  type DraftComposerAttachment,
} from "./model/draftAttachments.ts";
import type { ArrivingAttachment } from "./sessions.ts";
import { composerAttachmentsTotalBytes } from "./model/threadComposerModel.ts";

/** Marks the attachments a queued message already has on the node. */
export const KEPT_ATTACHMENT_PREFIX = "kept:";

export interface PickedFile {
  readonly reference: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export type AttachmentStatus =
  | "copying"
  | "ready"
  | "waiting"
  | "uploading"
  | "failed"
  | "attach-again";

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
      return at("ready", { progress: 1 });
    case "failed":
      return at("failed", { problem: status.message, canRetry: status.retryable });
    case "needsReattach":
      return at("attach-again", { problem: status.message });
  }
}

/**
 * The draft's attachments, after those a queued message being edited keeps and before those the
 * app is still copying.
 */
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
  const arriving = chat.session.arriving.map(({ id, kind, name }) => ({
    id,
    kind,
    name,
    sizeBytes: null,
    reference: null,
    kept: false,
    status: "copying" as const,
    progress: null,
    problem: null,
    canRetry: false,
  }));
  return [...kept, ...own, ...arriving];
}

export function createAttachmentActions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { drafts, sessions, uploads, newId } = services;

  /** The attachment a copied file becomes, or why the message cannot carry it. */
  function resolve(
    ref: ScopedThreadRef,
    id: string,
    { reference, ...file }: PickedFile,
  ): { readonly attachment?: DraftComposerAttachment | null; readonly error?: string | null } {
    const existing = read(ref).draft.attachments;
    const maxBytes = uploads.maxBytes(read(ref).environmentId);
    const input = {
      ...file,
      existingCount: existing.length,
      existingTotalBytes: composerAttachmentsTotalBytes(existing),
      fileUploadMaxBytes: maxBytes,
    };
    const kind = classifyPickedDocument({ ...file, fileUploadMaxBytes: maxBytes });
    if (typeof kind === "object") return kind;
    if (kind === "image") {
      const error = composerAttachmentBudgetError({ ...input, kind });
      return error
        ? { error }
        : { attachment: { ...file, type: "image", id, dataUrl: "", previewUri: reference } };
    }
    if (maxBytes === null) return {};
    return resolveComposerFileAttachment({
      ...input,
      readUri: reference,
      fileUploadMaxBytes: maxBytes,
      newId: () => id,
    });
  }

  /** Takes one off the files still being copied; false when it is not one of them. */
  function takeArriving(ref: ScopedThreadRef, id: string, error?: string): boolean {
    const { arriving, error: earlier } = read(ref).session;
    const left = arriving.filter((attachment) => attachment.id !== id);
    if (left.length === arriving.length) return false;
    // Of several that were left out, each is named.
    const said =
      error === undefined || earlier === null || earlier.split("\n").includes(error)
        ? (error ?? earlier)
        : `${earlier}\n${error}`;
    sessions.update(ref, { arriving: left, error: said });
    return true;
  }

  return {
    /** Whether these fit beside what the draft has, with what is still being copied. */
    hasRoom: (ref: ScopedThreadRef, sizes: ReadonlyArray<number>): boolean => {
      const { draft, session } = read(ref);
      const count = draft.attachments.length + session.arriving.length + sizes.length;
      const bytes = composerAttachmentsTotalBytes(draft.attachments);
      return (
        count <= PROVIDER_SEND_TURN_MAX_ATTACHMENTS &&
        sizes.reduce((sum, size) => sum + size, bytes) <=
          PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES
      );
    },
    isEmpty: (ref: ScopedThreadRef): boolean => {
      const { draft, session } = read(ref);
      return draft.attachments.length + session.arriving.length === 0;
    },
    /** A send has read the draft already: what joins it now would stay behind. */
    isSending: (ref: ScopedThreadRef): boolean => read(ref).session.sending,
    /** Files were picked, and the app starts to copy them. Answers with an id for each. */
    begin: (
      ref: ScopedThreadRef,
      picked: ReadonlyArray<Omit<ArrivingAttachment, "id">>,
    ): ReadonlyArray<string> => {
      const added = picked.map((file) => ({ ...file, id: newId() }));
      sessions.update(ref, ({ arriving }) => ({ arriving: [...arriving, ...added], error: null }));
      return added.map(({ id }) => id);
    },
    /** One is copied and joins the draft, unless it was removed meanwhile or does not fit. */
    finish: (ref: ScopedThreadRef, id: string, file: PickedFile): boolean => {
      if (!read(ref).session.arriving.some((attachment) => attachment.id === id)) return false;
      const { attachment, error } = resolve(ref, id, file);
      if (attachment) {
        // First into the draft: between the two a send would find neither.
        drafts.setAttachments(read(ref).key, (current) => [...current, attachment]);
        uploads.add({ ...ref, environmentId: read(ref).environmentId }, attachment);
      }
      takeArriving(ref, id, error ?? undefined);
      return Boolean(attachment);
    },
    /** One could not be copied. */
    fail: (ref: ScopedThreadRef, id: string, problem: string): boolean =>
      takeArriving(ref, id, problem),
    remove: (ref: ScopedThreadRef, id: string): boolean => {
      if (takeArriving(ref, id)) return true;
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
