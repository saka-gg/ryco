import { readAttachmentBytesFromTransport } from "@ryco/client-runtime/rpc";
import { readAttachmentPreviewFromTransport } from "@ryco/client-runtime/rpc/attachmentPreviewRead";
import {
  buildUsageLimitResumeDispatch,
  captureReviewedSendReadiness,
  checkpointRevertUnsupportedMessage,
  commitSendTurnDispatch,
  loadReturnedSentMessage,
} from "@ryco/client-runtime/state/composer";
import {
  resolveThreadWorkspaceRoot,
  resolveWorkspaceImageReference,
} from "@ryco/client-runtime/state/files";
import {
  canHtmlRenderSendFromMessage,
  MESSAGE_TEXT_PREVIEW_COPY,
  readHtmlRenderAttachment,
  revertKeptChangesDiscardedBy,
  selectConversationRevertSupported,
  selectFilesRevertSupported,
  type CheckpointRevertNotice,
} from "@ryco/client-runtime/state/session";
import {
  CONTINUE_AFTER_FAILURE_PROMPT,
  failedTurnNotice,
  selectSidebarThreadSummaryByRef,
  selectSubscribedClaudeReviewState,
  selectThreadByRef,
  selectThreadExistsByRef,
  useStore,
  waitForStoreCondition,
  isChatFileAttachment,
  type ChatAttachment,
  type ChatMessage,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import {
  clearQuestionDraft,
  readQuestionDraft,
  sendOptionalAnswerAsMessage,
  setPendingUserInputCustomAnswer,
  setQuestionDraftAnswer,
  togglePendingUserInputOptionSelection,
} from "@ryco/client-runtime/state/user-input";
import { secretRequestOutcomeText } from "@ryco/client-runtime/secretRequests";
import { userActionOutcomeLine } from "@ryco/client-runtime/userActionRequests";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { MessageId } from "@ryco/contracts";
import { ThreadId } from "@ryco/contracts/base-schemas";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";
import { htmlRenderFrameHeight } from "@ryco/shared/htmlRender";
import { bytesToBase64 } from "@ryco/shared/voicePcm";

import { CommandFailure, type FeatureHandlers } from "../../bridge/implement.ts";
import { earlierArtifactMessage, readOlderArtifacts, readPageDocument } from "./artifacts.ts";
import { messageAgent, stopAgent } from "./agentActions.ts";
import { createThreadAgents } from "./agents.ts";
import type { threadContract, ThreadParams, WireBanner } from "./contract.ts";
import { find, findStep } from "./find.ts";
import { editFork, submitFork } from "./fork.ts";
import { goalPlan, sendGoalPlan } from "./goal.ts";
import { changePullRequestWatch } from "./pullRequestWatch.ts";
import { parseHtmlRenderBridgeMessage } from "./model/htmlRenderDocument.ts";
import { bannerKey, createThreadHeader, failedTurnSubject } from "./header.ts";
import {
  acceptAgentControlProposal,
  rejectAgentControlProposal,
} from "./model/agentControlActions.ts";
import {
  editFromHereChoice,
  runEditFromHere,
  runUndoFileChanges,
  undoFileChangesChoice,
} from "./model/checkpointReverts.ts";
import { olderHistoryRead } from "./model/olderHistoryIntent.ts";
import { deliverPendingUserInputAnswer } from "./model/pendingUserInputCardModel.ts";
import {
  implementPlanHere,
  implementPlanInNewThread,
  planMarkdownExport,
  resolvePlanSavePath,
} from "./model/proposedPlanActions.ts";
import { sendSecretRequestAnswer } from "./model/secretRequestCardModel.ts";
import { buildThreadTimelineRows } from "./model/threadActivityFold.ts";
import {
  actionableThreadPlanId,
  actionFailureMessage,
  RENAME_ECHO_WAIT_MS,
  revertTurnCountByUserMessageIdOf,
  undoTurnCountByReplyIdOf,
} from "./model/threadDetailModel.ts";
import { resolveThreadRename } from "./model/threadHeaderMenuModel.ts";
import {
  imageAttachmentPreviewSize,
  readAttachmentDimensions,
} from "./model/threadAttachmentModel.ts";
import { threadMessageRowIndex } from "./model/threadTimelineList.ts";
import { buildThreadTimeline } from "./model/threadTimelineModel.ts";
import { sendUserActionRequestAnswer } from "./model/userActionRequestCardModel.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import {
  agentControlEnabled,
  approvalAnswerable,
  approvalIdOf,
  currentAnswer,
  pendingProposals,
  proposalDecisions,
  proposalsAnswerable,
  questionCard,
  questionIdOf,
  secretCards,
  userActionCards,
} from "./requests.ts";
import { requestKey, type ThreadServices } from "./services.ts";
import { retryStep } from "./stepTopic.ts";
import {
  KEEP_ANSWER_WAIT_MS,
  KEEP_ECHO_WAIT_MS,
  keepFailure,
  TEMPORARY_SUBJECT,
} from "./temporary.ts";
import { threadTexts } from "./texts.ts";
import { AUTO_LOAD_MAX_BYTES } from "./timelineRows.ts";
import { readWholeMessage } from "./wholeMessage.ts";

type Commands = FeatureHandlers<typeof threadContract>["commands"];
type RevertTarget = "edit" | "undo-files";

const FILE_FAILED = "This file could not be loaded.";
const IMAGE_FAILED = "This image could not be loaded.";
/**
 * Whether an image an agent's text names on the web loads by itself, as in Ryco's other clients,
 * or after a tap (`ask`). Loading tells the image's server that, when and from where it was read.
 */
