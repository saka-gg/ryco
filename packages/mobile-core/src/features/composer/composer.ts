import {
  collectQueuedMessageSteerOutcomes,
  describeEndedFollowUpQueueEdit,
  indexTurnSteerRejections,
} from "@ryco/client-runtime/state/message-queue";
import { recordApprovalSightings } from "@ryco/client-runtime/state/composer";
import { parseScopedThreadKey, scopedThreadKey } from "@ryco/client-runtime/scoped";
import { selectThreadByRef, useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ModelSelection, ScopedThreadRef } from "@ryco/contracts";

import { subscribeAll } from "../../bridge/source.ts";
import { isTemporaryChat } from "../chats/temporaryChats.ts";
import { createAttachmentActions } from "./attachments.ts";
import { createChatFacts, type ChatFacts, type ComposerServices } from "./chatFacts.ts";
import { createComposerContext, type ComposerDeps } from "./context.ts";
import {
  optimisticUserMessagesStore,
  settleOptimisticUserMessages,
} from "./delivery/optimisticUserMessages.ts";
import { createDrafts, withoutSentText } from "./drafts.ts";
import type { DraftComposerAttachment } from "./model/draftAttachments.ts";
import { modelSelectionsEqual } from "./model/threadOutboxModel.ts";
import { withUploadedFileTokens } from "./model/threadComposerModel.ts";
import { createModelActions } from "./modelControl.ts";
import { createQueueActions } from "./queueActions.ts";
import { createSideChats } from "./sideChat.ts";
import { createMessageSender } from "./sendMessage.ts";
import { createStop } from "./stopTurn.ts";
import { createSuggestions } from "./suggestions.ts";
import { isUnstartedRef } from "./unstartedChats.ts";
import { createUsageLimitActions } from "./usageLimit.ts";

/** A file as it is before any machine took it. */
function notUploaded(attachment: DraftComposerAttachment): DraftComposerAttachment {
  if (attachment.type !== "file") return attachment;
  const { uploadToken: _token, expiresAt: _expiresAt, ...file } = attachment;
  return file;
}

/** Store changes settled together: a streamed reply changes the store every frame. */
const SETTLE_DELAY_MS = 50;
/** Chats read lately whose derived values are kept. */
const MAX_READERS = 16;

/**
 * The composer of every chat: drafts, sends, the offline outbox and the controls. A service of
 * the core. `start` runs it from launch until the core stops, whatever screen is open; what a
 * person does on a screen goes through the actions here.
 */
