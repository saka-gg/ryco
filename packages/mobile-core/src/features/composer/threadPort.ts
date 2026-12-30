import { readAttachmentBytesFromTransport } from "@ryco/client-runtime/rpc";
import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  appendReturnedComposerPrompt,
  type ReturnedSentMessage,
} from "@ryco/client-runtime/state/composer";
import { selectThreadByRef, useStore } from "@ryco/client-runtime/state/threads";
import type { ScopedThreadRef } from "@ryco/contracts";

import { subscribeAll } from "../../bridge/source.ts";
import type { ThreadComposerPort } from "../thread/composerPort.ts";
import type { Composer } from "./composer.ts";
import { buildHtmlRenderOutboxMessage } from "../thread/model/htmlRenderMessage.ts";
import { blocksGoal } from "./model/composerGate.ts";
import { optimisticUserMessagesStore } from "./delivery/optimisticUserMessages.ts";
import type { Drafts } from "./drafts.ts";
import type { DraftComposerAttachment } from "./model/draftAttachments.ts";
import type { Uploads } from "./uploads.ts";

function refOf(threadKey: string): ScopedThreadRef {
  const ref = parseScopedThreadKey(threadKey);
  if (ref === null) throw new Error("The chat's key cannot be read.");
  return ref;
}

/** Puts a sent message back into the draft, below what is typed there. */
export function holdReturnedMessage(
  {
    drafts,
    uploads,
  }: {
    readonly drafts: Pick<Drafts, "replaceText" | "setAttachments">;
    readonly uploads: Pick<Uploads, "add">;
  },
  key: string,
  { prompt, attachments }: ReturnedSentMessage<DraftComposerAttachment>,
): void {
  const ref = refOf(key);
  drafts.replaceText(key, (current) => appendReturnedComposerPrompt(current, prompt));
  drafts.setAttachments(key, (current) => [...current, ...attachments]);
  for (const attachment of attachments) uploads.add(ref, attachment);
}

/** The composer as the conversation sees it (`features/thread/composerPort.ts`). */
export function createThreadComposerPort({
  services,
  chat,
}: Composer): ThreadComposerPort<DraftComposerAttachment> {
  const { sessions, drafts, uploads, files, apis, newId, outbox, drain } = services;
  return {
    subscribe: (listener) =>
      subscribeAll(
        [sessions.subscribe, (changed) => optimisticUserMessagesStore.subscribe(changed)],
        listener,
      ),
    sendBusy: (key) => {
      const { sending, dispatching } = sessions.read(key);
      return sending || dispatching > 0;
    },
    pendingMessages: (key) => optimisticUserMessagesStore.getState().byThreadKey[key],
    isSending: (key, messageId) =>
      optimisticUserMessagesStore
        .getState()
        .byThreadKey[key]?.some(({ message }) => message.id === messageId) === true,
    queueText: (key, text) => {
      const ref = refOf(key);
      const { block, unstarted } = chat(ref).read();
      // What the person has in the field, and the model they picked for it, are no part of this.
      const thread = selectThreadByRef(useStore.getState(), ref);
      if (unstarted || blocksGoal(block) || thread === undefined) return false;
      outbox.enqueueThreadOutboxMessage(
        buildHtmlRenderOutboxMessage({
          ...ref,
          messageId: services.newMessageId(),
          commandId: services.newCommandId(),
          text,
          thread,
          createdAt: new Date().toISOString(),
        }),
      );
      drain.runOutboxDrain();
      return true;
    },
    stagedModelSelection: (key) => sessions.read(key).stagedModel,
    sendReview: {
      claudeCacheReview: services.claudeCacheReview,
      confirmStopBackgroundWork: services.confirmStopBackgroundWork,
      skipClaudeResumeReview: () => !services.isClaudeResumeReviewEnabled(),
    },
    returned: {
      heldAttachments: (key) => drafts.read(key).attachments,
      refuse: (key, attachments) =>
        uploads.maxBytes(refOf(key).environmentId) === null &&
        attachments.some(({ type }) => type === "file")
          ? "This app can't attach this message's files on this machine."
          : null,
      load: async (key, messageId, { id: attachmentId, type, name, mimeType, sizeBytes }) => {
        const { environmentId, threadId } = refOf(key);
        const bytes = await readAttachmentBytesFromTransport({
          reference: { threadId, messageId, attachmentId },
          sizeBytes,
          currentTransport: () => apis.read(environmentId)?.attachments,
        });
        const reference = await files.save(name, bytes);
        const held = { id: newId(), name, mimeType, sizeBytes: bytes.length };
        return type === "image"
          ? { ...held, type, dataUrl: "", previewUri: reference }
          : { ...held, type, readUri: reference };
      },
      hold: (key, returned) => holdReturnedMessage({ drafts, uploads }, key, returned),
    },
  };
}