const REMOTE_IMAGES: "load" | "ask" = "load" as "load" | "ask";
const APPROVAL_FAILED = "The decision could not be delivered. Reconnect and try again.";
const ANSWER_FAILED = "The answers could not be delivered. Reconnect and try again.";
const PROPOSAL_FAILED = "Failed to submit the decision.";
const CONNECTION_CHANGED = "The connection changed. Reconnect and try again.";
const ANSWER_CONNECTION_CHANGED =
  "The connection changed. Reconnect and send the answer again; your draft is kept.";
const NOT_CONNECTED = "Reconnect to this machine first.";
const GONE = "This request is no longer waiting.";
const ON_ITS_WAY = "Your answer is already on its way.";
/** How long a new chat may take to reach this device before it is opened anyway. */
const NEW_THREAD_WAIT_MS = 12_000;

const notReady = (message: string) => new CommandFailure("not-ready", message);
const notConnected = ({ refusal }: ThreadView) => notReady(refusal ?? NOT_CONNECTED);
const failed = (message: string, cause?: unknown) =>
  new CommandFailure("failed", message, cause === undefined ? undefined : { cause });

/** A declared failure as it is, anything else as what the machine said. */
const asFailure = (error: unknown) =>
  error instanceof CommandFailure ? error : failed(actionFailureMessage(error), error);