export function createComposer(deps: ComposerDeps) {
  const context = createComposerContext(deps);
  const { sessions, outbox, uploads, files, questions } = context;
  const drafts = createDrafts({
    kv: deps.platform.kv,
    lifecycle: deps.platform.appLifecycle,
    // A chat nobody started yet ends with its screen, and no later launch could show its draft.
    isBorrowed: (key) => {
      const ref = parseScopedThreadKey(key);
      return (ref !== null && isUnstartedRef(ref)) || sessions.read(key).queueEdit !== null;
    },
    isTemporary: isTemporaryChat,
    onRestored: (key, attachments) => {
      const ref = parseScopedThreadKey(key);
      if (ref) for (const attachment of attachments) uploads.add(ref, attachment);
    },
  });
  const services: ComposerServices = { ...context, drafts };

  const readers = new Map<string, ReturnType<typeof createChatFacts>>();
  const chat = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    const reader = readers.get(key) ?? createChatFacts(services, ref);
    readers.delete(key);
    readers.set(key, reader);
    if (readers.size > MAX_READERS) readers.delete(readers.keys().next().value!);
    return reader;
  };
  const read = (ref: ScopedThreadRef): ChatFacts => chat(ref).read();

  const queue = createQueueActions(services, read);
  const models = createModelActions(services, read);
  const sideChats = createSideChats(services, chat);
  /** Chats on screen, by how many views show them. */
  const watched = new Map<
    string,
    { readonly ref: ScopedThreadRef; views: number; storedModel: ModelSelection | null }
  >();

  /** Ends what the machine has answered by now: this is what the Expo screen's effects did. */
  function settle(ref: ScopedThreadRef): void {
    const before = read(ref);
    const { thread, session, edit, approvals, canonicalModel, key } = before;
    if (!thread || before.unstarted) return;
    if (watched.has(key)) {
      sessions.update(ref, {
        sightings: recordApprovalSightings(session.sightings, approvals, Date.now()),
      });
    }
    if (
      session.stagedModel &&
      canonicalModel &&
      modelSelectionsEqual(session.stagedModel, canonicalModel)
    ) {
      sessions.update(ref, { stagedModel: null });
    }
    if (session.pendingStop && !before.stopping) sessions.update(ref, { pendingStop: null });
    if (edit.ended && edit.endedState) {
      const { title, description } = describeEndedFollowUpQueueEdit(edit.endedState);
      sessions.update(ref, { queueEdit: null, error: `${title}. ${description}` });
      // What was written is the person's own draft now.
      drafts.saveSoon();
    }
    if (session.steers.size > 0) {
      const { accepted, rejected } = collectQueuedMessageSteerOutcomes({
        attempts: session.steers,
        projectedMessageIds: new Set(thread.messages.map((message) => String(message.id))),
        rejectionsByActivityId: indexTurnSteerRejections(thread.activities),
      });
      for (const messageId of accepted) {
        outbox.removeThreadOutboxMessage(messageId);
        queue.endSteer(ref, messageId, session.steers.get(messageId)!.commandId);
      }
      for (const rejection of rejected) {
        outbox.endThreadOutboxSteer(rejection);
        queue.endSteer(ref, rejection.messageId, rejection.attempt.commandId);
      }
      const failed = rejected.findLast((rejection) => rejection.reason === "failed");
      if (failed) sessions.update(ref, { error: failed.error });
    }
    const shown = watched.get(key);
    if (shown) {
      models.syncView(read(ref));
      if (shown.storedModel !== canonicalModel) {
        shown.storedModel = canonicalModel;
        models.storedModelChanged(ref);
      }
    }
  }

  function settleOptimistic(): void {
    for (const key of Object.keys(optimisticUserMessagesStore.getState().byThreadKey)) {
      const ref = parseScopedThreadKey(key);
      const thread = ref && selectThreadByRef(useStore.getState(), ref);
      if (thread) settleOptimisticUserMessages(key, new Set(thread.messages.map(({ id }) => id)));
    }
  }

  function settleAll(): void {
    settleOptimistic();
    // A temporary chat was kept, or a chat is known at last.
    drafts.recheckStorage();
    outbox.recheckThreadOutboxStorage();
    const waiting = sessions.refs().filter((ref) => {
      const { stagedModel, queueEdit, steers, pendingStop } = sessions.read(scopedThreadKey(ref));
      return stagedModel || queueEdit || pendingStop || steers.size > 0;
    });
    const refs = [...[...watched.values()].map(({ ref }) => ref), ...waiting];
    for (const ref of new Map(refs.map((each) => [scopedThreadKey(each), each])).values()) {
      settle(ref);
    }
  }

  const suggestions = createSuggestions(services, read);

  function forgetChat(ref: ScopedThreadRef): void {
    const key = scopedThreadKey(ref);
    uploads.release(drafts.read(key).attachments);
    drafts.removeMatching((other) => other === key);
    sessions.remove(key);
    suggestions.remove(key);
    sideChats.forget(key);
    readers.delete(key);
  }

  /** Files no draft and no queued message names are leftovers of messages long delivered. */
  async function sweepFiles(): Promise<void> {
    const readable = await Promise.all([drafts.whenLoaded(), outbox.hydrateThreadOutbox()]);
    // What could not be read may still name a file.
    if (readable.includes(false)) return;
    const attachments = [
      ...drafts.keys().flatMap((key) => drafts.read(key).attachments),
      ...outbox.listThreadOutboxMessages().flatMap((message) => message.attachments),
    ];
    await files.keepOnly(
      attachments
        .map((attachment) =>
          attachment.type === "file" ? attachment.readUri : attachment.previewUri,
        )
        .filter((reference) => reference && !reference.startsWith("data:")),
    );
  }

  return {
    services,
    chat,
    queue,
    models,
    suggestions,
    sideChats,
    send: createMessageSender(services, read, queue, sideChats),
    stop: createStop(services, read),
    usageLimit: createUsageLimitActions(services, read),
    attachments: createAttachmentActions(services, read),
    questions,
    /** Asks the machine to start the chat's provider, so the next send does not wait for it. */
    prepare: (ref: ScopedThreadRef): void => {
      const { selectedModel, mutationReady, block, unstarted } = read(ref);
      if (unstarted) return;
      context.prewarm.prewarmThreadProviderSession({
        ...ref,
        modelSelection: selectedModel,
        mutationReady: mutationReady && block?.reason !== "files-arriving",
      });
    },
    /** A screen shows the chat's composer until the returned stop. */
    watch: (ref: ScopedThreadRef): (() => void) => {
      const key = scopedThreadKey(ref);
      const entry = watched.get(key) ?? { ref, views: 0, storedModel: read(ref).canonicalModel };
      entry.views += 1;
      watched.set(key, entry);
      settle(ref);
      return () => {
        entry.views -= 1;
        if (entry.views > 0) return;
        watched.delete(key);
        models.leaveView(ref);
        context.prewarm.releaseThreadProviderSession(ref);
      };
    },
    forgetChat,
    /** The files of an unstarted chat's draft go to the machine it starts on now. */
    moveUploads: (ref: ScopedThreadRef, environmentId: EnvironmentId): void => {
      const key = scopedThreadKey(ref);
      const isElsewhere = (attachment: DraftComposerAttachment) => {
        const record = uploads.engine.get(attachment.id);
        return attachment.type === "file" && record?.environmentId !== environmentId;
      };
      const moved = drafts.read(key).attachments.filter(isElsewhere);
      if (moved.length === 0) return;
      uploads.release(moved);
      drafts.setAttachments(key, (current) =>
        current.map((attachment) =>
          moved.includes(attachment) ? notUploaded(attachment) : attachment,
        ),
      );
      for (const attachment of drafts.read(key).attachments) {
        if (moved.some(({ id }) => id === attachment.id)) {
          uploads.add({ ...ref, environmentId }, attachment);
        }
      }
    },
    /** The unsent text and files of a chat that moved to another machine go along. */
    moveDraft: (from: ScopedThreadRef, to: ScopedThreadRef): void => {
      const [fromKey, toKey] = [scopedThreadKey(from), scopedThreadKey(to)];
      // The field holds a queued message, which travels with the queue.
      if (sessions.read(fromKey).queueEdit !== null) return;
      const draft = drafts.read(fromKey);
      if (draft.text.trim() === "" && draft.attachments.length === 0) return;
      const attachments = draft.attachments.map(notUploaded);
      uploads.release(draft.attachments);
      // Only what moves leaves the field: what it typed and has not handed over yet stays in it.
      drafts.replaceText(fromKey, (current) => withoutSentText(current, draft.text));
      drafts.setAttachments(fromKey, () => []);
      drafts.restore(toKey, { prompt: draft.text, attachments });
      for (const attachment of attachments) uploads.add(to, attachment);
    },
    /** The machine was removed from this phone: so is everything written to it. */
    forgetEnvironment: (environmentId: EnvironmentId): void => {
      outbox.forgetEnvironment(environmentId);
      const refs = [
        ...[...drafts.keys(), ...sideChats.keys()].map(parseScopedThreadKey),
        ...sessions.refs(),
      ];
      for (const ref of refs) if (ref?.environmentId === environmentId) forgetChat(ref);
      // And what an earlier run stored of its other chats, once it is read.
      drafts.removeMatching((key) => parseScopedThreadKey(key)?.environmentId === environmentId);
    },
    /** The chats whose body has to stay in memory for a message or draft of this phone. */
    unsentWork: () => ({
      queuesByThreadKey: context.queueStore.getState().queuesByThreadKey,
      draftsByThreadKey: drafts.unsentWork(),
    }),
    start: (): (() => void) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const stop = subscribeAll(
        [(changed) => useStore.subscribe(changed), sessions.subscribe],
        () => {
          timer ??= setTimeout(() => {
            timer = null;
            settleAll();
          }, SETTLE_DELAY_MS);
        },
      );
      const stops = [
        stop,
        drafts.start(),
        context.drain.start(),
        deps.platform.appLifecycle.subscribe((event) => {
          if (event === "foreground") outbox.retryStoredQueueRead();
        }),
        // A finished upload leaves its token on the draft, so the draft outlives the process.
        uploads.engine.subscribe(() => {
          for (const key of drafts.keys()) {
            drafts.setAttachments(key, (current) =>
              withUploadedFileTokens(current, uploads.engine.snapshot()),
            );
          }
        }),
      ];
      void sweepFiles().catch((error: unknown) =>
        console.error("Leftover attachments could not be removed.", error),
      );
      return () => {
        for (const each of stops) each();
        if (timer !== null) clearTimeout(timer);
        questions.cancelAll();
        sideChats.dispose();
        uploads.engine.releaseAll();
      };
    },
  };
}

export type Composer = ReturnType<typeof createComposer>;
