import {
  appAtomRegistry,
  getWsConnectionStatusForEnvironment,
  getWsConnectionUiState,
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
  wsConnectionStatusForEnvironmentAtom,
} from "@ryco/client-runtime/rpc";
import { scopeProjectRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  deriveChatFileUploadSendBlock,
  deriveProviderSelectionPolicy,
  resolveApprovalRedirect,
  selectionAllowedAtSendBoundary,
} from "@ryco/client-runtime/state/composer";
import {
  deriveFollowUpQueueView,
  followUpQueueEditAttachments,
  selectThreadFollowUpQueue,
  shouldQueueFollowUpOnServer,
} from "@ryco/client-runtime/state/message-queue";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  readCheckpointRevertPhase,
  subscribeCheckpointReverts,
} from "@ryco/client-runtime/state/session";
import {
  createThreadSelectorByRef,
  selectEnvironmentHydratedFromCacheAt,
  selectProjectByRef,
  selectThreadAvailabilityByRef,
  selectThreadDetailLoaded,
  selectThreadLiveDetailLoaded,
  useStore,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import type { ModelSelection, ScopedThreadRef, ServerConfig } from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE, ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import {
  connectionReasonCopy,
  isPassingReason,
  readConnectionReason,
  subscribeConnectionReasons,
} from "../thread/connectionReason.ts";
import { threadStopping } from "../thread/model/optimisticThreadActionsModel.ts";
import { deriveThreadCachedView } from "../thread/model/threadCachedViewModel.ts";
import { threadTexts } from "../thread/texts.ts";
import type { createComposerContext } from "./context.ts";
import { readServerFollowUpQueueSupported } from "./delivery/followUpQueue.ts";
import { newTaskAttachmentSendBlock } from "../newTask/model/newTaskAttachments.ts";
import type { Drafts } from "./drafts.ts";
import { composerBlock, composerStorageProblem } from "./model/composerGate.ts";
import { isDraftComposerFileAttachment } from "./model/draftAttachments.ts";
import { threadFilesArrivalNotice } from "./model/filesArrival.ts";
import { buildModelPickerModel } from "./model/modelPickerModel.ts";
import {
  localFollowUpQueueRows,
  serverQueueEditView,
  threadHasStarted,
  threadQueuedMessageSteerEligibility,
  threadSessionPhase,
} from "./model/threadComposerModel.ts";
import { isUnstartedRef } from "./unstartedChats.ts";

export type ComposerServices = ReturnType<typeof createComposerContext> & {
  readonly drafts: Drafts;
};

const NO_ACTIVITIES: Thread["activities"] = [];

/**
 * Everything the composer of one chat decides from, read at once from the stores: what a topic
 * shows and what a command checks are the same reading. Nothing here is a rule of its own; each
 * value names the shared or moved function that owns it.
 */
export function createChatFacts(services: ComposerServices, ref: ScopedThreadRef) {
  const { apis, drafts, sessions, outbox, followUps, drain, uploads, environments, preferences } =
    services;
  const { arrivals, unstartedChats } = services;
  const { threadId } = ref;
  const key = scopedThreadKey(ref);
  const selectThread = createThreadSelectorByRef(ref);
  const requests = derived((input: { readonly activities: Thread["activities"] }) => ({
    approvals: derivePendingApprovals(input.activities),
    userInputs: derivePendingUserInputs(input.activities),
  }));
  const picker = derived(
    (input: {
      readonly serverConfig: ServerConfig | null;
      readonly currentSelection: ModelSelection | null;
      readonly lockedProviderKey: string | null;
    }) => buildModelPickerModel(input),
  );

  function read() {
    const state = useStore.getState();
    const unstarted = unstartedChats.get(key) ?? null;
    const seat = unstarted?.read() ?? null;
    // The machine behind the chat: the address of one nobody started yet does not name it.
    const environmentId = seat?.environmentId ?? ref.environmentId;
    const thread = seat ? seat.thread : selectThread(state);
    const project = seat
      ? seat.project
      : thread && selectProjectByRef(state, scopeProjectRef(environmentId, thread.projectId));
    const config = readEnvironmentServerConfig(environmentId) ?? null;
    const providers = config?.providers ?? [];
    const machine =
      environments.read().find((candidate) => candidate.environmentId === environmentId) ?? null;
    const session = sessions.read(key);
    const draft = drafts.read(key);

    const uiState = getWsConnectionUiState(getWsConnectionStatusForEnvironment(environmentId));
    const cachedAt = selectEnvironmentHydratedFromCacheAt(state, environmentId);
    const socketConnected = uiState === "connected";
    const commands = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      ORCHESTRATION_WS_METHODS.dispatchCommand,
    );
    const connected = socketConnected && commands.allowed && cachedAt === null;
    // The home row's readiness includes this phone's role on the machine.
    const mutationReady =
      commands.allowed && (machine ? machine.mutationReady === true : connected);
    // Without a connection it is the last role the machine or the Hub reported.
    const readOnly =
      commands.kind === "role" ||
      machine?.connectionState === "read-only" ||
      machine?.role === "viewer";
    const reason =
      cachedAt === null ? null : readConnectionReason(services.registry, environmentId);
    const cachedView = deriveThreadCachedView({
      hydratedFromCacheAt: cachedAt,
      // What passes by itself leaves the field open, as for any machine that is away.
      degradedReason: isPassingReason(reason) ? null : reason,
      reasonCopy: connectionReasonCopy(threadTexts.read()),
      staleDetail: machine?.staleDetail ?? null,
      hasMessages: (thread?.messages.length ?? 0) > 0,
    });
    const { actionsDisabled } = cachedView;

    const activities = thread?.activities ?? NO_ACTIVITIES;
    const liveDetail = selectThreadLiveDetailLoaded(state, ref);
    const pending = requests({ activities });
    // Saved requests may be answered already: only live ones count.
    const approvals = liveDetail ? pending.approvals : [];

    const messages = outbox
      .listThreadOutboxMessages()
      .filter(
        (message) => message.environmentId === environmentId && message.threadId === threadId,
      );
    const serverQueue = selectThreadFollowUpQueue(state, ref);
    const queue = deriveFollowUpQueueView({
      server: serverQueue,
      pending: followUps.pendingStore.getState().pendingByThreadKey[key] ?? [],
      local: localFollowUpQueueRows(messages, {
        steeringMessageIds: new Set(session.steers.keys()),
        movingMessageId: outbox.getThreadOutboxMovingMessageId(key),
      }),
      localHold: outbox.getThreadOutboxHold(key),
    });
    const edit = serverQueueEditView({
      edit: session.queueEdit,
      threadKey: key,
      queue: serverQueue,
      detailLoaded: selectThreadDetailLoaded(state, ref),
      saving: session.savingQueueEdit,
    });
    const editEntry =
      edit.active &&
      serverQueue?.entries.find((entry) => entry.messageId === edit.active?.messageId);

    const canonicalModel = thread?.modelSelection ?? null;
    const selectedModel: ModelSelection | null = session.stagedModel ?? canonicalModel;
    const driverOf = (selection: ModelSelection | null) =>
      providers.find((provider) => provider.instanceId === selection?.instanceId)?.driver ?? null;
    const started = thread !== undefined && threadHasStarted(thread);
    const sendBusy = session.sending || session.dispatching > 0;
    const reverting = readCheckpointRevertPhase(key) === "reverting";
    const selectionPolicy = deriveProviderSelectionPolicy({
      threadStarted: started,
      canonicalProvider: thread?.session?.provider ?? driverOf(canonicalModel),
      phase: threadSessionPhase(thread?.session?.status),
      orchestrationStatus: thread?.session?.orchestrationStatus ?? null,
      isConnecting: uiState === "connecting",
      isSendBusy: sendBusy,
      isPreparingWorktree: false,
      hasPendingApproval: approvals.length > 0,
      hasPendingUserInput: liveDetail && pending.userInputs.length > 0,
      hasQueuedMessage: queue.rows.length > 0,
      isRevertingCheckpoint: reverting,
      mutationAllowed: !actionsDisabled,
      environmentAvailable: connected,
      isPhoneTier: false,
    });
    const modelPicker = thread
      ? picker({
          serverConfig: config,
          currentSelection: selectedModel,
          lockedProviderKey:
            selectionPolicy.mode === "continuation-only"
              ? (canonicalModel?.instanceId ?? null)
              : null,
        })
      : null;

    const turnRunning = thread?.latestTurn?.state === "running";
    const turnId = thread?.session?.activeTurnId ?? thread?.latestTurn?.turnId ?? null;
    const running =
      !cachedView.headerForcedOffline && (turnRunning || thread?.session?.status === "running");
    const stopping = threadStopping({
      pending: session.pendingStop,
      running,
      activeTurnId: turnId,
    });

    const dispatchPending = outbox.isThreadOutboxDispatchPending(key);
    const threadBusy = turnRunning || dispatchPending;
    const steerEligibility = (
      message: Parameters<typeof threadQueuedMessageSteerEligibility>[0]["message"],
    ) =>
      threadQueuedMessageSteerEligibility({ message, thread, providers, mutationReady: connected });
    const tokenMode = thread?.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE;
    /** What a message sent now does about the approvals on screen. */
    const redirectFor = (message: Parameters<typeof steerEligibility>[0], text: string) =>
      resolveApprovalRedirect({
        approvals,
        runtimeSessionId: thread?.session?.runtimeSessionId,
        activeTurnId: thread?.session?.activeTurnId,
        steerAllowed: threadBusy && connected && steerEligibility(message).allowed,
        isSlashCommand: text.trimStart().startsWith("/"),
        questionPending: liveDetail && pending.userInputs.length > 0,
        redirectedTurnId: session.redirectedTurns.get(key) ?? null,
      });

    const phase =
      thread !== undefined
        ? ("ready" as const)
        : selectThreadAvailabilityByRef(state, ref) === "missing"
          ? ("missing" as const)
          : ("loading" as const);
    const files = draft.attachments.filter(isDraftComposerFileAttachment);
    const lost = files.find((attachment) => attachment.uploadState === "needsReattach");
    const block = composerBlock({
      phase,
      readOnly,
      // A chat that waits on this phone for its machine can be written while that is away.
      unavailable:
        cachedView.composerDisabled && !seat
          ? (cachedView.banner?.text ?? "This machine is not available.")
          : null,
      filesArriving: threadFilesArrivalNotice(thread?.activities, liveDetail, arrivals.read(key)),
      reverting,
      adding: session.arriving.map(({ name }) => name),
      attachments: lost
        ? `Attach '${lost.name}' again to send this message.`
        : seat
          ? newTaskAttachmentSendBlock({
              attachments: draft.attachments,
              getRecord: uploads.engine.get,
              queueing: seat.queueing,
              nowMs: Date.now(),
            })
          : deriveChatFileUploadSendBlock({
              attachmentIds: files.map((attachment) => attachment.id),
              getRecord: uploads.engine.get,
              nowMs: Date.now(),
            }).blockReason,
      start: seat?.block ?? null,
      hasModel: selectedModel !== null,
      handoffAllowed:
        canonicalModel === null ||
        selectedModel === null ||
        selectionAllowedAtSendBoundary({
          threadStarted: started,
          policy: selectionPolicy,
          canonicalSelection: canonicalModel,
          targetSelection: selectedModel,
        }),
    });

    return {
      ref,
      key,
      /** The chat's machine, which `ref` does not name for a chat nobody started yet. */
      environmentId,
      unstarted,
      seat,
      phase,
      thread,
      project,
      config,
      providers,
      capabilities: config?.environment.capabilities,
      machine,
      session,
      draft,
      socketConnected,
      /** What the machine takes from this phone, whether or not its socket is open. */
      commands,
      connected,
      mutationReady,
      actionsDisabled,
      cachedView,
      activities,
      approvals,
      started,
      canonicalModel,
      selectedModel,
      driver: driverOf(selectedModel),
      tokenMode,
      modelPicker,
      favorites: preferences.getPreferencesSnapshot().favorites ?? [],
      /** Model and access changes wait for a live chat and for the change before them. */
      policyBlocked: seat ? seat.started : phase !== "ready" || actionsDisabled || !mutationReady,
      serverQueue,
      queue,
      outboxMessages: messages,
      edit,
      editAttachments: edit.active ? followUpQueueEditAttachments(edit.active, editEntry) : [],
      running,
      stopping,
      turnId,
      canStop: running && mutationReady && !actionsDisabled,
      threadBusy,
      serverQueueWaiting: drain.readServerFollowUpQueueWaiting(ref),
      queueOnServer: shouldQueueFollowUpOnServer({
        serverQueueSupported: readServerFollowUpQueueSupported(environmentId),
        serverThread: true,
        mutationReady: connected && drain.readThreadOutboxEnvironment(environmentId).mutationReady,
        deviceQueueLength: messages.length,
        deviceDispatchPending: dispatchPending,
      }),
      steerEligibility,
      redirectFor,
      block,
      storageProblem:
        composerStorageProblem({
          drafts: drafts.isUnreadable(),
          messages: outbox.isStoredQueueUnreadable(),
        }) ??
        // A chat that is gone says so itself.
        (phase === "loading" && draft.text !== "" && drafts.isWithheld(key)
          ? threadTexts.read()("draft.notSaved")
          : null),
    };
  }

  return {
    read,
    subscribe: (listener: () => void): (() => void) =>
      subscribeAll(
        [
          (changed) => useStore.subscribe(changed),
          environments.subscribe,
          subscribeEnvironmentServerConfigs,
          subscribeCheckpointReverts,
          subscribeConnectionReasons,
          threadTexts.subscribe,
          unstartedChats.subscribe,
          arrivals.subscribe,
          // An unstarted chat's seat listens to its machine, which can change.
          ...(isUnstartedRef(ref)
            ? []
            : [
                (changed: () => void) =>
                  appAtomRegistry.subscribe(
                    wsConnectionStatusForEnvironmentAtom(ref.environmentId),
                    changed,
                  ),
              ]),
          drafts.subscribe,
          sessions.subscribe,
          outbox.subscribeThreadOutbox,
          (changed) => followUps.pendingStore.subscribe(changed),
          uploads.engine.subscribe,
          preferences.subscribePreferences,
        ],
        listener,
      ),
  };
}

export type ChatFacts = ReturnType<ReturnType<typeof createChatFacts>["read"]>;
/** The facts of a chat the machine still has and this phone holds. */
export type OpenChat = ChatFacts & { readonly thread: Thread };
