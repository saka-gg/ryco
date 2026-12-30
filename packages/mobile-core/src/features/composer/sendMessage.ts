import { isTransportConnectionErrorMessage } from "@ryco/client-runtime/errors";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  approvalRedirectTooSoon,
  captureReviewedSendReadiness,
  composeOutgoingPrompt,
  declineApprovalsForRedirect,
  describeApprovalRedirectRefusal,
  noteApprovalRedirectEnd,
  parseThreadGoalSlashCommand,
  pendingApprovalSourceFromStore,
  type ApprovalRedirectRefusal,
} from "@ryco/client-runtime/state/composer";
import { buildFollowUpQueueEditCommand } from "@ryco/client-runtime/state/message-queue";
import { parseSideQuestionCommand } from "@ryco/client-runtime/state/side-chat";
import {
  planThreadGoalCommand,
  selectSubscribedClaudeReviewState,
  selectThreadByRef,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { ModelSelection, ScopedThreadRef } from "@ryco/contracts";

import { threadGoalBlock } from "../thread/model/threadGoalChange.ts";
import { threadTexts } from "../thread/texts.ts";
import type { ChatFacts, ComposerServices, OpenChat } from "./chatFacts.ts";
import { withoutSentText } from "./drafts.ts";
import { executeSendTurn } from "./delivery/executeSendTurn.ts";
import {
  beginOutboxForegroundDispatch,
  startOptimisticDispatch,
} from "./delivery/optimisticSend.ts";
import {
  removeOptimisticUserMessage,
  type OptimisticUserMessage,
} from "./delivery/optimisticUserMessages.ts";
import { errorMessage } from "./errorMessage.ts";
import { blocksGoal } from "./model/composerGate.ts";
import {
  isDraftComposerFileAttachment,
  type DraftComposerAttachment,
} from "./model/draftAttachments.ts";
import { resolveThreadSendAction, sendThreadTurn } from "./model/sendThreadTurn.ts";
import type { QueuedThreadMessage } from "./model/threadOutboxModel.ts";
import type { QueueActions } from "./queueActions.ts";
import type { SideChats } from "./sideChat.ts";
import type { UnstartedChat } from "./unstartedChats.ts";

/**
 * What became of a send. `kept`: nothing was sent and the text stays, with the reason in the
 * chat's `error` unless there was nothing to send.
 */
export type SendOutcome =
  | "sent"
  | "queued"
  | "steered"
  | "saved"
  | "edited"
  | "goal-changed"
  | "show-goal"
  | "side-chat"
  | "kept";

type Attachments = ReadonlyArray<DraftComposerAttachment>;

/** The one way a message leaves a chat's composer. */
export function createMessageSender(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
  queueActions: QueueActions,
  sideChats: SideChats,
) {
  const { sessions, drafts, outbox, followUps, drain, apis, actions, files, uploads } = services;
  const { newCommandId, newMessageId } = services;

  const fail = (ref: ScopedThreadRef, error: string | null): "kept" => {
    sessions.update(ref, { error });
    return "kept";
  };

  /** Takes what went out of the draft; anything typed or attached since stays. */
  const take = (key: string, text: string, sent: Attachments) => {
    drafts.replaceText(key, (current) => withoutSentText(current, text));
    const ids = new Set(sent.map((attachment) => attachment.id));
    drafts.setAttachments(key, (current) => {
      const left = current.filter((attachment) => !ids.has(attachment.id));
      return left.length === current.length ? current : left;
    });
    uploads.release(sent);
  };

  /** Images the app holds as files, read so the message can carry and store them. */
  const withImageData = (attachments: Attachments): Promise<Attachments> =>
    Promise.all(
      attachments.map(async (attachment) => {
        if (isDraftComposerFileAttachment(attachment) || attachment.dataUrl) return attachment;
        return { ...attachment, dataUrl: await files.readDataUrl(attachment.previewUri) };
      }),
    );

  async function changeGoal(
    chat: OpenChat,
    text: string,
    command: NonNullable<ReturnType<typeof parseThreadGoalSlashCommand>>,
  ): Promise<SendOutcome> {
    const { ref, key, thread } = chat;
    const plan = planThreadGoalCommand(command, {
      hasGoal: (thread.goal ?? null) !== null,
      running: thread.latestTurn?.state === "running",
    });
    if (plan.kind === "show") {
      take(key, text, []);
      return "show-goal";
    }
    if (plan.kind === "refuse") return fail(ref, `${plan.title}. ${plan.message}`);
    if (chat.draft.attachments.length + chat.session.arriving.length > 0) {
      return fail(ref, "A goal is text only. Remove the attachments first.");
    }
    const block = threadGoalBlock({ connected: chat.socketConnected, capability: chat.commands });
    if (block !== null) return fail(ref, block);
    return sessions.busy(ref, "sending", async () => {
      try {
        const api = apis.ensure(ref.environmentId);
        if (plan.kind === "clear") await actions.clearThreadGoal(api, ref.threadId);
        else {
          await actions.setThreadGoal(api, ref.threadId, plan.update, {
            startTurn: plan.startTurn,
          });
        }
      } catch (error) {
        return fail(ref, errorMessage(error));
      }
      take(key, text, []);
      return "goal-changed";
    });
  }

  /** A message with the chat's settings as they are now. */
  const messageOf = (
    chat: OpenChat,
    modelSelection: ModelSelection,
    content: { readonly text: string; readonly attachments: Attachments },
  ): QueuedThreadMessage => ({
    ...chat.ref,
    ...content,
    messageId: newMessageId(),
    commandId: newCommandId(),
    modelSelection,
    runtimeMode: chat.thread.runtimeMode,
    interactionMode: chat.thread.interactionMode,
    tokenMode: chat.tokenMode,
    createdAt: new Date().toISOString(),
  });

  /** Saves the message being edited in the node's queue, busy or not. */
  function saveQueueEdit(
    chat: OpenChat,
    edit: NonNullable<ChatFacts["edit"]["active"]>,
    modelSelection: ModelSelection,
  ): Promise<SendOutcome> {
    const { ref, key } = chat;
    const { text, attachments } = chat.draft;
    sessions.update(ref, { savingQueueEdit: edit });
    return sessions.busy(ref, "sending", async () => {
      try {
        const content = await followUps.buildQueuedThreadMessageFollowUpContent({
          ...messageOf(chat, modelSelection, {
            text,
            attachments: await withImageData(attachments),
          }),
          messageId: edit.messageId,
        });
        const saved = await queueActions.runServerCommand(ref, (base) =>
          buildFollowUpQueueEditCommand({
            ...base,
            entry: edit,
            content,
            keptAttachmentIds: edit.keptAttachmentIds,
          }),
        );
        if (!saved) return "kept";
      } catch (error) {
        return fail(ref, errorMessage(error, "Could not save the queued message."));
      } finally {
        sessions.update(ref, { savingQueueEdit: null });
      }
      sessions.update(ref, { queueEdit: null });
      take(key, text, attachments);
      return "edited";
    });
  }

  /**
   * Shows the message at once and starts its turn behind it. A turn that may have reached the
   * node when the connection broke goes to the outbox under the same message id: once the chat is
   * live again the outbox drops it if the node has it and sends it if not, so it is neither lost
   * nor sent twice. Every other failure puts the text back.
   */
  function dispatchNow(chat: OpenChat, modelSelection: ModelSelection): void {
    const { ref, key, thread, project } = chat;
    const { environmentId, threadId } = ref;
    const { text, attachments } = chat.draft;
    const message = messageOf(chat, modelSelection, { text, attachments });
    let turnRequested = false;

    const restore = (error: string) => {
      drafts.restore(key, { prompt: text, attachments });
      for (const attachment of attachments) uploads.add(ref, attachment);
      sessions.update(ref, { error });
    };
    const onFailed = (entry: OptimisticUserMessage, error: string) => {
      removeOptimisticUserMessage(key, entry.message.id);
      if (outbox.isForgotten(message)) return;
      const delivered = selectThreadByRef(useStore.getState(), ref)?.messages.some(
        (known) => known.id === message.messageId,
      );
      if (delivered) return;
      if (!turnRequested || !isTransportConnectionErrorMessage(error)) {
        restore(error);
        return;
      }
      void withImageData(attachments).then(
        (complete) => {
          outbox.enqueueThreadOutboxMessage({ ...message, attachments: complete });
          drain.runOutboxDrain();
        },
        () => {
          if (!outbox.isForgotten(message)) restore(error);
        },
      );
    };

    const keepUntilHandedOver = () =>
      drafts.leave(key, message.messageId, { prompt: text, attachments });
    // Reviews and image reads come before the turn, and may wait for the person.
    keepUntilHandedOver();
    sessions.update(ref, ({ dispatching }) => ({ dispatching: dispatching + 1 }));
    void startOptimisticDispatch({
      threadRef: ref,
      messageId: message.messageId,
      createdAt: message.createdAt,
      outgoingText: composeOutgoingPrompt({ prompt: text }) || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      prompt: text,
      attachments,
      beginForegroundDispatch: beginOutboxForegroundDispatch(outbox, ref),
      // Async, so a machine that is gone by now fails the send instead of throwing here.
      dispatch: async ({ messageId, createdAt, onBeforeTurnStart, reportError }) =>
        executeSendTurn({
          api: apis.ensure(environmentId),
          messageId,
          createdAt,
          providerDriver: chat.driver,
          sourceProviderDriver: thread.session?.provider ?? null,
          claudeCacheReview: services.claudeCacheReview,
          // Asked after the machine refused the turn, so the message is unsent again.
          confirmStopBackgroundWork: (...question) => {
            keepUntilHandedOver();
            return services.confirmStopBackgroundWork(...question);
          },
          skipClaudeResumeReview: () => !services.isClaudeResumeReviewEnabled(),
          readSubscribedClaudeReviewState: () =>
            selectSubscribedClaudeReviewState(useStore.getState(), ref),
          assertMutationReady: captureReviewedSendReadiness(environmentId, () =>
            apis.readConnection(environmentId),
          ),
          thread: {
            threadId,
            isFirstMessage: thread.messages.length === 0,
            isServerThread: true,
            isLocalDraftThread: false,
            activeThreadBranch: thread.branch,
            worktreePath: thread.worktreePath,
            createdAt: thread.createdAt,
          },
          composer: {
            prompt: text,
            images: attachments,
            selectedModelSelection: modelSelection,
            selectedModel: modelSelection.model,
          },
          project: { projectId: thread.projectId, projectCwd: project?.cwd ?? "" },
          settings: {
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            tokenMode: chat.tokenMode,
          },
          title: thread.title,
          newCommandId,
          newMessageId,
          prepareAttachments: withImageData,
          clearDraft: () => undefined,
          restoreDraft: () => undefined,
          setThreadError: (_threadId, error) => reportError(error),
          onBeforeTurnStart: () => {
            turnRequested = true;
            drafts.delivered(key, message.messageId);
            onBeforeTurnStart();
          },
        }),
      onFailed,
      onSettled: (dispatched) => {
        drafts.delivered(key, message.messageId);
        sessions.update(ref, ({ dispatching }) => ({ dispatching: Math.max(0, dispatching - 1) }));
        // Messages queued behind it may go once its turn starts.
        if (dispatched) drain.runOutboxDrain();
      },
    });
    take(key, text, attachments);
  }

  /**
   * A message sent while approvals wait declines the ones on screen and joins the running turn;
   * any other message queues behind them.
   */
  const redirectApprovals =
    (chat: OpenChat) =>
    async (message: QueuedThreadMessage): Promise<"queue" | "steer" | "refuse"> => {
      const { ref, key } = chat;
      const { environmentId, threadId } = ref;
      const redirect = chat.redirectFor(message, message.text);
      const end = (refusal: ApprovalRedirectRefusal | null) =>
        sessions.update(ref, ({ redirectedTurns }) => ({
          redirectedTurns: noteApprovalRedirectEnd(redirectedTurns, key, redirect, refusal),
        }));
      const refuse = (refusal: ApprovalRedirectRefusal) => {
        const { title, description } = describeApprovalRedirectRefusal(refusal);
        fail(ref, `${title}. ${description}`);
        end(refusal);
        return "refuse" as const;
      };
      if (redirect.kind === "none") return "queue";
      if (redirect.kind === "decline") {
        if (approvalRedirectTooSoon(redirect, sessions.read(key).sightings)) {
          return refuse({ kind: "just-arrived" });
        }
        const outcome = await declineApprovalsForRedirect({
          redirect,
          decline: async ({ requestId, approvalIdentity }) =>
            actions.respondToThreadApproval({
              api: apis.ensure(environmentId),
              threadId,
              requestId,
              decision: "decline",
              approvalIdentity,
            }),
          source: pendingApprovalSourceFromStore(
            useStore,
            (state) => selectThreadByRef(state, ref)?.activities,
          ),
        });
        if (outcome.kind !== "declined") return refuse(outcome);
        const now = drafts.read(key).attachments;
        const { attachments } = chat.draft;
        if (
          now.length !== attachments.length ||
          now.some((attachment, index) => attachment.id !== attachments[index]?.id)
        ) {
          return refuse({ kind: "draft-changed", declined: outcome.declined });
        }
      }
      end(null);
      return "steer";
    };

  /** Queues the message, on the node or on this phone, or steers it into the running turn. */
  function queueMessage(chat: OpenChat, modelSelection: ModelSelection): Promise<SendOutcome> {
    const { ref, key, connected, threadBusy } = chat;
    const { text, attachments } = chat.draft;
    let steered = false;
    // Not after the images are read: a machine removed meanwhile takes this message along.
    const createdAt = new Date().toISOString();
    return sessions.busy(ref, "sending", async () => {
      let complete: Attachments;
      try {
        complete = await withImageData(attachments);
      } catch (error) {
        return fail(ref, errorMessage(error));
      }
      const taken = await sendThreadTurn(
        {
          ...ref,
          text,
          attachments: complete,
          modelSelection,
          runtimeMode: chat.thread.runtimeMode,
          interactionMode: chat.thread.interactionMode,
          tokenMode: chat.tokenMode,
          threadBusy,
          connected,
          serverQueue: chat.queueOnServer,
          serverQueueWaiting: chat.serverQueueWaiting,
        },
        {
          newMessageId,
          newCommandId,
          now: () => createdAt,
          enqueue: outbox.enqueueThreadOutboxMessage,
          beforeEnqueue: redirectApprovals(chat),
          steer: (message) => {
            steered = true;
            void queueActions.steerLocal(ref, message);
          },
          queueOnServer: async (message, { steer }) => {
            const queued = await followUps.queueThreadMessageOnServer(message);
            if (queued.kind === "refused") {
              fail(
                ref,
                `Not queued. ${errorMessage(queued.error, "The node did not queue the message.")}`,
              );
              return false;
            }
            if (queued.kind === "unknown") {
              // No answer: the outbox kept it under the same id and moves it to the node.
              drain.runOutboxDrain();
              return true;
            }
            const eligibility = steer ? read(ref).steerEligibility(message) : null;
            if (eligibility?.allowed) {
              steered = true;
              await queueActions.steerServer(ref, message.messageId, eligibility);
            }
            return true;
          },
          // `resolveThreadSendAction` already ruled a turn of its own out for these inputs.
          dispatch: async () => false,
        },
      );
      if (!taken) return "kept";
      take(key, text, attachments);
      // A message kept while the machine was away, or one freed by a turn that just ended.
      drain.runOutboxDrain();
      return steered ? "steered" : connected ? "queued" : "saved";
    });
  }

  /**
   * The first message of a chat that is not on a machine yet. Its text and attachments stay in the
   * draft: its screen goes away with them, and emptying the field first would only flicker.
   */
  function startChat(chat: ChatFacts, unstarted: UnstartedChat): Promise<SendOutcome> | "kept" {
    const { ref, draft } = chat;
    if (unstarted.read().started) return "kept";
    return sessions.busy(ref, "sending", async () => {
      try {
        const attachments = await withImageData(draft.attachments);
        // The machine may have gone meanwhile, and not every attachment can wait for it.
        const { block } = read(ref);
        if (block !== null) return fail(ref, block.message);
        const { queueing } = unstarted.read();
        await unstarted.start({ text: draft.text, attachments });
        return queueing ? "saved" : "sent";
      } catch (error) {
        return fail(
          ref,
          errorMessage(error, "The task could not be started. Your draft is still here."),
        );
      }
    });
  }

  /**
   * Sends what the field holds. Text typed on top of an older revision is only carried over: the
   * field shows something else than the draft by now (a second tap that raced the first, a failed
   * message that came back), and nothing goes out that the person has not seen.
   */
  return async function send(
    ref: ScopedThreadRef,
    typed: { readonly text: string; readonly revision: number },
  ): Promise<SendOutcome> {
    const key = scopedThreadKey(ref);
    const current = drafts.read(key).revision === typed.revision;
    drafts.push(key, typed.text, typed.revision);
    if (!current) return "kept";
    const chat = read(ref);
    const { text, attachments } = chat.draft;
    const { arriving, sending } = chat.session;
    if (sending || (text.trim() === "" && attachments.length + arriving.length === 0)) {
      return "kept";
    }
    sessions.update(ref, { error: null });
    const { block, thread, selectedModel, unstarted } = chat;
    // The first message of a chat is only ever that: there is no goal to set yet.
    const goal = unstarted ? null : parseThreadGoalSlashCommand(text);
    if (block !== null && (goal === null || blocksGoal(block))) {
      // The composer says that files are on their way; a tap too early is no failure.
      return block.reason === "adding" ? "kept" : fail(ref, block.message);
    }
    if (thread === undefined) return fail(ref, "Thread is not loaded yet.");
    if (unstarted) return startChat(chat, unstarted);
    const open: OpenChat = { ...chat, thread };
    if (goal !== null) return changeGoal(open, text, goal);
    const question = parseSideQuestionCommand(text);
    if (question !== null) {
      if (attachments.length + arriving.length > 0) {
        return fail(ref, threadTexts.read()("side.textOnly"));
      }
      const refused = sideChats.begin(open, question);
      if (refused !== null) return fail(ref, refused);
      take(key, text, []);
      return "side-chat";
    }
    if (selectedModel === null) return fail(ref, "No model is configured for this project.");
    if (chat.edit.active !== null) return saveQueueEdit(open, chat.edit.active, selectedModel);

    const route = resolveThreadSendAction({
      threadBusy: chat.threadBusy,
      connected: chat.connected,
      serverQueue: chat.queueOnServer,
      serverQueueWaiting: chat.serverQueueWaiting,
    });
    if (route !== "dispatch") return queueMessage(open, selectedModel);
    dispatchNow(open, selectedModel);
    return "sent";
  };
}