export function createThreadCommands(services: ThreadServices): Commands {
  const { actions, newCommandId, newMessageId, overlays, requireApi, supervisor } = services;

  const open = (params: ThreadParams) => {
    const reader = createThreadReader(services, params);
    return { reader, view: reader.read() };
  };
  const loadedThread = ({ thread }: ThreadView): Thread => {
    if (!thread) throw notReady("This chat is not loaded yet.");
    return thread;
  };
  const messageOf = (view: ThreadView, messageId: string) => {
    const message = view.thread?.messages.find(({ id }) => id === messageId);
    if (message === undefined) throw failed("This message is no longer in the chat.");
    return message;
  };
  const openAttachment = (
    payload: ThreadParams & { readonly messageId: string; readonly attachmentId: string },
  ) => {
    const { reader, view } = open(payload);
    const message =
      earlierArtifactMessage(services, reader, payload.messageId) ??
      messageOf(view, payload.messageId);
    const attachment = message.attachments?.find(({ id }) => id === payload.attachmentId);
    const { sizeBytes } = attachment ?? {};
    if (attachment === undefined || sizeBytes === undefined) {
      throw failed("This file is no longer in the chat.");
    }
    const read = {
      reference: {
        threadId: reader.threadId,
        messageId: message.id,
        attachmentId: payload.attachmentId,
      },
      sizeBytes,
      currentTransport: () => services.readApi(reader.environmentId)?.attachments,
    };
    return { reader, view, message, attachment, read };
  };
  const pageTitleOf = (attachment: ChatAttachment) =>
    readHtmlRenderAttachment(attachment)?.htmlRender.title ??
    attachment.name ??
    threadTexts.read()("artifacts.page");
  const mayPageSend = (message: Pick<ChatMessage, "role">, attachment: ChatAttachment) =>
    isChatFileAttachment(attachment) && canHtmlRenderSendFromMessage(message, attachment);
  const planOf = (view: ThreadView, planId: string) => {
    const plan = view.thread?.proposedPlans.find(({ id }) => id === planId);
    if (plan === undefined) throw notReady("This plan is no longer in the chat.");
    return plan;
  };
  /** Refuses the send when the connection it was made on has been replaced since. */
  const readiness = (reader: ThreadReader, message: string) =>
    captureReviewedSendReadiness(
      reader.environmentId,
      () => supervisor.read(reader.environmentId),
      message,
    );

  /**
   * Sends one answer: its card shows it at once, and what went wrong with it after, so a failure
   * is an answer here and not an error to show a second time. `send` answers with what the card says until the request leaves.
   */
  const answering = async (
    key: string,
    pending: { readonly sending: string; readonly attemptId?: string | undefined },
    send: () => Promise<{ readonly outcome?: string; readonly keep?: true }>,
    failure: (error: unknown) => string,
  ): Promise<{ readonly delivered: boolean }> => {
    overlays.answers.set(key, { ...pending, error: null });
    try {
      const { outcome, keep } = await send();
      if (outcome !== undefined) {
        overlays.answers.set(key, { sending: null, error: null, outcome });
      } else if (keep !== true) overlays.answers.set(key, undefined);
      return { delivered: true };
    } catch (error) {
      overlays.answers.set(key, { sending: null, error: failure(error) });
      return { delivered: false };
    }
  };
  const answerKey = (reader: ThreadReader, kind: Parameters<typeof requestKey>[2], id: string) =>
    requestKey(reader.environmentId, reader.threadId, kind, id);
  const refuseRepeat = (key: string) => {
    const pending = overlays.answers.get(key);
    if (pending?.outcome !== undefined) throw notReady(GONE);
    if (pending && pending.sending !== null) throw notReady(ON_ITS_WAY);
  };

  /** The agent as its row shows it now: what it no longer offers is refused. */
  const openAgent = (payload: ThreadParams & { readonly agentId: string }) => {
    const { reader, view } = open(payload);
    if (!view.connected) throw notConnected(view);
    const row = createThreadAgents(
      services,
      reader,
    )(view)
      .sections.flatMap(({ rows }) => rows)
      .find(({ key }) => key === payload.agentId);
    return { reader, row };
  };

  const changeGoal = (payload: ThreadParams, change: Parameters<typeof goalPlan>[1]) => {
    const { reader, view } = open(payload);
    const plan = goalPlan(view, change);
    return whileBusy(reader, () => sendGoalPlan(services, reader, plan));
  };

  // --- Questions -----------------------------------------------------------

  const openQuestion = (payload: ThreadParams & { readonly requestId: string }) => {
    const { reader, view } = open(payload);
    const model = buildThreadTimeline(view.chrome)?.viewModel;
    const userInput = [
      ...(model?.pendingUserInputs ?? []),
      ...(model?.optionalUserInputs ?? []),
    ].find((candidate) => questionIdOf(candidate) === payload.requestId);
    if (userInput === undefined) throw notReady(GONE);
    const key = answerKey(reader, "question", payload.requestId);
    const submitting = (overlays.answers.get(key)?.sending ?? null) !== null;
    return { reader, view, userInput, key, ...questionCard(reader, view, userInput, submitting) };
  };
  const openQuestionField = (
    payload: ThreadParams & { readonly requestId: string; readonly questionId: string },
  ) => {
    const question = openQuestion(payload);
    const field = question.userInput.questions.find(({ id }) => id === payload.questionId);
    if (field === undefined) throw notReady(GONE);
    if (!question.card.editable) throw notReady("This question cannot be answered right now.");
    return { ...question, field };
  };
  const respondToQuestion = (
    { reader, userInput }: Pick<ReturnType<typeof openQuestion>, "reader" | "userInput">,
    answers: Record<string, string | string[]>,
  ) =>
    actions.respondToThreadUserInput({
      api: requireApi(reader.environmentId),
      threadId: reader.threadId,
      requestId: userInput.requestId,
      answers,
      userInputIdentity: userInput.userInputIdentity,
    });

  // --- Reverts -------------------------------------------------------------

  const openRevert = (
    payload: ThreadParams & { readonly messageId: string; readonly target: RevertTarget },
  ) => {
    const { reader, view } = open(payload);
    const thread = loadedThread(view);
    const composer = services.composer.read();
    if (!view.connected) throw notConnected(view);
    if (!view.revertOffered) throw notReady("Wait for the current turn to finish.");
    const supported =
      payload.target === "edit" ? composer !== null : selectFilesRevertSupported(view.config);
    const turnCount = supported ? revertTurnCount(thread, payload) : undefined;
    if (turnCount === undefined) throw notReady("The chat cannot go back to this message.");
    const instanceId = thread.session?.providerInstanceId ?? thread.modelSelection.instanceId;
    const providerRefusal = checkpointRevertUnsupportedMessage(
      view.config?.providers.find((provider) => provider.instanceId === instanceId),
    );
    const keptChangesTurnCount = revertKeptChangesDiscardedBy(thread.activities, turnCount);
    const keepFilesAvailable = selectConversationRevertSupported(view.config);
    return {
      reader,
      view,
      composer,
      turnCount,
      providerRefusal,
      keptChangesTurnCount,
      keepFilesAvailable,
      choice:
        payload.target === "edit"
          ? editFromHereChoice({ keepFilesAvailable, keptChangesTurnCount })
          : undoFileChangesChoice({
              revertThreadAvailable: providerRefusal === null,
              keptChangesTurnCount,
            }),
    };
  };

  // --- The header's actions ------------------------------------------------

  /** Runs one header action at a time, for as long as its menu item allows it. */
  const headerAction = async (
    payload: ThreadParams,
    ids: ReadonlyArray<string>,
    run: (context: { readonly reader: ThreadReader; readonly view: ThreadView }) => Promise<void>,
  ): Promise<Record<string, never>> => {
    const { reader, view } = open(payload);
    if (!view.connected) throw notConnected(view);
    const item = createThreadHeader(
      services,
      reader,
    )(view)
      .menu.flatMap(({ items, more }) => [...items, ...more])
      .find(({ id }) => ids.includes(id));
    if (item?.enabled !== true) {
      throw notReady(item?.subtitle ?? "This cannot be done right now.");
    }
    return whileBusy(reader, () => run({ reader, view }));
  };
  const whileBusy = async (reader: ThreadReader, run: () => Promise<void>) => {
    if (overlays.busy.get(reader.key)) throw notReady("Another action is still running.");
    overlays.busy.set(reader.key, true);
    try {
      await run();
      return {};
    } catch (error) {
      throw asFailure(error);
    } finally {
      overlays.busy.set(reader.key, undefined);
    }
  };

  /** What the shared send engine asks before a send may go out. */
  const sendReview = (reader: ThreadReader) => ({
    ...services.composer.read()?.sendReview,
    // A send the live chat already clears skips the review's own read.
    readSubscribedClaudeReviewState: () =>
      selectSubscribedClaudeReviewState(
        useStore.getState(),
        scopeThreadRef(reader.environmentId, reader.threadId),
      ),
  });

  /** Continue after a failed turn: a plain message on the chat's own model and modes. */
  const continueFailedTurn = async (reader: ThreadReader, view: ThreadView) => {
    const thread = loadedThread(view);
    await commitSendTurnDispatch({
      ...sendReview(reader),
      providerDriver: thread.session?.provider ?? null,
      sourceProviderDriver: thread.session?.provider ?? null,
      assertMutationReady: readiness(reader, CONNECTION_CHANGED),
      api: requireApi(reader.environmentId),
      threadId: reader.threadId,
      isFirstMessage: false,
      isServerThread: true,
      title: thread.title,
      messageId: newMessageId(),
      commandId: newCommandId(),
      outgoingMessageText: CONTINUE_AFTER_FAILURE_PROMPT,
      turnAttachments: [],
      modelSelection:
        services.composer.read()?.stagedModelSelection(reader.key) ?? thread.modelSelection,
      runtimeMode: thread.runtimeMode,
      interactionMode: thread.interactionMode,
      tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
      bootstrap: undefined,
      sourceControlContexts: [],
      createdAt: new Date().toISOString(),
      newCommandId,
      beginLocalDispatch: () => {},
      persistThreadSettingsForNextTurn: () => Promise.resolve(),
    });
  };

  const usageLimitAction = async (
    reader: ThreadReader,
    view: ThreadView,
    limit: NonNullable<ReturnType<ReturnType<typeof createThreadHeader>>["usageLimit"]>,
    action: WireBanner["actions"][number]["id"],
  ) => {
    const thread = loadedThread(view);
    const api = requireApi(reader.environmentId);
    const { limitId } = limit.limit;
    switch (action) {
      case "handoff":
      case "resume": {
        const dispatch = buildUsageLimitResumeDispatch({
          api,
          thread,
          ...(action === "handoff"
            ? { handoffTo: limit.actions.continueOnAccount?.selection }
            : {}),
          assertMutationReady: readiness(reader, CONNECTION_CHANGED),
          createdAt: new Date().toISOString(),
          newCommandId,
        });
        if (dispatch) {
          await commitSendTurnDispatch({
            ...dispatch,
            ...sendReview(reader),
            // Another account starts a fresh session: there is no Claude resume to review.
            ...(action === "handoff" ? { skipClaudeResumeReview: () => true } : {}),
          });
        }
        return;
      }
      case "auto-resume":
      case "cancel-auto-resume":
        await api.orchestration.dispatchCommand({
          type: "thread.usage-limit.configure",
          commandId: newCommandId(),
          threadId: reader.threadId,
          limitId,
          autoResume: action === "auto-resume",
          createdAt: new Date().toISOString(),
        });
        return;
      case "snooze":
        if (limit.resetAt === null) return;
        await api.orchestration.dispatchCommand({
          type: "thread.snooze",
          commandId: newCommandId(),
          threadId: reader.threadId,
          snoozedUntil: limit.resetAt,
        });
        return;
      default:
        throw notReady("This cannot be done right now.");
    }
  };

  return {
    loadOlder: async (payload) => {
      const { reader, view } = open(payload);
      const page = view.environmentState?.threadHistoryByThreadId?.[reader.threadId]?.messages;
      if (!page?.hasMoreBefore) return { loaded: true };
      const read = olderHistoryRead(payload.trigger, payload.readerDragged);
      const load = view.environmentState?.threadHistoryLoadByThreadId?.[reader.threadId]?.messages;
      if (read.priority === "speculative" && load?.status === "loading") {
        return { loaded: true };
      }
      try {
        await supervisor.loadOlderThreadHistory({
          environmentId: reader.environmentId,
          threadId: reader.threadId,
          collection: "messages",
          page,
          ...read,
        });
        return { loaded: true };
      } catch {
        return { loaded: false };
      }
    },
    showMessage: async (payload) => {
      const { reader } = open(payload);
      const find = () => {
        const { thread, runningTurnId } = reader.read();
        const rows = buildThreadTimelineRows({
          entries: buildThreadTimeline(thread)?.timeline ?? [],
          runningTurnId,
          expandedFoldIds: new Set(),
          now: "",
        });
        const index = threadMessageRowIndex(rows, payload.messageId as MessageId);
        return index < 0 ? null : rows[index]!.id;
      };
      const rowId = find();
      if (rowId !== null) return { rowId };
      try {
        await supervisor.loadThreadHistoryAroundMessage({
          environmentId: reader.environmentId,
          threadId: reader.threadId,
          messageId: payload.messageId as MessageId,
          limit: 101,
        });
      } catch (error) {
        throw failed("This message could not be loaded.", error);
      }
      return { rowId: find() };
    },
    readMessageText: async (payload) => {
      const { reader, view } = open(payload);
      const message = messageOf(view, payload.messageId);
      if (message.textPreview === undefined) return { text: message.text, truncated: false };
      const { text, truncated } = await readWholeMessage(services, reader, message.id);
      return { text, truncated };
    },
    readAttachment: async (payload) => {
      const { read } = openAttachment(payload);
      try {
        return { base64: bytesToBase64(await readAttachmentBytesFromTransport(read)) };
      } catch (error) {
        throw failed(FILE_FAILED, error);
      }
    },
    readAttachmentPreview: async (payload) => {
      const { attachment, read } = openAttachment(payload);
      try {
        const loaded = await readAttachmentPreviewFromTransport({
          ...read,
          size: imageAttachmentPreviewSize(readAttachmentDimensions(attachment)),
          ...(payload.asked ? {} : { maxBytes: AUTO_LOAD_MAX_BYTES }),
        });
        return { base64: loaded && bytesToBase64(loaded.bytes) };
      } catch (error) {
        throw failed(FILE_FAILED, error);
      }
    },
    loadImage: async (payload) => {
      const { reader, view } = open(payload);
      const url = readUrl(payload.source);
      if (url !== null) {
        // Plain http would show the image, and that it was read, to everyone on the way.
        if (url.protocol !== "https:") throw failed(IMAGE_FAILED);
        return {
          image:
            REMOTE_IMAGES === "load" || payload.asked
              ? { kind: "fetch", url: url.href }
              : { kind: "ask", label: `Load image from ${url.hostname}` },
        };
      }
      const cwd = resolveThreadWorkspaceRoot({ ...view, thread: view.thread ?? null });
      const relativePath =
        cwd === null
          ? null
          : resolveWorkspaceImageReference(payload.source, { workspaceRoot: cwd });
      if (cwd === null || relativePath === null) throw failed(IMAGE_FAILED);
      try {
        const { dataBase64 } = await requireApi(reader.environmentId).projects.readFileBinary({
          cwd,
          relativePath,
        });
        return { image: { kind: "data", base64: dataBase64 } };
      } catch (error) {
        throw failed(IMAGE_FAILED, error);
      }
    },
    showWholeMessage: async (payload) => {
      const { reader, view } = open(payload);
      const message = messageOf(view, payload.messageId);
      if (message.textPreview === undefined) return {};
      if ((await readWholeMessage(services, reader, message.id)).truncated) {
        throw failed(MESSAGE_TEXT_PREVIEW_COPY.tooLong);
      }
      return {};
    },
    retryStep: (payload) => {
      retryStep(services, payload);
      return {};
    },
    stopAgent: (payload) => {
      const { reader, row } = openAgent(payload);
      // Done since it was tapped, or on its way: nothing to say.
      if (row?.stop) stopAgent(services, reader, row.stop);
      return {};
    },
    messageAgent: async (payload) => {
      const { reader, row } = openAgent(payload);
      const t = threadTexts.read();
      if (!row?.message) throw notReady(t("agent.gone"));
      if (payload.text.trim() === "") throw notReady(t("agent.messageHint"));
      const problem = await messageAgent(services, reader, row.message, payload.text);
      if (problem !== null) throw failed(problem);
      return { note: t("agent.messageSent") };
    },

    setGoal: ({ objective, ...payload }) => changeGoal(payload, { objective }),
    changeGoal: ({ action, ...payload }) => changeGoal(payload, { action }),
    setPullRequestWatch: async ({ action, ...payload }) => {
      const { reader, view } = open(payload);
      await changePullRequestWatch(services, reader, view, action);
      return {};
    },

    answerApproval: async (payload) => {
      const { reader, view } = open(payload);
      const approval = buildThreadTimeline(view.chrome)?.viewModel.pendingApprovals.find(
        (candidate) => approvalIdOf(candidate) === payload.requestId,
      );
      if (approval === undefined) throw notReady(GONE);
      const key = answerKey(reader, "approval", payload.requestId);
      if (currentAnswer(approval, overlays.answers.get(key)).sending !== null) {
        throw notReady(ON_ITS_WAY);
      }
      if (!approvalAnswerable(view, approval)) throw notConnected(view);
      return answering(
        key,
        {
          sending: payload.allow ? "Allowed" : "Denied",
          attemptId: approval.responseAttemptId,
        },
        async () => {
          await actions.respondToThreadApproval({
            api: requireApi(reader.environmentId),
            threadId: reader.threadId,
            requestId: approval.requestId,
            decision: payload.allow ? "accept" : "decline",
            approvalIdentity: approval.approvalIdentity,
          });
          // The choice stands until the approval leaves, or the machine asks again.
          return { keep: true };
        },
        () => APPROVAL_FAILED,
      );
    },
    chooseAnswer: (payload) => {
      const { draftKey, field } = openQuestionField(payload);
      if (!field.options.some(({ label }) => label === payload.option)) throw notReady(GONE);
      setQuestionDraftAnswer(
        draftKey,
        field.id,
        togglePendingUserInputOptionSelection(
          field,
          readQuestionDraft(draftKey).answers[field.id],
          payload.option,
        ),
      );
      return {};
    },
    writeAnswer: (payload) => {
      const { draftKey, field, userInput } = openQuestionField(payload);
      if (!userInput.nonBlocking) throw notReady("This question takes one of its options.");
      setQuestionDraftAnswer(
        draftKey,
        field.id,
        setPendingUserInputCustomAnswer(
          readQuestionDraft(draftKey).answers[field.id],
          payload.text,
        ),
      );
      return {};
    },
    submitAnswers: async (payload) => {
      const question = openQuestion(payload);
      const { answers, card, draftKey, key, reader, route, userInput, view } = question;
      if (answers === null) throw notReady("Answer every question first.");
      if (!card.canSubmit) throw notReady("This question cannot be answered right now.");
      const thread = loadedThread(view);
      return answering(
        key,
        { sending: "Submitting…" },
        async () => {
          await deliverPendingUserInputAnswer({
            userInput,
            route,
            answers,
            respond: (value) => respondToQuestion(question, value),
            sendAsMessage: (value) =>
              sendOptionalAnswerAsMessage({
                api: requireApi(reader.environmentId),
                threadId: reader.threadId,
                userInput,
                answers: value,
                attachments: [],
                thread: {
                  title: thread.title,
                  modelSelection: thread.modelSelection,
                  runtimeMode: thread.runtimeMode,
                  interactionMode: thread.interactionMode,
                  tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
                },
                providerDriver: thread.session?.provider ?? null,
                assertMutationReady: readiness(reader, ANSWER_CONNECTION_CHANGED),
                newCommandId,
                newMessageId,
              }),
          });
          clearQuestionDraft(draftKey);
          return {};
        },
        () => ANSWER_FAILED,
      );
    },
    dismissQuestion: async (payload) => {
      const question = openQuestion(payload);
      if (!question.card.canDismiss) throw notReady("This question cannot be dismissed right now.");
      return answering(
        question.key,
        { sending: "Dismissing…" },
        async () => {
          await respondToQuestion(question, {});
          clearQuestionDraft(question.draftKey);
          return {};
        },
        () => ANSWER_FAILED,
      );
    },
    answerSecret: (payload) => {
      if (payload.value.trim().length === 0) throw notReady("Enter a value first.");
      return answerSecret(payload, { type: "provide", value: payload.value });
    },
    declineSecret: (payload) => answerSecret(payload, { type: "decline" }),
    finishUserAction: async (payload) => {
      const { reader, view } = open(payload);
      const { access, requests } = userActionCards(view);
      const request = requests.find(({ requestId }) => requestId === payload.requestId);
      if (request === undefined) throw notReady(GONE);
      const key = answerKey(reader, "user-action", payload.requestId);
      refuseRepeat(key);
      if (!access.canAnswer) throw notReady(access.reason ?? NOT_CONNECTED);
      return answering(
        key,
        { sending: payload.done ? "Finishing…" : "Declining…" },
        async () => {
          const sent = await sendUserActionRequestAnswer({
            api: () => requireApi(reader.environmentId),
            threadId: reader.threadId,
            requestId: request.requestId,
            answer: payload.done ? "done" : "declined",
          });
          if (sent.kind === "failed") throw failed(sent.error);
          return { outcome: userActionOutcomeLine(sent.outcome) };
        },
        actionFailureMessage,
      );
    },
    decideProposal: async (payload) => {
      const { reader, view } = open(payload);
      const proposal = agentControlEnabled(view)
        ? pendingProposals(reader, view).find(({ proposalId }) => proposalId === payload.proposalId)
        : undefined;
      if (proposal === undefined) throw notReady(GONE);
      const key = answerKey(reader, "proposal", payload.proposalId);
      refuseRepeat(key);
      if (!proposalsAnswerable(view)) throw notReady(view.proposalRefusal ?? NOT_CONNECTED);
      const { decisions, executor } = proposalDecisions(services, proposal);
      if (payload.approve && !decisions.canApprove) {
        throw notReady(decisions.approveUnavailableLabel ?? "This plan cannot be approved here.");
      }
      return answering(
        key,
        { sending: payload.approve ? "Approving…" : "Rejecting…" },
        async () => {
          // A project copy is approved together with starting it from this phone.
          if (payload.approve && executor !== null) {
            await executor.approve({ environmentId: reader.environmentId, proposal });
            return {};
          }
          const input = {
            api: requireApi(reader.environmentId),
            proposalId: proposal.proposalId,
          };
          await (payload.approve
            ? acceptAgentControlProposal(input)
            : rejectAgentControlProposal(input));
          return {};
        },
        (error) => (error instanceof Error ? error.message : PROPOSAL_FAILED),
      );
    },

    revertChoice: (payload) => {
      const { choice } = openRevert(payload);
      return {
        title: choice.title,
        message: choice.message,
        options: choice.options.map(({ mode, label, destructive }) => ({
          mode,
          label,
          destructive,
        })),
      };
    },
    revert: async (payload) => {
      const context = openRevert(payload);
      const { choice, composer, reader, view } = context;
      if (!choice.options.some(({ mode }) => mode === payload.mode)) {
        throw notReady("The chat cannot go back that way.");
      }
      const request = {
        api: services.readApi(reader.environmentId) ?? null,
        environmentId: reader.environmentId,
        threadId: reader.threadId,
        turnCount: context.turnCount,
        environmentUnavailable: !view.connected,
        turnInProgress: view.running || view.sendBusy,
        providerRefusal: context.providerRefusal,
        keptChangesTurnCount: context.keptChangesTurnCount,
        readThread: () => selectThreadByRef(useStore.getState(), reader.ref),
        subscribe: (listener: () => void) => useStore.subscribe(listener),
        // The reader chose before this command was sent.
        choose: () => Promise.resolve(payload.mode),
        newCommandId,
      };
      const answer = (error: string | null, notice: CheckpointRevertNotice | null) => {
        if (error !== null) throw failed(error);
        return { notice: notice && { title: notice.title, detail: notice.detail } };
      };
      if (payload.target === "undo-files") {
        const { error, notice } = await runUndoFileChanges(request);
        return answer(error, notice);
      }
      if (composer === null) throw notReady("The chat cannot go back to this message.");
      const { returned } = composer;
      const message = messageOf(view, payload.messageId);
      const result = await runEditFromHere({
        ...request,
        threadKey: reader.key,
        keepFilesAvailable: context.keepFilesAvailable,
        prepare: () =>
          loadReturnedSentMessage({
            message,
            composerAttachments: returned.heldAttachments(reader.key),
            refuse: (attachments) => returned.refuse(reader.key, attachments),
            load: (attachment) => returned.load(reader.key, message.id, attachment),
          }),
        returned,
      });
      return answer(result.error, result.kind === "returned" ? result.notice : null);
    },
    implementPlan: async (payload) => {
      const { reader, view } = open(payload);
      const thread = loadedThread(view);
      const plan = planOf(view, payload.planId);
      const waiting = buildThreadTimeline(view.chrome)?.viewModel.pendingUserInputs.length ?? 0;
      if (actionableThreadPlanId(thread, view.canTakeTurn && waiting === 0) !== plan.id) {
        throw notReady("This plan cannot be implemented right now.");
      }
      const source = {
        threadId: reader.threadId,
        planId: plan.id,
        planMarkdown: plan.planMarkdown,
      };
      const settings = {
        modelSelection:
          services.composer.read()?.stagedModelSelection(reader.key) ?? thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        tokenMode: thread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
      };
      const ids = { newCommandId, newMessageId };
      overlays.implementing.set(reader.key, true);
      try {
        const api = requireApi(reader.environmentId);
        if (!payload.inNewChat) {
          await implementPlanHere({
            api,
            plan: source,
            titleSeed: thread.title,
            interactionMode: thread.interactionMode,
            setInteractionMode: (mode) =>
              actions.setThreadInteractionMode(api, reader.threadId, mode),
            settings,
            ids,
          });
          return { threadId: null };
        }
        const newThreadId = ThreadId.make(services.newId());
        await implementPlanInNewThread({
          api,
          plan: source,
          newThreadId,
          projectId: thread.projectId,
          branch: thread.branch,
          worktreePath: thread.worktreePath,
          settings,
          // A plan made in a temporary chat stays in one.
          temporary: view.summary?.temporary?.rule,
          ids,
        });
        await waitForStoreCondition({
          ready: (state) =>
            selectThreadExistsByRef(state, scopeThreadRef(reader.environmentId, newThreadId)),
          timeoutMs: NEW_THREAD_WAIT_MS,
        });
        return { threadId: newThreadId };
      } catch (error) {
        throw asFailure(error);
      } finally {
        overlays.implementing.set(reader.key, undefined);
      }
    },
    exportPlan: (payload) =>
      planMarkdownExport(planOf(open(payload).view, payload.planId).planMarkdown),
    savePlan: async (payload) => {
      const { reader, view } = open(payload);
      const plan = planOf(view, payload.planId);
      const cwd = view.thread?.worktreePath ?? view.project?.cwd ?? null;
      if (cwd === null) throw notReady("This chat has no folder on its machine yet.");
      const relativePath = resolvePlanSavePath(payload.path);
      if (relativePath === null) throw notReady("Use a path inside the chat's folder.");
      if (!view.connected || view.cached.actionsDisabled) throw notConnected(view);
      return whileBusy(reader, async () => {
        const { contents } = planMarkdownExport(plan.planMarkdown);
        await requireApi(reader.environmentId).projects.writeFile({ cwd, relativePath, contents });
      });
    },

    find: (payload) => {
      find(services, payload, payload.query);
      return {};
    },
    findStep: (payload) => {
      findStep(services, payload, payload.direction);
      return {};
    },
    loadOlderArtifacts: (payload) => {
      readOlderArtifacts(services, createThreadReader(services, payload), true);
      return {};
    },
    readPage: async (payload) => {
      const { message, attachment, read } = openAttachment(payload);
      const { dark, inPlace, backgrounds } = payload;
      try {
        return await readPageDocument(payload.environmentId, read, {
          title: pageTitleOf(attachment),
          dark,
          inPlace,
          backgrounds,
          maySend: mayPageSend(message, attachment),
        });
      } catch (error) {
        throw failed(threadTexts.read()("page.loadFailed"), error);
      }
    },
    pageSaid: async (payload) => {
      const nothing = { url: null, frame: null, reply: null, ask: null };
      const said = parseHtmlRenderBridgeMessage(payload.message);
      if (said === undefined) return nothing;
      if (said.kind === "open-link") return { ...nothing, url: payload.tapped ? said.url : null };
      const { reader, message, attachment } = openAttachment(payload);
      if (said.kind === "content-height") {
        const render = readHtmlRenderAttachment(attachment)?.htmlRender;
        if (render === undefined || payload.width === null) return nothing;
        const height = htmlRenderFrameHeight(render, Math.round(payload.width), said.height);
        return { ...nothing, frame: { height, scrolls: said.height > height + 1 } };
      }
      const page = {
        pageId: payload.pageId,
        title: pageTitleOf(attachment),
        maySend: () => mayPageSend(message, attachment),
        queue: (text: string) => services.composer.read()?.queueText(reader.key, text) === true,
      };
      return { ...nothing, ...(await services.pages.said(page, said.request, payload.tapped)) };
    },
    answerPage: async ({ pageId, askId, send }) => ({
      reply: null,
      ask: null,
      problem: null,
      ...(await services.pages.answer(pageId, askId, send)),
    }),
    editFork: (payload) => {
      editFork(services, payload);
      return {};
    },
    submitFork: (payload) => {
      if (!submitFork(services, payload)) throw notReady(threadTexts.read()("fork.notNow"));
      return {};
    },

    rename: async (payload) => {
      const { reader, view } = open(payload);
      const { model, title: current } = createThreadHeader(services, reader)(view);
      if (!view.connected || view.cached.actionsDisabled || model === null) {
        throw notConnected(view);
      }
      const to = resolveThreadRename(current, payload.title);
      if (to === null) return {};
      const pending = { from: model.title, to };
      // Only this rename's own title is taken back: a newer one may show by then.
      const settle = () => {
        if (overlays.renames.get(reader.key) === pending) {
          overlays.renames.set(reader.key, undefined);
        }
      };
      overlays.renames.set(reader.key, pending);
      try {
        await actions.renameThread(requireApi(reader.environmentId), reader.threadId, to);
      } catch (error) {
        settle();
        throw asFailure(error);
      }
      void waitForStoreCondition({
        ready: (state) => selectThreadByRef(state, reader.ref)?.title.trim() === to,
        timeoutMs: RENAME_ECHO_WAIT_MS,
      }).then(settle);
      return {};
    },
    setSettled: (payload) =>
      headerAction(payload, [payload.settled ? "settle" : "unsettle"], ({ reader }) =>
        actions.setThreadSettled(
          requireApi(reader.environmentId),
          reader.threadId,
          payload.settled,
        ),
      ),
    setArchived: (payload) =>
      headerAction(payload, [payload.archived ? "archive" : "unarchive"], ({ reader }) =>
        actions.setThreadArchived(
          requireApi(reader.environmentId),
          reader.threadId,
          payload.archived,
        ),
      ),
    deleteChat: (payload) =>
      headerAction(payload, ["delete"], ({ reader }) =>
        actions.trashThread(requireApi(reader.environmentId), reader.threadId),
      ),
    compact: (payload) =>
      headerAction(payload, ["compact"], ({ reader }) =>
        actions.compactThreadNow(
          requireApi(reader.environmentId),
          reader.threadId,
          readiness(reader, CONNECTION_CHANGED),
        ),
      ),
    stopSession: (payload) =>
      headerAction(payload, ["stop-session"], ({ reader }) =>
        actions.stopThreadSession(requireApi(reader.environmentId), reader.threadId),
      ),
    runBannerAction: async (payload) => {
      const { reader, view } = open(payload);
      const { banners, usageLimit } = createThreadHeader(services, reader)(view);
      const offered = banners
        .find(({ kind }) => kind === payload.banner)
        ?.actions.find(({ id }) => id === payload.action);
      if (offered?.enabled !== true) throw notReady("This cannot be done right now.");
      if (payload.action === "keep") return { delivered: await keepChat(reader) };
      const turnId = view.chrome ? (failedTurnNotice(view.chrome)?.turnId ?? null) : null;
      if (payload.action === "dismiss" && turnId !== null) {
        overlays.dismissedTurns.set(reader.key, turnId);
        return { delivered: true };
      }
      const limit = payload.banner === "usage-limit" ? usageLimit : null;
      const subject =
        limit?.limit.limitId ?? (view.chrome && turnId && failedTurnSubject(view.chrome, turnId));
      if (!subject) throw notReady("This cannot be done right now.");
      const key = bannerKey(reader.key, limit ? "usage-limit" : "failed-turn");
      overlays.banners.set(key, { subject, sending: payload.action, error: null });
      try {
        await (limit
          ? usageLimitAction(reader, view, limit, payload.action)
          : continueFailedTurn(reader, view));
        // The failed turn stays on screen until the machine moves on: a second tap must not send
        // again. A limit's own actions repeat safely, and may be offered again.
        if (limit) overlays.banners.set(key, undefined);
        return { delivered: true };
      } catch (error) {
        const { message } = asFailure(error);
        overlays.banners.set(key, { subject, sending: null, error: message });
        return { delivered: false };
      }
    },
  };

  /** The value stays in this call: no error, log or overlay ever holds it. */
  /** The banner stays, its Keep taken, until the machine's own state says that the chat is kept. */
  async function keepChat(reader: ThreadReader): Promise<boolean> {
    const key = bannerKey(reader.key, "temporary");
    const pending = { subject: TEMPORARY_SUBJECT, sending: "keep", error: null };
    overlays.banners.set(key, pending);
    // An answer that never comes must not leave the button off for good.
    let giveUp: (reason: Error) => void = () => undefined;
    const unanswered = new Promise<never>((_, reject) => (giveUp = reject));
    const timer = setTimeout(() => giveUp(new Error("No answer.")), KEEP_ANSWER_WAIT_MS);
    try {
      await Promise.race([
        actions.keepTemporaryThread(requireApi(reader.environmentId), reader.threadId),
        unanswered,
      ]);
    } catch {
      // It may have arrived all the same; keeping it twice changes nothing.
      if (overlays.banners.get(key) === pending) {
        overlays.banners.set(key, { ...pending, sending: null, error: keepFailure() });
      }
      return false;
    } finally {
      clearTimeout(timer);
    }
    void waitForStoreCondition({
      ready: (state) => selectSidebarThreadSummaryByRef(state, reader.ref)?.temporary === undefined,
      timeoutMs: KEEP_ECHO_WAIT_MS,
    }).then(() => {
      if (overlays.banners.get(key) === pending) overlays.banners.set(key, undefined);
    });
    return true;
  }

  async function answerSecret(
    payload: ThreadParams & { readonly requestId: string },
    answer: Parameters<typeof sendSecretRequestAnswer>[0]["answer"],
  ) {
    const { reader, view } = open(payload);
    const { access, requests } = secretCards(view);
    const request = requests.find(({ requestId }) => requestId === payload.requestId);
    if (request === undefined) throw notReady(GONE);
    const key = answerKey(reader, "secret", payload.requestId);
    refuseRepeat(key);
    if (!access.canAnswer) throw notReady(access.reason ?? NOT_CONNECTED);
    return answering(
      key,
      { sending: answer.type === "provide" ? "Saving…" : "Declining…" },
      async () => {
        const sent = await sendSecretRequestAnswer({
          api: () => requireApi(reader.environmentId),
          threadId: reader.threadId,
          requestId: request.requestId,
          answer,
        });
        if (sent.kind === "failed") throw failed(sent.error);
        return sent.kind === "answered"
          ? { outcome: secretRequestOutcomeText(request, sent.outcome) }
          : {};
      },
      actionFailureMessage,
    );
  }
}

/** The address a markdown image names, or null for a path. */
function readUrl(source: string): URL | null {
  if (!/^https?:/i.test(source.trim())) return null;
  try {
    return new URL(source.trim());
  } catch {
    throw failed(IMAGE_FAILED);
  }
}

function revertTurnCount(
  thread: Thread,
  { messageId, target }: { readonly messageId: string; readonly target: RevertTarget },
): number | undefined {
  if (target === "edit") {
    return revertTurnCountByUserMessageIdOf(thread.messages, thread.turnDiffSummaries).get(
      messageId as MessageId,
    );
  }
  const byReply = undoTurnCountByReplyIdOf(thread.turnDiffSummaries);
  const own = byReply.get(messageId as MessageId);
  if (own !== undefined) return own;
  // An HTML page's row stands in for the blank reply its turn ended with.
  const turnId = thread.messages.find(({ id }) => id === messageId)?.turnId;
  const reply = turnId
    ? thread.turnDiffSummaries.find((summary) => summary.turnId === turnId)?.assistantMessageId
    : undefined;
  return reply ? byReply.get(reply) : undefined;
}
