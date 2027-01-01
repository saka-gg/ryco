import { isHostedHubMode } from "../../env";
import { usePaneEffect, usePaneFocusRef } from "./PaneFocus";
import {
  formatCliProxyPlan,
  isRateLimitSnapshotAvailable,
  rateLimitsObservedAt,
} from "@ryco/client-runtime/usage";
import type { ModelSelection, ServerProvider, ThreadId } from "@ryco/contracts";
import {
  MAX_THREAD_REFERENCES_PER_MESSAGE,
  ORCHESTRATION_WS_METHODS,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@ryco/contracts";
import { createModelSelection, normalizeModelSlug } from "@ryco/shared/model";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  clampCollapsedComposerCursor,
  type ComposerTrigger,
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  replaceTextRange,
} from "../../composer-logic";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { serializeComposerMentionPath } from "../../composerMentionSyntax";
import { extractThreadReferences, formatThreadMentionPath } from "../../composer-editor-mentions";
import {
  composerDraftImageDedupKey,
  encodeComposerAttachmentDataUrl,
  ensureProjectProviderCommands,
  latestClaudeCacheObservation,
  mergeProjectProviderCommands,
  projectProviderCommandsKey,
  projectProviderCommandsSupported,
  PROMPT_STASH_MAX_ENTRIES,
  buildPromptHistoryEntries,
  composerTargetKey,
  readProjectProviderCommands,
  resolveApprovalRedirect,
  stepPromptHistory,
  stripInlineTerminalContextPlaceholders,
  subscribeProjectProviderCommands,
  type PromptHistoryDirection,
  type PromptHistoryPosition,
  type PromptStashEntry,
} from "@ryco/client-runtime/state/composer";
import { readEnvironmentApi } from "../../environmentApi";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { webAttachmentCodec } from "../../platform/attachmentCodec";
import {
  composerFileUploadEngine,
  composerFileUploadPersistKey,
  deriveComposerFileUploadSendState,
  releaseUnusedComposerFileUploads,
  useComposerFileUploadRecords,
} from "../../composerFileUpload";
import { useComposerImagePreparationSendBlock } from "../../composerImagePreparation";
import { collectQueuedAttachmentIds } from "../../heldSends";
import {
  deriveComposerFooterActionLayoutKey,
  deriveComposerSendState,
  isComposerPrimaryActionDisabled,
  shouldBlurComposerOnSubmit,
} from "./ComposerSendPipeline";
import { ComposerFooter } from "./ComposerFooter";
import { ComposerToolsMenu } from "./ComposerToolsMenu";
import type { ContextWindowAccount } from "./ContextWindowMeter";
import {
  type ComposerImageAttachment,
  ensureComposerDraftAttachmentsRestored,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  useComposerThreadDraft,
  useEffectiveComposerModelState,
} from "../../composerDraftSelectors";
import {
  useComposerAttachmentMenus,
  useComposerSourceControlContextSelection,
} from "./ComposerAttachmentMenus";
import {
  type TerminalContextSelection,
  insertInlineTerminalContextPlaceholder,
  removeInlineTerminalContextPlaceholder,
} from "../../lib/terminalContext";
import {
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
} from "@ryco/client-runtime/state/composer/footerLayout";
import { type ComposerCommandKey, type ComposerPromptEditorHandle } from "../ComposerPromptEditor";
import { type ComposerCommandItem } from "./ComposerCommandMenu";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { useLiveThreadModelSelection } from "./liveThreadModelSelection";
import { ApprovalCard } from "./ApprovalCard";
import { ComposerPlanFollowUpBanner } from "./ComposerPlanFollowUpBanner";
import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";
import {
  getComposerProviderState,
  renderProviderTraitsChips,
  renderProviderTraitsMenuContent,
  renderProviderModelTuning,
  getProviderModelTuningSummary,
} from "./composerProviderState";
import { ComposerPromptShell } from "./ComposerPromptShell";
import type { ComposerFollowUps } from "./ComposerSendControls";
import "../composerDeck/composerLow.css";
import { ComposerShapeMotion } from "../composerDeck/ComposerShapeMotion";
import { readPromptSuggestionKey } from "./promptSuggestionKey";
import { armSendFlight } from "./sendFlight";
import { usePromptSuggestion } from "./usePromptSuggestion";
import { ComposerTaskChip } from "../tasks/ComposerTaskChip";
import {
  describeRunningFollowUp,
  followUpInvertShortcutLabel,
  modEnterSends,
  resolveComposerEnter,
  sendShortcutLabel,
} from "./composerFollowUp";
import { useSendShortcut } from "./useSendShortcut";
import {
  LazyComposerPendingUserInputPanel,
  LazyPhoneThreadDock,
} from "../shell/phone/lazyPhoneThreadSurfaces";
import { usePhoneThreadSurfaceReady } from "../shell/phone/usePhoneThreadSurfaceReady";
import { useLazyComponentReady } from "../../lib/preloadableLazy";
import { notifySurfaceLoadFailure } from "../ui/surfaceLoadFailure";
import { LazyComposerDeck, LazyComposerStashPicker } from "./chatViewLazySurfaces";
import { useAnswerTarget } from "../composerDeck/answerTarget";
import { useComposerImageAttachments } from "./useComposerImageAttachments";
import {
  captureWindowIntoComposer,
  registerWindowCaptureSink,
  type WindowCaptureSink,
} from "../../windowCapture";
import {
  ComposerMentionDropHint,
  THREAD_MENTION_DROP_ZONE_PROPS,
  threadMentionDropLabel,
  useComposerThreadMentionDrop,
  useComposerWorkspaceFileDrop,
} from "./ComposerMentionDrop";
import { workspaceFileDropLabel } from "../../workspaceFileDrag";
import { composerContextIntake } from "../../composerContextIntake";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { cn, randomUUID } from "~/lib/utils";
import { planFollowUpRefines, proposedPlanTitle } from "../../proposedPlan";
import {
  getAutoRuntimeModeUnavailableReason,
  getProviderInteractionModeToggle,
  getProviderSupportsAskMode,
} from "../../providerModels";
import {
  deriveProviderInstanceEntries,
  resolveProviderDriverKindForInstanceSelection,
  sortProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { type AppModelOption, getAppModelOptionsForInstance } from "../../modelSelection";
import { deriveContextWindowUsage } from "../../lib/contextWindow";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import {
  hydrateImagesFromPersistedWithFailures,
  persistComposerImageBytes,
} from "../../composerDraftPersistence";
import { usePromptStashStore } from "../../promptStashStore";
import { useUiStateStore } from "../../uiStateStore";
import { resolveShortcutCommand, shouldIgnoreGlobalNavigationShortcut } from "../../keybindings";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ComposerStashBadge } from "./ComposerStashBadge";
import { PendingContextHandoffChip, PendingForkHandoffChip } from "./PendingContextHandoffChip";
import { derivePendingComposerHandoff, derivePendingContextHandoff } from "./pendingContextHandoff";
import {
  extendReplacementRangeForTrailingSpace,
  formatStashImageNames,
  isBetweenComposerControls,
  isComposerEditorElement,
  isInsideComposerFloatingLayer,
  mergeStashedPrompt,
  revokeUnreferencedStashPreviewUrls,
  selectLiveThreadModelSelectionSupported,
  stashSnapshotKey,
  syncTerminalContextsByIds,
  terminalContextIdListsEqual,
} from "./ChatComposer.helpers";
import type {
  ChatComposerHandle,
  ChatComposerProps,
  ComposerSendOptions,
} from "./ChatComposer.types";
import { usePerfMark } from "../../perf/tabSwitchInstrumentation";
import { useSetPromptFromTraits } from "./useSetPromptFromTraits";
import { ComposerDictationControl } from "./ComposerDictationControl";
import { useComposerDictation } from "../../speech/useComposerDictation";

export type {
  ChatComposerHandle,
  ChatComposerProps,
  ComposerIntent,
  ComposerSendOptions,
} from "./ChatComposer.types";

// --------------------------------------------------------------------------
// Component
// --------------------------------------------------------------------------

const NO_APPROVALS: ChatComposerProps["pendingApprovals"] = [];
const NO_USER_INPUTS: ChatComposerProps["pendingUserInputs"] = [];
const followUpAction = (action: "queue" | "steer", steerRestarts: boolean) =>
  action === "queue"
    ? { label: "Queue", title: "Send this when the turn ends" }
    : {
        label: "Steer",
        title: steerRestarts
          ? "Stop the running turn and send this next"
          : "Send this into the running turn",
      };

export const ChatComposer = memo(
  forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(props, ref) {
    usePerfMark("ChatComposer");
    const {
      onComposerIntent,
      composerDraftTarget,
      environmentId,
      routeKind,
      routeThreadRef,
      draftId,
      activeThreadId,
      activeThreadSessionProviderInstanceId,
      activeThreadStarted,
      isServerThread,
      phase,
      isConnecting,
      isSendBusy,
      sendsQueueUntilReady = null,
      sendCannotWaitForUploads = false,
      mutationUnavailableReason = null,
      isPreparingWorktree,
      isWorktreeSetupRunning = false,
      environmentUnavailable,
      activePendingApproval: threadPendingApproval,
      pendingApprovals: threadPendingApprovals,
      pendingUserInputs: threadPendingUserInputs,
      activePendingProgress: threadPendingProgress,
      activePendingResolvedAnswers: threadPendingResolvedAnswers,
      activePendingIsResponding,
      activePendingDraftAnswers,
      activePendingQuestionIndex,
      respondingRequestIds,
      activeRuntimeSessionId,
      activeTurnId,
      approvalRedirectedTurnId,
      showPlanFollowUpPrompt,
      activeProposedPlan,
      runtimeMode,
      interactionMode,
      tokenMode,
      tokenSaving,
      lockedProvider,
      providerStatuses,
      activeThreadModelSelection,
      cliProxyHubsEnabled,
      activeThreadActivities,
      activeLatestTurn,
      compactNow,
      phoneThreadDock,
      resolvedTheme,
      settings,
      keybindings,
      terminalOpen,
      gitCwd,
      readPromptHistoryMessages,
      promptRef,
      composerImagesRef,
      composerTerminalContextsRef,
      composerFileReferencesRef,
      shouldAutoScrollRef,
      scheduleStickToBottom,
      followUpSurfaceAllowsSteer,
      getFollowUpSteerUnavailableReason,
      followUpSteerRestarts = false,
      onSend,
      onInterrupt,
      onImplementPlanInNewThread,
      onRespondToApproval,
      onSelectActivePendingUserInputOption,
      onAdvanceActivePendingUserInput,
      onPreviousActivePendingUserInputQuestion,
      onChangeActivePendingUserInputCustomAnswer,
      onProviderModelSelect,
      onCancelContextHandoff,
      toggleInteractionMode,
      handleRuntimeModeChange,
      handleInteractionModeChange,
      handleTokenModeChange,
      focusComposer,
      scheduleComposerFocus,
      setThreadError,
      onExpandImage,
    } = props;

    // ------------------------------------------------------------------
    // Store subscriptions (prompt / images / terminal contexts)
    // ------------------------------------------------------------------
    const paneFocusedRef = usePaneFocusRef();
    const composerDraft = useComposerThreadDraft(composerDraftTarget);
    const prompt = composerDraft.prompt;
    const composerImages = composerDraft.images;
    const composerTerminalContexts = composerDraft.terminalContexts;
    const composerFileReferences = composerDraft.fileReferences;
    const composerSourceControlContexts = composerDraft.sourceControlContexts;
    const nonPersistedComposerImageIds = composerDraft.nonPersistedImageIds;
    // The task an unsent task draft starts a chat for.
    const draftLocalTaskId = useComposerDraftStore((store) => {
      const draft = draftId ? store.getDraftSession(draftId) : null;
      return draft && !draft.promotedTo ? (draft.localTaskId ?? null) : null;
    });
    const taskChip = useMemo(
      () =>
        draftId && draftLocalTaskId ? (
          <ComposerTaskChip
            environmentId={environmentId}
            draftId={draftId}
            taskId={draftLocalTaskId}
          />
        ) : null,
      [draftId, draftLocalTaskId, environmentId],
    );

    const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
    const insertComposerDraftTerminalContext = useComposerDraftStore(
      (store) => store.insertTerminalContext,
    );
    const removeComposerDraftTerminalContext = useComposerDraftStore(
      (store) => store.removeTerminalContext,
    );
    const setComposerDraftTerminalContexts = useComposerDraftStore(
      (store) => store.setTerminalContexts,
    );
    const clearComposerDraftPersistedAttachments = useComposerDraftStore(
      (store) => store.clearPersistedAttachments,
    );
    const syncComposerDraftPersistedAttachments = useComposerDraftStore(
      (store) => store.syncPersistedAttachments,
    );
    const clearComposerDraftPromptAndImages = useComposerDraftStore(
      (store) => store.clearPromptAndImages,
    );
    const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
    const updateComposerDraftImage = useComposerDraftStore((store) => store.updateImage);
    const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
    const addSourceControlContextToDraft = useComposerDraftStore(
      (store) => store.addSourceControlContext,
    );
    const removeSourceControlContextFromDraft = useComposerDraftStore(
      (store) => store.removeSourceControlContext,
    );
    const removeFileReferenceFromDraft = useComposerDraftStore(
      (store) => store.removeFileReference,
    );
    const stashEntries = usePromptStashStore((store) => store.entries);
    const stashEntry = usePromptStashStore((store) => store.stashEntry);

    const finalizeStashEntryImages = usePromptStashStore((store) => store.finalizeEntryImages);

    // ------------------------------------------------------------------
    // Model state
    // ------------------------------------------------------------------
    // Instance-aware projection of the wire provider list. One entry per
    // configured instance (default built-in + any custom `providerInstances.*`),
    // sorted default-first per driver kind for a stable picker order.
    const providerInstanceEntries = useMemo<ReadonlyArray<ProviderInstanceEntry>>(
      () => sortProviderInstanceEntries(deriveProviderInstanceEntries(providerStatuses)),
      [providerStatuses],
    );
    const selectedProviderByThreadId = composerDraft.activeProvider ?? null;
    const threadProvider =
      activeThreadSessionProviderInstanceId ?? activeThreadModelSelection?.instanceId ?? null;
    const explicitSelectedInstanceId = selectedProviderByThreadId ?? threadProvider;

    const unlockedSelectedProvider =
      resolveProviderDriverKindForInstanceSelection(
        providerInstanceEntries,
        providerStatuses,
        explicitSelectedInstanceId,
      ) ?? ProviderDriverKind.make("codex");
    const selectedProvider: ProviderDriverKind = lockedProvider ?? unlockedSelectedProvider;
    const lockedContinuationGroupKey = useMemo((): string | null => {
      if (!lockedProvider) return null;
      const lockedInstanceId =
        activeThreadSessionProviderInstanceId ?? activeThreadModelSelection?.instanceId;
      if (!lockedInstanceId) return null;
      return (
        providerInstanceEntries.find((entry) => entry.instanceId === lockedInstanceId)
          ?.continuationGroupKey ?? null
      );
    }, [
      activeThreadModelSelection?.instanceId,
      activeThreadSessionProviderInstanceId,
      lockedProvider,
      providerInstanceEntries,
    ]);

    // Resolve which configured instance the composer is currently targeting.
    // Priority:
    //   1. The composer draft's `activeProvider` — the user's unsaved pick
    //      from the model picker (must win, otherwise the UI appears to
    //      ignore picker selections).
    //   2. Thread's persisted instance id (server-side saved selection).
    //   3. First enabled entry matching the current driver kind.
    //   4. First enabled entry overall / default instance for the kind.
    //
    const selectedInstanceId = useMemo<ProviderInstanceId>(() => {
      const candidates: Array<string | null | undefined> = lockedProvider
        ? [activeThreadModelSelection?.instanceId, activeThreadSessionProviderInstanceId]
        : [
            composerDraft.activeProvider,
            activeThreadSessionProviderInstanceId,
            activeThreadModelSelection?.instanceId,
          ];
      for (const candidate of candidates) {
        if (!candidate) continue;
        const match = providerInstanceEntries.find(
          (entry) => entry.instanceId === candidate && entry.enabled,
        );
        if (match) {
          // When locked to a specific driver kind, ignore persisted instance
          // ids from a different kind or continuation group.
          if (lockedProvider && match.driverKind !== lockedProvider) continue;
          if (
            lockedContinuationGroupKey &&
            match.continuationGroupKey !== lockedContinuationGroupKey
          ) {
            continue;
          }
          return match.instanceId;
        }
      }
      if (explicitSelectedInstanceId) {
        return ProviderInstanceId.make(explicitSelectedInstanceId);
      }
      const byKind = providerInstanceEntries.find(
        (entry) =>
          entry.enabled &&
          entry.driverKind === selectedProvider &&
          (!lockedContinuationGroupKey ||
            entry.continuationGroupKey === lockedContinuationGroupKey),
      );
      if (byKind) return byKind.instanceId;
      const anyEnabled = providerInstanceEntries.find((entry) => entry.enabled);
      return (
        anyEnabled?.instanceId ??
        providerInstanceEntries[0]?.instanceId ??
        activeThreadModelSelection?.instanceId ??
        ProviderInstanceId.make("codex")
      );
    }, [
      activeThreadSessionProviderInstanceId,
      activeThreadModelSelection?.instanceId,
      composerDraft.activeProvider,
      explicitSelectedInstanceId,
      lockedContinuationGroupKey,
      lockedProvider,
      providerInstanceEntries,
      selectedProvider,
    ]);

    const effectiveModelState = useEffectiveComposerModelState({
      threadRef: composerDraftTarget,
      providers: providerStatuses,
      selectedProvider,
      selectedInstanceId,
      threadModelSelection: activeThreadModelSelection,
      settings,
    });
    const composerModelOptions = effectiveModelState.modelOptions;
    const selectedModel =
      lockedProvider && activeThreadModelSelection?.instanceId === selectedInstanceId
        ? activeThreadModelSelection.model
        : effectiveModelState.selectedModel;

    // Resolve the active instance's snapshot by `instanceId` so a custom
    // instance gets its own slash commands, skills, and model list — not
    // the first snapshot for the same driver kind.
    const selectedProviderEntry = useMemo(
      () => providerInstanceEntries.find((entry) => entry.instanceId === selectedInstanceId),
      [providerInstanceEntries, selectedInstanceId],
    );
    const snapshotProviderStatus = selectedProviderEntry?.snapshot ?? null;
    // Project and local skills and slash commands of this directory, read on the first `/`
    // or `$` here (the snapshot was probed outside any project) and merged into its lists.
    const projectCommandsSupported = useEnvironmentServerConfigSelector(
      environmentId,
      projectProviderCommandsSupported,
    );
    const projectCommandsKey =
      gitCwd && selectedInstanceId
        ? projectProviderCommandsKey({ environmentId, instanceId: selectedInstanceId, cwd: gitCwd })
        : null;
    const projectCommands = useSyncExternalStore(subscribeProjectProviderCommands, () =>
      projectCommandsKey ? readProjectProviderCommands(projectCommandsKey) : undefined,
    );
    const selectedProviderStatus = useMemo(() => {
      if (!snapshotProviderStatus || !projectCommands) return snapshotProviderStatus;
      const merged = mergeProjectProviderCommands(snapshotProviderStatus, projectCommands);
      return merged.skills === snapshotProviderStatus.skills &&
        merged.slashCommands === snapshotProviderStatus.slashCommands
        ? snapshotProviderStatus
        : { ...snapshotProviderStatus, ...merged };
    }, [snapshotProviderStatus, projectCommands]);
    const selectedProviderModels = useMemo<ReadonlyArray<ServerProvider["models"][number]>>(
      () => selectedProviderEntry?.models ?? [],
      [selectedProviderEntry],
    );

    const composerProviderState = useMemo(
      () =>
        getComposerProviderState({
          provider: selectedProvider,
          model: selectedModel,
          models: selectedProviderModels,
          prompt,
          modelOptions: composerModelOptions?.[selectedInstanceId],
        }),
      [
        composerModelOptions,
        prompt,
        selectedInstanceId,
        selectedModel,
        selectedProvider,
        selectedProviderModels,
      ],
    );

    const selectedPromptEffort = composerProviderState.promptEffort;
    const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
    const alwaysUseBuildMode = useUiStateStore((state) => state.alwaysUseBuildMode);
    // Read unconditionally: behind a `&&` this hook would be skipped whenever
    // the Build-mode lock is off, so toggling the setting would change the
    // component's hook count mid-flight and tear down the tree.
    const presentationTier = usePresentationTier();
    // Off the frozen phone tier the deck above the message asks and is answered there. The
    // message stays a message, unless the reader aimed it at one of those.
    const asksInComposer = presentationTier === "phone";
    const answerThreadKey =
      asksInComposer || typeof composerDraftTarget === "string"
        ? null
        : scopedThreadKey(composerDraftTarget);
    const answerTarget = useAnswerTarget(answerThreadKey);
    const composerAnswers =
      answerTarget === null ? null : answerTarget.kind === "approval" ? "approval" : "text";
    const activePendingApproval = asksInComposer ? threadPendingApproval : null;
    const pendingApprovals =
      asksInComposer || answerTarget?.kind === "approval" ? threadPendingApprovals : NO_APPROVALS;
    const pendingUserInputs = asksInComposer ? threadPendingUserInputs : NO_USER_INPUTS;
    const activePendingProgress = asksInComposer ? threadPendingProgress : null;
    const activePendingResolvedAnswers = asksInComposer ? threadPendingResolvedAnswers : null;
    // The web phone tier is frozen (see AGENTS.md): the Build-mode lock only
    // applies to non-phone presentation tiers.
    const enforceBuildMode = alwaysUseBuildMode && presentationTier !== "phone";
    const composerProviderControls = useMemo(
      () => ({
        showInteractionModeToggle:
          !enforceBuildMode && getProviderInteractionModeToggle(providerStatuses, selectedProvider),
        askModeSupported: getProviderSupportsAskMode(providerStatuses, selectedProvider),
        // From this instance's own snapshot: a proxied instance's CLI may answer differently.
        autoModeUnavailableReason: getAutoRuntimeModeUnavailableReason(
          selectedProviderModels,
          selectedModel,
        ),
      }),
      [enforceBuildMode, providerStatuses, selectedModel, selectedProvider, selectedProviderModels],
    );
    const selectedModelSelection = useMemo<ModelSelection>(
      () =>
        createModelSelection(selectedInstanceId, selectedModel, selectedModelOptionsForDispatch),
      [selectedInstanceId, selectedModel, selectedModelOptionsForDispatch],
    );
    // A different model or option for the next send: what was warmed for the old one is stale.
    // By value, so a re-created but equal selection says nothing.
    const selectedModelSelectionKey = useMemo(
      () => JSON.stringify(selectedModelSelection),
      [selectedModelSelection],
    );
    const announcedModelSelectionKeyRef = useRef(selectedModelSelectionKey);
    useEffect(() => {
      if (announcedModelSelectionKeyRef.current === selectedModelSelectionKey) return;
      announcedModelSelectionKeyRef.current = selectedModelSelectionKey;
      onComposerIntent?.("settings");
    }, [onComposerIntent, selectedModelSelectionKey]);
    // A started chat's model, effort and speed follow the selection its node stores, live.
    const liveThreadModelSelectionSupported = useEnvironmentServerConfigSelector(
      environmentId,
      selectLiveThreadModelSelectionSupported,
    );
    useLiveThreadModelSelection({
      threadRef: routeKind === "server" && isServerThread ? routeThreadRef : null,
      enabled: liveThreadModelSelectionSupported,
      serverModelSelection: activeThreadModelSelection,
      composerModelSelection: selectedModelSelection,
    });
    const selectedModelForPicker = selectedModel;
    // Instance-keyed option list so the picker can show each configured
    // instance (built-in + custom) as a first-class sidebar entry. The
    // options are server-reported models plus that exact instance's
    // configured custom models. While a provider snapshot is unavailable,
    // keep the active slug visible so a transient catalog failure cannot
    // make the trigger appear to switch models.
    const modelOptionsByInstance = useMemo<
      ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>
    >(() => {
      const out = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>();
      for (const entry of providerInstanceEntries) {
        out.set(
          entry.instanceId,
          getAppModelOptionsForInstance(
            settings,
            entry,
            entry.instanceId === selectedInstanceId ? selectedModel : undefined,
          ),
        );
      }
      return out;
    }, [providerInstanceEntries, selectedInstanceId, selectedModel, settings]);
    const selectedModelForPickerWithCustomFallback = useMemo(() => {
      const currentOptions = modelOptionsByInstance.get(selectedInstanceId) ?? [];
      return currentOptions.some((option) => option.slug === selectedModelForPicker)
        ? selectedModelForPicker
        : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
    }, [modelOptionsByInstance, selectedInstanceId, selectedModelForPicker, selectedProvider]);

    // ------------------------------------------------------------------
    // Context window
    // ------------------------------------------------------------------
    const selectedContextWindow =
      composerProviderState.modelOptionsForDispatch?.find(
        (selection) => selection.id === "contextWindow",
      )?.value ?? null;
    // Drivers that report a per-model context limit (OpenCode, Copilot) fill the
    // meter's max before the user overrides it via the contextWindow
    // capability option or the provider sends a limit with usage.
    const selectedModelMaxContextTokens =
      selectedProviderStatus?.models.find((model) => model.slug === selectedModel)
        ?.maxContextTokens ?? null;
    const contextWindowUsage = useMemo(
      () =>
        deriveContextWindowUsage(
          activeThreadActivities ?? [],
          typeof selectedContextWindow === "string" ? selectedContextWindow : null,
          selectedModelMaxContextTokens,
        ),
      [activeThreadActivities, selectedContextWindow, selectedModelMaxContextTokens],
    );
    const contextWindowRateLimits = selectedProviderStatus?.rateLimits;
    const contextWindowAccount = useMemo<ContextWindowAccount | undefined>(
      () =>
        selectedProviderEntry
          ? {
              environmentId,
              instanceId: selectedProviderEntry.instanceId,
              displayName: selectedProviderEntry.displayName,
              label:
                selectedProviderEntry.snapshot.auth.label ??
                formatCliProxyPlan(selectedProviderEntry.snapshot.rateLimits?.planType),
              email: selectedProviderEntry.snapshot.auth.email,
              driver: selectedProviderEntry.driverKind,
              checkCliProxyRoute:
                cliProxyHubsEnabled &&
                (selectedProviderEntry.driverKind === "claudeAgent" ||
                  selectedProviderEntry.driverKind === "codex"),
            }
          : undefined,
      [cliProxyHubsEnabled, environmentId, selectedProviderEntry],
    );
    const claudeCacheObservation = useMemo(
      () =>
        selectedProvider === "claudeAgent"
          ? latestClaudeCacheObservation(activeThreadActivities ?? [])
          : null,
      [activeThreadActivities, selectedProvider],
    );

    // ------------------------------------------------------------------
    // Composer-local state
    // ------------------------------------------------------------------
    const [composerCursor, setComposerCursor] = useState(() =>
      collapseExpandedComposerCursor(prompt, prompt.length),
    );
    const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger | null>(() =>
      detectComposerTrigger(prompt, prompt.length),
    );
    const wantsProjectCommands =
      composerTrigger?.kind === "slash-command" || composerTrigger?.kind === "skill";
    useEffect(() => {
      if (!wantsProjectCommands || !gitCwd || !selectedInstanceId) return;
      ensureProjectProviderCommands({
        api: readEnvironmentApi(environmentId),
        supported: projectCommandsSupported,
        environmentId,
        instanceId: selectedInstanceId,
        cwd: gitCwd,
        // A new session may have just advertised the agent's own commands for this directory.
        runtimeSessionId: activeRuntimeSessionId,
      });
    }, [
      wantsProjectCommands,
      gitCwd,
      selectedInstanceId,
      environmentId,
      projectCommandsSupported,
      activeRuntimeSessionId,
    ]);
    const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
    // The ArrowUp recall the composer shows, and whose composer it was made in. Any edit ends it.
    const promptRecallRef = useRef<{
      readonly targetKey: string;
      readonly position: PromptHistoryPosition;
    } | null>(null);
    const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] = useState<string | null>(
      null,
    );
    const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
    const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);
    const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
    const [isComposerFocused, setIsComposerFocused] = useState(false);
    const [isReadingChat, setIsReadingChat] = useState(false);
    // Off the phone tier: the editor was focused, and focus has not left the composer since. Using
    // a control of the one line does not count, so its menus open without it growing under them.
    const [isWriting, setIsWriting] = useState(false);
    // A menu opened with the mouse while writing gives the keyboard back to the text, not its button.
    const resumesWritingRef = useRef(false);
    const [isStashPickerOpen, setIsStashPickerOpen] = useState(false);
    // The collapse-to-pill behavior follows the presentation tier (not the
    // old <640 px query), so 640-767 px viewports and coarse-pointer
    // landscape phones collapse consistently with the rest of the phone UI.
    const isMobileViewport = presentationTier === "phone";
    const composerSendShortcut = useSendShortcut();
    const isComposerCollapsedMobile = isMobileViewport && !isComposerFocused;
    const phoneThreadDockReady = usePhoneThreadSurfaceReady(
      LazyPhoneThreadDock,
      phoneThreadDock !== null,
    );
    const stashPickerReady = useLazyComponentReady(LazyComposerStashPicker, isStashPickerOpen, {
      onLoadError: (error, retry) => notifySurfaceLoadFailure("stash list", error, retry),
    });
    const deckReady = useLazyComponentReady(LazyComposerDeck, !isMobileViewport, {
      onLoadError: (error, retry) => notifySurfaceLoadFailure("composer deck", error, retry),
    });
    const pendingContextHandoff = useMemo(
      () =>
        derivePendingContextHandoff({
          threadStarted: activeThreadStarted,
          isPhoneTier: isMobileViewport,
          canonicalSelection: activeThreadModelSelection,
          targetSelection: selectedModelSelection,
          providerInstanceEntries,
          modelOptionsByInstance,
        }),
      [
        activeThreadModelSelection,
        activeThreadStarted,
        isMobileViewport,
        modelOptionsByInstance,
        providerInstanceEntries,
        selectedModelSelection,
      ],
    );
    // A fork owing its inherited conversation hands off with reason "fork" on
    // its next send, even after a model change (shared precedence).
    const pendingHandoff = useMemo(
      () =>
        derivePendingComposerHandoff({
          isPhoneTier: isMobileViewport,
          activities: activeThreadActivities,
          modelChange: pendingContextHandoff,
        }),
      [activeThreadActivities, isMobileViewport, pendingContextHandoff],
    );

    // ------------------------------------------------------------------
    // Refs
    // ------------------------------------------------------------------
    const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
    const composerFormRef = useRef<HTMLFormElement>(null);
    const composerSurfaceRef = useRef<HTMLDivElement>(null);
    const composerFormHeightRef = useRef(0);
    const composerSelectLockRef = useRef(false);
    const composerMenuOpenRef = useRef(false);
    const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
    const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
    const composerBlurFrameRef = useRef<number | null>(null);
    const inFlightStashKeysRef = useRef(new Set<string>());
    const stashSnapshotsRef = useRef(
      new Map<
        string,
        {
          key: string;
          images: ComposerImageAttachment[];
        }
      >(),
    );
    const stashCommandHandlerRef = useRef<() => void>(() => {});
    const sendAndNextThreadHandlerRef = useRef<() => boolean>(() => false);

    const releaseStashSnapshot = useCallback((id: string) => {
      const snapshot = stashSnapshotsRef.current.get(id);
      if (!snapshot) return;
      stashSnapshotsRef.current.delete(id);
      inFlightStashKeysRef.current.delete(snapshot.key);
      revokeUnreferencedStashPreviewUrls(snapshot.images);
    }, []);

    useEffect(
      () => () => {
        const snapshots = [...stashSnapshotsRef.current.values()];
        stashSnapshotsRef.current.clear();
        inFlightStashKeysRef.current.clear();
        for (const snapshot of snapshots) {
          revokeUnreferencedStashPreviewUrls(snapshot.images);
        }
      },
      [],
    );

    // ------------------------------------------------------------------
    // Derived: composer send state
    // ------------------------------------------------------------------
    const composerSendState = useMemo(
      () =>
        deriveComposerSendState({
          prompt,
          imageCount: composerImages.length,
          terminalContexts: composerTerminalContexts,
          fileReferences: composerFileReferences,
          sourceControlContexts: composerSourceControlContexts,
        }),
      [
        composerFileReferences,
        composerImages.length,
        composerSourceControlContexts,
        composerTerminalContexts,
        prompt,
      ],
    );

    // ------------------------------------------------------------------
    // File upload state (streamed attachments)
    // ------------------------------------------------------------------
    const fileUploadRecords = useComposerFileUploadRecords();
    // The image persist effect re-runs when what it writes changes, not on every progress tick.
    const fileUploadPersistKey = composerFileUploadPersistKey(composerImages, fileUploadRecords);
    // Recomputed on every upload-record change: the engine subscription in
    // useComposerFileUploadRecords re-renders the composer as uploads progress,
    // and passing that snapshot makes it a visible input of the compiled
    // memoization. Token expiry is re-checked with a fresh clock at send time.
    const composerFileUploadSendState = deriveComposerFileUploadSendState({
      attachments: composerImages,
      nowMs: Date.now(),
      records: fileUploadRecords,
    });
    // A plain send (a turn, a follow-up, a steer) is accepted while uploads run and goes out
    // once they finished. Answers, plan refinements and edits of the node's queued message
    // cannot wait, so they still hold Send back.
    const sendWaitsForUploads =
      composerFileUploadSendState.kind === "uploading" &&
      !sendCannotWaitForUploads &&
      pendingUserInputs.length === 0 &&
      !(showPlanFollowUpPrompt && activeProposedPlan !== null);
    const composerFileUploadSendBlock =
      composerFileUploadSendState.kind === "ready" || sendWaitsForUploads
        ? null
        : composerFileUploadSendState.reason;
    // An oversized image being shrunk is not in the draft yet: sent now, the message would go
    // without it and the image would land in the next draft.
    const composerImagePreparationSendBlock =
      useComposerImagePreparationSendBlock(composerDraftTarget);
    const composerSendBlockedReason =
      composerFileUploadSendBlock ?? composerImagePreparationSendBlock;
    const composerHasSendableContent =
      composerSendState.hasSendableContent && composerSendBlockedReason === null;

    // Upload completion flows back into the draft entry so dispatch, draft
    // persistence, and stash snapshots all read the token from the attachment.
    useEffect(() => {
      for (const image of composerImages) {
        if (image.type !== "file") continue;
        const status = fileUploadRecords.get(image.id)?.status;
        if (!status || status.kind !== "uploaded") continue;
        if (image.uploadToken === status.uploadToken && image.expiresAt === status.expiresAt) {
          continue;
        }
        updateComposerDraftImage(composerDraftTarget, image.id, (draftImage) => ({
          ...draftImage,
          uploadToken: status.uploadToken,
          expiresAt: status.expiresAt,
        }));
      }
    }, [composerDraftTarget, composerImages, fileUploadRecords, updateComposerDraftImage]);

    const previousUploadIdsRef = useRef<ReadonlySet<string>>(new Set());

    // Engine records are process-transient: drop the ones whose attachment
    // left the composer (removal, send clear, discard), except those still
    // referenced by a stash snapshot that may be restored this session.
    useEffect(() => {
      const liveIds = new Set(composerImages.map((image) => image.id));
      const stashedIds = new Set(
        [...stashSnapshotsRef.current.values()].flatMap((snapshot) =>
          snapshot.images.map((image) => image.id),
        ),
      );
      // A mounted composer may change threads while the previous draft keeps
      // uploading. Its records still belong to that draft, even while hidden.
      // A message sent while its uploads ran waits in its thread's queue with them.
      const retainedIds = new Set([...liveIds, ...stashedIds, ...collectQueuedAttachmentIds()]);
      for (const draft of Object.values(useComposerDraftStore.getState().draftsByThreadKey)) {
        for (const image of draft.images) retainedIds.add(image.id);
      }
      releaseUnusedComposerFileUploads(previousUploadIdsRef.current, retainedIds);
      previousUploadIdsRef.current = liveIds;
    }, [composerImages]);

    // ------------------------------------------------------------------
    // Derived: composer trigger / menu
    // ------------------------------------------------------------------
    const composerTriggerKind = composerTrigger?.kind ?? null;
    const {
      composerMenuItems,
      composerMenuOpen,
      composerMenuSearchKey,
      activeComposerMenuItem,
      isComposerMenuLoading,
      composerMenuEmptyState,
    } = useComposerAttachmentMenus({
      composerTrigger,
      agentControlEnabled: settings.agentControl.enabled,
      environmentId,
      gitCwd,
      selectedProvider,
      selectedProviderStatus,
      composerHighlightedItemId,
      composerHighlightedSearchKey,
    });

    // The editor's command-key handler reads the committed menu state. Syncing
    // it after commit (not during render) keeps the React Compiler able to
    // memoize this component; key events only arrive after the commit anyway.
    useLayoutEffect(() => {
      composerMenuOpenRef.current = composerMenuOpen;
      composerMenuItemsRef.current = composerMenuItems;
      activeComposerMenuItemRef.current = activeComposerMenuItem;
    }, [activeComposerMenuItem, composerMenuItems, composerMenuOpen]);

    const nonPersistedComposerImageIdSet = useMemo(
      () => new Set(nonPersistedComposerImageIds),
      [nonPersistedComposerImageIds],
    );

    const isComposerApprovalState = activePendingApproval !== null;
    // Desktop and tablet keep the composer usable while an approval waits: a send declines it
    // and redirects the turn. The frozen phone tier keeps its approval-only composer, and so
    // does a turn that also waits on a question (the editor would answer that one instead).
    const isComposerApprovalLocked =
      isComposerApprovalState && (!followUpSurfaceAllowsSteer || pendingUserInputs.length > 0);
    const activePendingUserInput = pendingUserInputs[0] ?? null;
    const wantsQuestionPanel = pendingUserInputs.length > 0;
    const questionPanelReady = usePhoneThreadSurfaceReady(
      LazyComposerPendingUserInputPanel,
      wantsQuestionPanel,
    );
    const showsQuestionPanel = wantsQuestionPanel && questionPanelReady;
    const hasComposerHeader =
      isComposerApprovalState ||
      showsQuestionPanel ||
      (isMobileViewport && showPlanFollowUpPrompt && activeProposedPlan !== null);
    // Presentation flag only: the collapsed editor is the same always-mounted
    // editor, so this decides whether the compact send affordance renders
    // beside it — nothing is swapped in or out.
    const showCollapsedMobileSendAction =
      isComposerCollapsedMobile && !isComposerApprovalLocked && pendingUserInputs.length === 0;
    // A disabled editor is not editable, so it cannot receive the activating
    // tap at all. The collapsed surface needs an explicit expand path in that
    // state (see the surface onClick below).
    const isComposerEditorDisabled =
      isComposerApprovalLocked ||
      // Hosted text editing is local while cached conversations reconnect.
      // The independent primary-action and dispatch gates still require fresh authority.
      (!isHostedHubMode() &&
        (isConnecting || (environmentUnavailable !== null && activePendingProgress === null)));

    // The provider's predicted next prompt, offered only where the default placeholder would show:
    // never over a question, an approval, plan feedback or a reconnecting machine. Tab fills it,
    // Escape dismisses it.
    const { suggestion: promptSuggestion, dismiss: dismissPromptSuggestion } = usePromptSuggestion({
      environmentId,
      threadId: activeThreadId,
      activities: activeThreadActivities,
      latestTurn: activeLatestTurn,
    });
    const offeredPromptSuggestion =
      promptSuggestion !== null &&
      phase !== "running" &&
      !isSendBusy &&
      !isConnecting &&
      !isMobileViewport &&
      !isComposerApprovalState &&
      pendingUserInputs.length === 0 &&
      !(showPlanFollowUpPrompt && activeProposedPlan !== null) &&
      environmentUnavailable === null &&
      composerTerminalContexts.length === 0
        ? promptSuggestion.text
        : null;

    const composerFooterHasWideActions = showPlanFollowUpPrompt || activePendingProgress !== null;
    // Refine or Implement: reference chips (file lines, page elements) refine
    // the plan as typed text does.
    // The send reads the same prompt, inline terminal placeholders stripped.
    const planFollowUpHasRefinement = planFollowUpRefines({
      draftText: composerSendState.trimmedPrompt,
      fileReferenceCount: composerFileReferences.length,
    });
    const composerFooterActionLayoutKey = useMemo(
      () =>
        deriveComposerFooterActionLayoutKey({
          pendingProgress: activePendingProgress,
          pendingIsResponding: activePendingIsResponding,
          phase,
          showPlanFollowUpPrompt,
          promptHasText: planFollowUpHasRefinement,
          hasSendableContent: composerHasSendableContent,
          isSendBusy,
          isConnecting,
          isPreparingWorktree,
        }),
      [
        activePendingIsResponding,
        activePendingProgress,
        composerHasSendableContent,
        isConnecting,
        isPreparingWorktree,
        isSendBusy,
        phase,
        planFollowUpHasRefinement,
        showPlanFollowUpPrompt,
      ],
    );

    // ------------------------------------------------------------------
    // Provider traits UI
    // ------------------------------------------------------------------
    const setPromptFromTraits = useSetPromptFromTraits({
      promptRef,
      composerDraftTarget,
      setComposerDraftPrompt,
      setComposerCursor,
      setComposerTrigger,
      scheduleComposerFocus,
    });

    // The same read-only mutation capability the footer consumes. Traits are
    // draft-local, so an ungated chip is an inconsistent gate rather than a
    // privilege escape — but leaving it live beside a disabled model pill and a
    // disabled policy control is exactly the retrofit this step exists to avoid.
    const traitsMutationCapability = useHostedRpcCapability(
      ORCHESTRATION_WS_METHODS.dispatchCommand,
      environmentId,
    );
    const traitsDisabled = !traitsMutationCapability.allowed;
    const traitsDisabledReason = traitsDisabled
      ? (mutationUnavailableReason ?? traitsMutationCapability.reason)
      : null;

    const providerTraitsInput = {
      hideAgent: enforceBuildMode,
      provider: selectedProvider,
      instanceId: selectedInstanceId,
      ...(routeKind === "server" ? { threadRef: routeThreadRef } : {}),
      ...(routeKind === "draft" && draftId ? { draftId } : {}),
      model: selectedModel,
      models: selectedProviderModels,
      modelOptions: composerModelOptions?.[selectedInstanceId],
      prompt,
      onPromptChange: setPromptFromTraits,
      disabled: traitsDisabled,
      disabledReason: traitsDisabledReason,
    };
    const providerTraitsMenuContent = renderProviderTraitsMenuContent(providerTraitsInput);
    const providerExtraTraitsMenuContent = renderProviderTraitsMenuContent({
      ...providerTraitsInput,
      omitTuning: true,
    });
    const providerTraitsChips = renderProviderTraitsChips(providerTraitsInput);
    const providerModelTuning = renderProviderModelTuning(providerTraitsInput);
    const providerModelTuningSummary = getProviderModelTuningSummary({
      provider: selectedProvider,
      model: selectedModel,
      models: selectedProviderModels,
      modelOptions: composerModelOptions?.[selectedInstanceId],
      prompt,
      activities: activeThreadActivities,
      instanceId: selectedInstanceId,
    });
    const pendingPrimaryAction = useMemo(
      () =>
        activePendingProgress
          ? {
              questionIndex: activePendingProgress.questionIndex,
              isLastQuestion: activePendingProgress.isLastQuestion,
              canAdvance: activePendingProgress.canAdvance,
              isResponding: activePendingIsResponding,
              isComplete: Boolean(activePendingResolvedAnswers),
            }
          : null,
      [activePendingIsResponding, activePendingProgress, activePendingResolvedAnswers],
    );
    const collapsedComposerPrimaryActionDisabled = isComposerPrimaryActionDisabled({
      phase,
      isSendBusy,
      isConnecting,
      hasSendableContent: composerHasSendableContent,
    });
    const collapsedComposerPrimaryActionLabel = "Send message";
    const showMobilePendingAnswerActions =
      isMobileViewport && !isComposerCollapsedMobile && pendingPrimaryAction !== null;

    // ------------------------------------------------------------------
    // Prompt helpers
    // ------------------------------------------------------------------
    const setPrompt = useCallback(
      (nextPrompt: string) => {
        setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      },
      [composerDraftTarget, setComposerDraftPrompt],
    );

    const removeComposerTerminalContextFromDraft = useCallback(
      (contextId: string) => {
        const contextIndex = composerTerminalContexts.findIndex(
          (context) => context.id === contextId,
        );
        if (contextIndex < 0) return;
        const removal = removeInlineTerminalContextPlaceholder(promptRef.current, contextIndex);
        promptRef.current = removal.prompt;
        setPrompt(removal.prompt);
        removeComposerDraftTerminalContext(composerDraftTarget, contextId);
        const nextCursor = collapseExpandedComposerCursor(removal.prompt, removal.cursor);
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(removal.prompt, removal.cursor));
      },
      [
        composerDraftTarget,
        composerTerminalContexts,
        promptRef,
        removeComposerDraftTerminalContext,
        setPrompt,
      ],
    );

    // ------------------------------------------------------------------
    // Sync refs back to parent
    // ------------------------------------------------------------------
    useEffect(() => {
      promptRef.current = prompt;
      setComposerCursor((existing) => clampCollapsedComposerCursor(prompt, existing));
    }, [prompt, promptRef]);

    useEffect(() => {
      composerImagesRef.current = composerImages;
    }, [composerImages, composerImagesRef]);

    useEffect(() => {
      composerTerminalContextsRef.current = composerTerminalContexts;
    }, [composerTerminalContexts, composerTerminalContextsRef]);

    useEffect(() => {
      composerFileReferencesRef.current = composerFileReferences;
    }, [composerFileReferences, composerFileReferencesRef]);

    // ------------------------------------------------------------------
    // Composer menu highlight sync
    // ------------------------------------------------------------------
    useEffect(() => {
      if (!composerMenuOpen) {
        setComposerHighlightedItemId(null);
        setComposerHighlightedSearchKey(null);
        return;
      }
      const nextActiveItemId = resolveComposerMenuActiveItemId({
        items: composerMenuItems,
        highlightedItemId: composerHighlightedItemId,
        currentSearchKey: composerMenuSearchKey,
        highlightedSearchKey: composerHighlightedSearchKey,
      });
      setComposerHighlightedItemId((existing) =>
        existing === nextActiveItemId ? existing : nextActiveItemId,
      );
      setComposerHighlightedSearchKey((existing) =>
        existing === composerMenuSearchKey ? existing : composerMenuSearchKey,
      );
    }, [
      composerHighlightedItemId,
      composerHighlightedSearchKey,
      composerMenuItems,
      composerMenuOpen,
      composerMenuSearchKey,
    ]);

    const lastSyncedPendingInputRef = useRef<{
      requestId: string | null;
      questionId: string | null;
    } | null>(null);

    useEffect(() => {
      const nextCustomAnswer = activePendingProgress?.customAnswer;
      if (typeof nextCustomAnswer !== "string") {
        lastSyncedPendingInputRef.current = null;
        return;
      }

      const nextRequestId = activePendingUserInput?.requestId ?? null;
      const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
      const questionChanged =
        lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
        lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
      const textChangedExternally = promptRef.current !== nextCustomAnswer;

      lastSyncedPendingInputRef.current = {
        requestId: nextRequestId,
        questionId: nextQuestionId,
      };

      if (!questionChanged && !textChangedExternally) {
        return;
      }

      promptRef.current = nextCustomAnswer;
      const nextCursor = collapseExpandedComposerCursor(nextCustomAnswer, nextCustomAnswer.length);
      setComposerCursor(nextCursor);
      setComposerTrigger(
        detectComposerTrigger(
          nextCustomAnswer,
          expandCollapsedComposerCursor(nextCustomAnswer, nextCursor),
        ),
      );
      setComposerHighlightedItemId(null);
    }, [
      activePendingProgress?.customAnswer,
      activePendingProgress?.activeQuestion?.id,
      activePendingUserInput?.requestId,
      promptRef,
    ]);

    // ------------------------------------------------------------------
    // Reset compositor state on thread/draft change
    // ------------------------------------------------------------------
    useEffect(() => {
      setComposerHighlightedItemId(null);
      setComposerCursor(
        collapseExpandedComposerCursor(promptRef.current, promptRef.current.length),
      );
      setComposerTrigger(detectComposerTrigger(promptRef.current, promptRef.current.length));
      // A picker opened on the previous thread would pick for this one (the
      // stash picker closes on a target change below).
      setIsComposerModelPickerOpen(false);
    }, [draftId, activeThreadId, promptRef]);

    // ------------------------------------------------------------------
    // Footer compact layout observation
    // ------------------------------------------------------------------
    useLayoutEffect(() => {
      const composerForm = composerFormRef.current;
      if (!composerForm) return;
      const measureComposerFormWidth = () => composerForm.clientWidth;
      const measureFooterCompactness = () => {
        const composerFormWidth = measureComposerFormWidth();
        const footerCompact = shouldUseCompactComposerFooter(composerFormWidth, {
          hasWideActions: composerFooterHasWideActions,
        });
        const primaryActionsCompact =
          footerCompact &&
          shouldUseCompactComposerPrimaryActions(composerFormWidth, {
            hasWideActions: composerFooterHasWideActions,
          });
        return {
          primaryActionsCompact,
          footerCompact,
        };
      };

      composerFormHeightRef.current = composerForm.getBoundingClientRect().height;
      const initialCompactness = measureFooterCompactness();
      setIsComposerPrimaryActionsCompact(initialCompactness.primaryActionsCompact);
      setIsComposerFooterCompact(initialCompactness.footerCompact);
      if (typeof ResizeObserver === "undefined") return;

      const observer = new ResizeObserver((entries) => {
        const [entry] = entries;
        if (!entry) return;
        const nextCompactness = measureFooterCompactness();
        setIsComposerPrimaryActionsCompact((previous) =>
          previous === nextCompactness.primaryActionsCompact
            ? previous
            : nextCompactness.primaryActionsCompact,
        );
        setIsComposerFooterCompact((previous) =>
          previous === nextCompactness.footerCompact ? previous : nextCompactness.footerCompact,
        );
        const nextHeight = entry.contentRect.height;
        const previousHeight = composerFormHeightRef.current;
        composerFormHeightRef.current = nextHeight;
        if (previousHeight > 0 && Math.abs(nextHeight - previousHeight) < 0.5) return;
        if (!shouldAutoScrollRef.current) return;
        scheduleStickToBottom();
      });

      observer.observe(composerForm);
      return () => {
        observer.disconnect();
      };
    }, [
      activeThreadId,
      composerFooterActionLayoutKey,
      composerFooterHasWideActions,
      scheduleStickToBottom,
      shouldAutoScrollRef,
    ]);

    // Attachments restored from a saved draft load their bytes off the boot
    // path; showing them is the moment they are needed.
    const hasPendingComposerImageBytes = composerImages.some((image) => image.bytesPending);
    useEffect(() => {
      if (hasPendingComposerImageBytes) void ensureComposerDraftAttachmentsRestored();
    }, [hasPendingComposerImageBytes]);

    // ------------------------------------------------------------------
    // Image persist effect
    // ------------------------------------------------------------------
    useEffect(() => {
      let cancelled = false;
      void (async () => {
        if (composerImages.length === 0) {
          clearComposerDraftPersistedAttachments(composerDraftTarget);
          return;
        }
        const getPersistedAttachmentsForThread = () =>
          getComposerDraft(composerDraftTarget)?.persistedAttachments ?? [];
        try {
          const currentPersistedAttachments = getPersistedAttachmentsForThread();
          const existingPersistedById = new Map(
            currentPersistedAttachments.map((attachment) => [attachment.id, attachment]),
          );
          const stagedAttachmentById = new Map<string, PersistedComposerImageAttachment>();
          await Promise.all(
            composerImages.map(async (image) => {
              // Streamed file attachments persist token metadata only; the
              // bytes stay out of localStorage by design.
              if (image.type === "file") {
                const status = composerFileUploadEngine.get(image.id)?.status;
                if (status?.kind === "uploaded") {
                  stagedAttachmentById.set(image.id, {
                    type: "file",
                    id: image.id,
                    name: image.name,
                    mimeType: image.mimeType,
                    sizeBytes: image.sizeBytes,
                    uploadToken: status.uploadToken,
                    expiresAt: status.expiresAt,
                  });
                  return;
                }
                if (status) {
                  stagedAttachmentById.set(image.id, {
                    type: "file",
                    id: image.id,
                    name: image.name,
                    mimeType: image.mimeType,
                    sizeBytes: image.sizeBytes,
                    uploadState: "needsReattach",
                  });
                  return;
                }
              }
              // Still loading after a reload: its persisted record already stands.
              if (image.file === null) {
                const existingPersisted = existingPersistedById.get(image.id);
                if (existingPersisted) stagedAttachmentById.set(image.id, existingPersisted);
                return;
              }
              // Bytes go to IndexedDB, keeping the draft entry small.
              const local = await persistComposerImageBytes({ ...image, file: image.file });
              if (local) {
                stagedAttachmentById.set(image.id, local);
                return;
              }
              try {
                // Encode from the neutral union via the AttachmentCodec so the
                // persisted dataUrl is produced through the same attachment path
                // as the send pipeline.
                const dataUrl = encodeComposerAttachmentDataUrl(
                  await webAttachmentCodec.encode(image),
                );
                stagedAttachmentById.set(image.id, {
                  type: image.type,
                  id: image.id,
                  name: image.name,
                  mimeType: image.mimeType,
                  sizeBytes: image.sizeBytes,
                  dataUrl,
                });
              } catch {
                const existingPersisted = existingPersistedById.get(image.id);
                if (existingPersisted) {
                  stagedAttachmentById.set(image.id, existingPersisted);
                }
              }
            }),
          );
          const serialized = Array.from(stagedAttachmentById.values());
          if (cancelled) return;
          syncComposerDraftPersistedAttachments(composerDraftTarget, serialized);
        } catch {
          const currentImageIds = new Set(composerImages.map((image) => image.id));
          const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
          const fallbackPersistedIds = fallbackPersistedAttachments
            .map((attachment) => attachment.id)
            .filter((id) => currentImageIds.has(id));
          const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
          const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
            fallbackPersistedIdSet.has(attachment.id),
          );
          if (cancelled) return;
          syncComposerDraftPersistedAttachments(composerDraftTarget, fallbackAttachments);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [
      composerDraftTarget,
      clearComposerDraftPersistedAttachments,
      composerImages,
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new upload persist key re-reads the engine's records
      fileUploadPersistKey,
      getComposerDraft,
      syncComposerDraftPersistedAttachments,
    ]);

    // ------------------------------------------------------------------
    // Callbacks: prompt change
    // ------------------------------------------------------------------
    const onPromptChange = useCallback(
      (
        nextPrompt: string,
        nextCursor: number,
        expandedCursor: number,
        cursorAdjacentToMention: boolean,
        terminalContextIds: string[],
      ) => {
        const activePendingQuestion = activePendingProgress?.activeQuestion;
        if (activePendingQuestion && pendingUserInputs.length > 0) {
          setComposerCursor(nextCursor);
          setComposerTrigger(
            cursorAdjacentToMention ? null : detectComposerTrigger(nextPrompt, expandedCursor),
          );
          onChangeActivePendingUserInputCustomAnswer(
            activePendingQuestion.id,
            nextPrompt,
            nextCursor,
            expandedCursor,
            cursorAdjacentToMention,
          );
          return;
        }
        if (nextPrompt.length > 0) {
          onComposerIntent?.(promptRef.current.length === 0 ? "type" : "edit");
        } else if (promptRef.current.length > 0) {
          onComposerIntent?.("clear");
        }
        promptRef.current = nextPrompt;
        setPrompt(nextPrompt);
        // Any edit ends prompt recall, even one undone by hand: the text then equals the
        // recall again, but ArrowDown has to move the caret, not clear the composer.
        if (promptRecallRef.current?.position.recalled !== nextPrompt) {
          promptRecallRef.current = null;
        }
        if (!terminalContextIdListsEqual(composerTerminalContexts, terminalContextIds)) {
          setComposerDraftTerminalContexts(
            composerDraftTarget,
            syncTerminalContextsByIds(composerTerminalContexts, terminalContextIds),
          );
        }
        setComposerCursor(nextCursor);
        setComposerTrigger(
          cursorAdjacentToMention ? null : detectComposerTrigger(nextPrompt, expandedCursor),
        );
      },
      [
        activePendingProgress?.activeQuestion,
        pendingUserInputs.length,
        onChangeActivePendingUserInputCustomAnswer,
        promptRef,
        setPrompt,
        composerDraftTarget,
        composerTerminalContexts,
        setComposerDraftTerminalContexts,
        onComposerIntent,
      ],
    );

    // ------------------------------------------------------------------
    // Callbacks: prompt replacement / menu
    // ------------------------------------------------------------------
    const applyPromptReplacement = useCallback(
      (
        rangeStart: number,
        rangeEnd: number,
        replacement: string,
        options?: { expectedText?: string; focusEditorAfterReplace?: boolean },
      ): boolean => {
        const currentText = promptRef.current;
        const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
        const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
        if (
          options?.expectedText !== undefined &&
          currentText.slice(safeStart, safeEnd) !== options.expectedText
        ) {
          return false;
        }
        const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
        const nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
        const nextExpandedCursor = expandCollapsedComposerCursor(next.text, nextCursor);
        promptRef.current = next.text;
        const activePendingQuestion = activePendingProgress?.activeQuestion;
        if (activePendingQuestion && activePendingUserInput) {
          onChangeActivePendingUserInputCustomAnswer(
            activePendingQuestion.id,
            next.text,
            nextCursor,
            nextExpandedCursor,
            false,
          );
        } else {
          setPrompt(next.text);
        }
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(next.text, nextExpandedCursor));
        if (options?.focusEditorAfterReplace !== false) {
          window.requestAnimationFrame(() => {
            paneFocusedRef.current && composerEditorRef.current?.focusAt(nextCursor);
          });
        }
        return true;
      },
      [
        activePendingProgress?.activeQuestion,
        activePendingUserInput,
        onChangeActivePendingUserInputCustomAnswer,
        paneFocusedRef,
        promptRef,
        setPrompt,
      ],
    );

    const readComposerSnapshot = useCallback((): {
      value: string;
      cursor: number;
      expandedCursor: number;
      terminalContextIds: string[];
    } => {
      const editorSnapshot = composerEditorRef.current?.readSnapshot();
      if (editorSnapshot) {
        return editorSnapshot;
      }
      return {
        value: promptRef.current,
        cursor: composerCursor,
        expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
        terminalContextIds: composerTerminalContexts.map((context) => context.id),
      };
    }, [composerCursor, composerTerminalContexts, promptRef]);

    const resolveActiveComposerTrigger = useCallback((): {
      snapshot: { value: string; cursor: number; expandedCursor: number };
      trigger: ComposerTrigger | null;
    } => {
      const snapshot = readComposerSnapshot();
      return {
        snapshot,
        trigger: detectComposerTrigger(snapshot.value, snapshot.expandedCursor),
      };
    }, [readComposerSnapshot]);

    // ------------------------------------------------------------------
    // Dictation: speech lands at the caret through the same replacement path as menus
    // ------------------------------------------------------------------
    const applyDictationDraft = useCallback(
      (draft: { readonly text: string; readonly cursor: number }) => {
        if (
          !applyPromptReplacement(0, promptRef.current.length, draft.text, {
            focusEditorAfterReplace: false,
          })
        ) {
          return;
        }
        const nextCursor = collapseExpandedComposerCursor(draft.text, draft.cursor);
        setComposerCursor(nextCursor);
        setComposerTrigger(detectComposerTrigger(draft.text, draft.cursor));
        window.requestAnimationFrame(() => {
          paneFocusedRef.current && composerEditorRef.current?.focusAt(nextCursor);
        });
      },
      [applyPromptReplacement, paneFocusedRef, promptRef],
    );
    const readDictationDraft = useCallback(() => {
      const snapshot = readComposerSnapshot();
      return { text: snapshot.value, start: snapshot.expandedCursor, end: snapshot.expandedCursor };
    }, [readComposerSnapshot]);
    const dictation = useComposerDictation({
      environmentId,
      readDraft: readDictationDraft,
      writeDraft: applyDictationDraft,
    });

    // ------------------------------------------------------------------
    // Callbacks: source-control context picker
    // ------------------------------------------------------------------
    const { handleSelectIssue, handleSelectChangeRequest } =
      useComposerSourceControlContextSelection({
        environmentId,
        gitCwd,
        composerDraftTarget,
        addSourceControlContext: addSourceControlContextToDraft,
      });

    const onSelectComposerItem = useCallback(
      (item: ComposerCommandItem) => {
        if (composerSelectLockRef.current) return;
        composerSelectLockRef.current = true;
        window.requestAnimationFrame(() => {
          composerSelectLockRef.current = false;
        });
        const { snapshot, trigger } = resolveActiveComposerTrigger();
        if (!trigger) return;
        if (item.type === "path") {
          const replacement = `@${serializeComposerMentionPath(item.path)} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "slash-command") {
          if (item.draftText !== undefined) {
            const applied = applyPromptReplacement(
              trigger.rangeStart,
              trigger.rangeEnd,
              item.draftText,
              { expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd) },
            );
            if (applied) setComposerHighlightedItemId(null);
            return;
          }
          if (item.command === "model") {
            const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
              focusEditorAfterReplace: false,
            });
            if (applied) {
              setComposerHighlightedItemId(null);
              setIsComposerModelPickerOpen(true);
            }
            return;
          }
          if (
            item.command === "computer-use" ||
            item.command === "goal" ||
            item.command === "btw"
          ) {
            const replacement = `/${item.command} `;
            const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
              snapshot.value,
              trigger.rangeEnd,
              replacement,
            );
            const applied = applyPromptReplacement(
              trigger.rangeStart,
              replacementRangeEnd,
              replacement,
              { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
            );
            if (applied) setComposerHighlightedItemId(null);
            return;
          }
          void handleInteractionModeChange(item.command === "plan" ? "plan" : "default");
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "provider-slash-command") {
          const replacement = `/${item.command.name} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "skill") {
          const replacement = `$${item.skill.name} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            { expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd) },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.type === "source-control-issue") {
          // Delete the `#...` text range from the composer
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          // Fetch detail and attach chip (event-driven, non-blocking)
          void handleSelectIssue(item.summary);
          return;
        }
        if (item.type === "source-control-pr") {
          // Delete the `#...` text range from the composer
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
            expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          });
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          // Fetch detail and attach chip (event-driven, non-blocking)
          void handleSelectChangeRequest(item.summary);
          return;
        }
      },
      [
        applyPromptReplacement,
        handleInteractionModeChange,
        handleSelectIssue,
        handleSelectChangeRequest,
        resolveActiveComposerTrigger,
      ],
    );

    const onComposerMenuItemHighlighted = useCallback(
      (itemId: string | null) => {
        setComposerHighlightedItemId(itemId);
        setComposerHighlightedSearchKey(composerMenuSearchKey);
      },
      [composerMenuSearchKey],
    );

    const nudgeComposerMenuHighlight = useCallback(
      (key: "ArrowDown" | "ArrowUp") => {
        if (composerMenuItems.length === 0) return;
        const highlightedIndex = composerMenuItems.findIndex(
          (item) => item.id === composerHighlightedItemId,
        );
        const normalizedIndex =
          highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
        const offset = key === "ArrowDown" ? 1 : -1;
        const nextIndex =
          (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
        const nextItem = composerMenuItems[nextIndex];
        setComposerHighlightedItemId(nextItem?.id ?? null);
      },
      [composerHighlightedItemId, composerMenuItems],
    );

    const blurMobileComposerAfterSend = useCallback(() => {
      if (!isMobileViewport) return;
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        activeElement.blur();
      }
      setIsComposerFocused(false);
    }, [isMobileViewport]);

    const shouldBlurMobileComposerOnSubmit = useCallback(
      () =>
        shouldBlurComposerOnSubmit({
          isMobileViewport,
          isSendBusy,
          isConnecting,
          phase,
          pendingProgress: activePendingProgress,
          hasResolvedAnswers: Boolean(activePendingResolvedAnswers),
          showPlanFollowUpPrompt,
          hasSendableContent: composerHasSendableContent,
        }),
      [
        activePendingProgress,
        activePendingResolvedAnswers,
        composerHasSendableContent,
        isConnecting,
        isMobileViewport,
        isSendBusy,
        phase,
        showPlanFollowUpPrompt,
      ],
    );

    const submitComposer = useCallback(
      (event?: { preventDefault: () => void }, options?: ComposerSendOptions) => {
        if (!isMobileViewport) {
          armSendFlight(
            composerSurfaceRef.current?.querySelector("[data-testid='composer-editor']") ?? null,
          );
        }
        onSend(event, options);
        if (shouldBlurMobileComposerOnSubmit()) {
          blurMobileComposerAfterSend();
        }
      },
      [blurMobileComposerAfterSend, isMobileViewport, onSend, shouldBlurMobileComposerOnSubmit],
    );

    // ------------------------------------------------------------------
    // Prompt recall (ArrowUp / ArrowDown)
    // ------------------------------------------------------------------
    const promptRecallTargetKey = composerTargetKey(composerDraftTarget);

    const navigatePromptHistory = (
      direction: PromptHistoryDirection,
      event: KeyboardEvent,
    ): boolean => {
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) {
        return false;
      }
      // A waiting approval or question owns the composer's keys, as does an answer to one.
      if (
        activePendingApproval !== null ||
        pendingUserInputs.length > 0 ||
        composerAnswers !== null
      ) {
        return false;
      }
      // Attachments and contexts make the composer not empty: a recalled prompt would be sent
      // with them, which is never what ArrowUp meant.
      if (
        composerImagesRef.current.length > 0 ||
        composerTerminalContextsRef.current.length > 0 ||
        composerFileReferencesRef.current.length > 0 ||
        composerSourceControlContexts.length > 0
      ) {
        return false;
      }
      // The composer outlives thread switches; a recall belongs to the one it was made in.
      const recall = promptRecallRef.current;
      const position = recall?.targetKey === promptRecallTargetKey ? recall.position : null;
      // A typed draft never steps: skip the layout read and the entries for it.
      if (position === null && promptRef.current.length > 0) return false;
      const editor = composerEditorRef.current;
      if (!editor?.isCaretOnVisualEdge(direction === "backward" ? "start" : "end")) return false;
      const step = stepPromptHistory({
        direction,
        entries: buildPromptHistoryEntries(readPromptHistoryMessages()),
        position,
        currentPrompt: promptRef.current,
      });
      if (!step) return false;
      promptRecallRef.current = step.position
        ? { targetKey: promptRecallTargetKey, position: step.position }
        : null;
      if (promptRef.current.length === 0 && step.prompt.length > 0) onComposerIntent?.("type");
      promptRef.current = step.prompt;
      setComposerDraftPrompt(composerDraftTarget, step.prompt);
      setComposerCursor(collapseExpandedComposerCursor(step.prompt, step.prompt.length));
      setComposerTrigger(null);
      setComposerHighlightedItemId(null);
      return true;
    };

    // ------------------------------------------------------------------
    // Callbacks: command key
    // ------------------------------------------------------------------
    const onComposerCommandKey = (key: ComposerCommandKey, event: KeyboardEvent) => {
      if (key === "Tab" && event.shiftKey) {
        toggleInteractionMode();
        return true;
      }
      const { trigger } = resolveActiveComposerTrigger();
      const menuIsActive = composerMenuOpenRef.current || trigger !== null;
      const suggestionKey = readPromptSuggestionKey({
        key,
        event,
        suggestion: offeredPromptSuggestion,
        promptEmpty: promptRef.current.length === 0,
        menuIsActive,
      });
      if (suggestionKey === "dismiss") {
        dismissPromptSuggestion();
        return true;
      }
      if (suggestionKey === "accept" && offeredPromptSuggestion !== null) {
        // Filled like a typed draft, so whatever reacts to typing (approval redirects, intents)
        // sees it.
        onComposerIntent?.("type");
        return applyPromptReplacement(0, 0, offeredPromptSuggestion);
      }
      if (key === "Escape") {
        // The deck takes it once no menu is open: an answer aimed at it, then what it shows.
        if (isMobileViewport || event.defaultPrevented || !composerMenuOpenRef.current)
          return false;
        setComposerTrigger(null);
        return true;
      }
      if (menuIsActive) {
        const currentItems = composerMenuItemsRef.current;
        const selectedItem = activeComposerMenuItemRef.current ?? currentItems[0];
        if (key === "ArrowDown" && currentItems.length > 0) {
          nudgeComposerMenuHighlight("ArrowDown");
          return true;
        }
        if (key === "ArrowUp" && currentItems.length > 0) {
          nudgeComposerMenuHighlight("ArrowUp");
          return true;
        }
        if ((key === "Enter" || key === "Tab") && selectedItem) {
          onSelectComposerItem(selectedItem);
          return true;
        }
      }
      if (key === "Enter") {
        // The Send shortcut setting decides whether Enter sends or adds a line, and which
        // shortcut does the opposite of the follow-up setting while a turn runs; when no turn
        // runs that flag is ignored.
        const send = resolveComposerEnter({
          event,
          sendShortcut: composerSendShortcut,
          prompt: composerEditorRef.current?.readSnapshot().value ?? promptRef.current,
        });
        if (send === null) return false;
        submitComposer(undefined, { invertFollowUp: send.invertFollowUp });
        return true;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        return navigatePromptHistory(key === "ArrowUp" ? "backward" : "forward", event);
      }
      return false;
    };

    // `composer.sendAndNextThread`: in an idle thread the node already has, send, then open the
    // next thread of the sidebar's list. Returns false to leave the key to the composer, where it
    // keeps its own meaning: while a turn runs (Mod+Enter queues or steers), in a draft, with a
    // menu open, and in the frozen phone tier.
    const sendAndNextThread = (): boolean => {
      if (isMobileViewport || phase === "running" || routeKind !== "server" || !isServerThread) {
        return false;
      }
      if (composerMenuOpenRef.current || resolveActiveComposerTrigger().trigger !== null) {
        return false;
      }
      submitComposer(undefined, { advanceToNextThread: true });
      return true;
    };
    // The window shortcut listener below calls the latest committed handler.
    useLayoutEffect(() => {
      sendAndNextThreadHandlerRef.current = sendAndNextThread;
    });

    // Slash input never steers, so it never redirects either.
    const promptIsSlashCommand = prompt.trimStart().startsWith("/");
    const runningFollowUp = useMemo(() => {
      if (phase !== "running") return null;
      const steerUnavailableReason = getFollowUpSteerUnavailableReason({
        modelSelection: selectedModelSelection,
        runtimeMode,
        interactionMode,
        tokenMode,
      });
      return describeRunningFollowUp({
        followUpBehavior: settings.followUpBehavior,
        steerUnavailableReason,
        surfaceAllowsSteer: followUpSurfaceAllowsSteer,
        // The same decision the send makes, from the same inputs.
        approvalRedirect: resolveApprovalRedirect({
          approvals: pendingApprovals,
          runtimeSessionId: activeRuntimeSessionId,
          activeTurnId,
          respondingRequestIds,
          steerAllowed: followUpSurfaceAllowsSteer && steerUnavailableReason === null,
          isSlashCommand: promptIsSlashCommand,
          questionPending: pendingUserInputs.length > 0,
          redirectedTurnId: approvalRedirectedTurnId,
        }).kind,
      });
    }, [
      activeRuntimeSessionId,
      activeTurnId,
      approvalRedirectedTurnId,
      followUpSurfaceAllowsSteer,
      getFollowUpSteerUnavailableReason,
      interactionMode,
      pendingApprovals,
      pendingUserInputs.length,
      phase,
      promptIsSlashCommand,
      respondingRequestIds,
      runtimeMode,
      selectedModelSelection,
      settings.followUpBehavior,
      tokenMode,
    ]);
    const composerFollowUps: ComposerFollowUps | null =
      runningFollowUp === null
        ? null
        : {
            primary: {
              ...followUpAction(runningFollowUp.effective, followUpSteerRestarts),
              shortcut: sendShortcutLabel(composerSendShortcut, prompt),
            },
            alternate: runningFollowUp.alternate
              ? {
                  ...followUpAction(runningFollowUp.alternate, followUpSteerRestarts),
                  shortcut: followUpInvertShortcutLabel(composerSendShortcut),
                }
              : null,
            onAlternate: () => submitComposer(undefined, { invertFollowUp: true }),
          };
    // Sending now declines the waiting approvals and steers the message into the turn.
    const sendRedirectsApproval = runningFollowUp?.redirectsApproval === true;
    // Declining cannot be undone, so a redirect waits for its uploads before it is offered.
    const redirectWaitsForUploads =
      sendRedirectsApproval && composerFileUploadSendState.kind === "uploading";
    const primarySendBlockedReason = redirectWaitsForUploads
      ? composerFileUploadSendState.reason
      : composerSendBlockedReason;
    const primaryCaption =
      sendsQueueUntilReady ?? (sendWaitsForUploads ? "Sends when the uploads finish" : null);

    // ------------------------------------------------------------------
    // Callbacks: images / file attachments / drag / paste
    // ------------------------------------------------------------------
    const {
      isDragOverComposer,
      addComposerAttachments,
      removeComposerImage,
      retryComposerFileUpload,
      onComposerPaste,
      onComposerPasteText,
      onComposerDragEnter,
      onComposerDragOver,
      onComposerDragLeave,
      onComposerDrop,
    } = useComposerImageAttachments({
      composerDraftTarget,
      environmentId,
      activeThreadId,
      draftId,
      routeThreadRef,
      runtimeMode,
      selectedProvider,
      gitCwd,
      answersQuestion: pendingUserInputs.length > 0 || composerAnswers === "text",
      composerImagesRef,
      editorRef: composerEditorRef,
      setThreadError,
      focusComposer,
    });

    // A mention dropped on the composer goes in at the caret, with a space on
    // each side where the text has none.
    const insertMentionAtCaret = useCallback(
      (token: string) => {
        const text = promptRef.current;
        const snapshot = composerEditorRef.current?.readSnapshot();
        const at = Math.min(snapshot?.expandedCursor ?? text.length, text.length);
        const before = text[at - 1];
        const after = text[at];
        applyPromptReplacement(
          at,
          at,
          `${before && !/\s/.test(before) ? " " : ""}${token}${after && /\s/.test(after) ? "" : " "}`,
        );
      },
      [applyPromptReplacement, promptRef],
    );

    // Window captures (macOS desktop) enter this draft through the same
    // attachment path. The focused pane's composer takes shortcut captures; the
    // picker in this composer's attachment menu captures into this one.
    const windowCaptureAttachRef = useRef<WindowCaptureSink["attach"]>(async () => "unavailable");
    // A layout effect, like the sink registration below and declared before
    // it: a sink for a new draft never reaches the previous draft's attach.
    useLayoutEffect(() => {
      windowCaptureAttachRef.current = async ({ attachmentId, file }) => {
        if (!activeThreadId) return "unavailable";
        const attached = await addComposerAttachments([file], { attachmentIds: [attachmentId] });
        return attached.includes(attachmentId) ? "attached" : "rejected";
      };
    }, [activeThreadId, addComposerAttachments]);
    // Registered while focused even when it cannot take attachments, so a
    // shortcut capture waits for this chat instead of reaching another pane's.
    // The sink changes once it can, and registering again delivers it.
    const canAttachWindowCapture = activeThreadId !== null;
    const windowCaptureSink = useMemo<WindowCaptureSink>(
      () => ({
        target: composerDraftTarget,
        available: canAttachWindowCapture,
        attach: (input) => windowCaptureAttachRef.current(input),
        focus: focusComposer,
      }),
      [canAttachWindowCapture, composerDraftTarget, focusComposer],
    );
    usePaneEffect(() => registerWindowCaptureSink(windowCaptureSink), [windowCaptureSink]);
    // Offered only while this composer can take attachments.
    const canCaptureWindow =
      canAttachWindowCapture &&
      typeof window !== "undefined" &&
      window.desktopBridge?.windowCapture !== undefined;
    const handleCaptureWindow = useCallback(
      (windowId: number) => {
        void captureWindowIntoComposer(windowId, windowCaptureSink);
      },
      [windowCaptureSink],
    );

    // A thread dropped on the composer becomes an `@thread:` mention at the
    // caret; the server hands the agent an excerpt of it with the message.
    const insertThreadMention = useCallback(
      (threadId: ThreadId) => {
        const text = promptRef.current;
        const mentioned = extractThreadReferences(text);
        if (mentioned.includes(threadId)) {
          toastManager.add({ type: "info", title: "That thread is already mentioned" });
          return;
        }
        if (mentioned.length >= MAX_THREAD_REFERENCES_PER_MESSAGE) {
          toastManager.add({
            type: "info",
            title: `A message can mention up to ${MAX_THREAD_REFERENCES_PER_MESSAGE} threads`,
          });
          return;
        }
        insertMentionAtCaret(`@${formatThreadMentionPath(threadId)}`);
      },
      [insertMentionAtCaret, promptRef],
    );
    const threadMentionDrop = useComposerThreadMentionDrop({
      environmentId,
      threadId: activeThreadId,
      disabled: isComposerEditorDisabled,
      onMention: insertThreadMention,
    });
    // A file dragged from the Files tree becomes an `@path` mention at the
    // caret: the agent reads the whole file on its node, where an excerpt
    // copied into the prompt would be bounded and could go stale.
    const insertWorkspaceFileMention = useCallback(
      (path: string) => insertMentionAtCaret(`@${serializeComposerMentionPath(path)}`),
      [insertMentionAtCaret],
    );
    const workspaceFileDrop = useComposerWorkspaceFileDrop({
      environmentId,
      workspaceRoot: gitCwd,
      disabled: isComposerEditorDisabled || pendingUserInputs.length > 0,
      onMention: insertWorkspaceFileMention,
    });
    const isMentionDragOver =
      threadMentionDrop.verdict?.kind === "mention" ||
      workspaceFileDrop.verdict?.kind === "mention";

    const handleRemoveSourceControlContext = useCallback(
      (id: string) => {
        removeSourceControlContextFromDraft(composerDraftTarget, id);
      },
      [composerDraftTarget, removeSourceControlContextFromDraft],
    );

    const handleRemoveFileReference = useCallback(
      (id: string) => {
        removeFileReferenceFromDraft(composerDraftTarget, id);
      },
      [composerDraftTarget, removeFileReferenceFromDraft],
    );

    // Lines from the Review and Files panels, and page elements picked in the
    // Browser panel, arrive through the composer context intake. The composer
    // registers once per thread it shows and refuses while it cannot take them,
    // so the panels' "Add to chat" does not flicker around every send; what it
    // may take is read when one arrives.
    const fileReferenceIntakeRef = useRef({
      target: composerDraftTarget,
      accepts: false,
      focus: scheduleComposerFocus,
    });
    useLayoutEffect(() => {
      fileReferenceIntakeRef.current = {
        target: composerDraftTarget,
        // A waiting question owns the composer, and its chips row is hidden.
        accepts: !isComposerEditorDisabled && pendingUserInputs.length === 0,
        focus: scheduleComposerFocus,
      };
    }, [
      composerDraftTarget,
      isComposerEditorDisabled,
      pendingUserInputs.length,
      scheduleComposerFocus,
    ]);
    useEffect(() => {
      if (activeThreadId === null) return;
      return composerContextIntake.register(
        scopeThreadRef(environmentId, activeThreadId),
        (item) => {
          const intake = fileReferenceIntakeRef.current;
          const reference =
            item.kind === "file-reference"
              ? item.reference
              : item.kind === "browser-element"
                ? item.element
                : null;
          if (reference === null || !intake.accepts) return "unavailable";
          const outcome = useComposerDraftStore.getState().addFileReference(intake.target, {
            ...reference,
            id: randomUUID(),
            createdAt: new Date().toISOString(),
          });
          if (outcome === "full") return "full";
          if (outcome !== "added" && outcome !== "updated") return "unavailable";
          intake.focus();
          return "added";
        },
      );
    }, [activeThreadId, environmentId]);

    // ------------------------------------------------------------------
    // Re-attach flow for interrupted streamed uploads
    // ------------------------------------------------------------------
    const reattachFileInputRef = useRef<HTMLInputElement>(null);
    const reattachingAttachmentIdRef = useRef<string | null>(null);
    const handleReattachFile = useCallback((imageId: string) => {
      reattachingAttachmentIdRef.current = imageId;
      reattachFileInputRef.current?.click();
    }, []);
    const handleReattachFileChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        const deadAttachmentId = reattachingAttachmentIdRef.current;
        reattachingAttachmentIdRef.current = null;
        if (!file) return;
        if (deadAttachmentId) {
          removeComposerImage(deadAttachmentId);
        }
        void addComposerAttachments([file]);
      },
      [addComposerAttachments, removeComposerImage],
    );

    // ------------------------------------------------------------------
    // Prompt stash
    // ------------------------------------------------------------------
    // A restore may wait behind a different window. Do not take its entry
    // if this pane unmounts, switches threads, or starts answering a question.
    const stashTargetKey =
      isMobileViewport || isComposerApprovalLocked || pendingUserInputs.length > 0
        ? null
        : promptRecallTargetKey;
    const stashTargetRef = useRef<string | null>(null);
    useLayoutEffect(() => {
      stashTargetRef.current = stashTargetKey;
      return () => {
        stashTargetRef.current = null;
      };
    }, [stashTargetKey]);

    const takeStashEntry = useCallback(
      async (id: string) => {
        try {
          return await usePromptStashStore
            .getState()
            .takeEntry(
              id,
              () => stashTargetKey !== null && stashTargetRef.current === stashTargetKey,
            );
        } catch {
          toastManager.add({
            type: "error",
            title: "Could not update the stash",
            description: "Browser storage is busy or unavailable. Try again.",
            data: { hideCopyButton: true },
          });
          return { entry: null, durable: false };
        }
      },
      [stashTargetKey],
    );

    const restoreStashEntry = useCallback(
      async (id: string, options?: { preferMemorySnapshot?: boolean }) => {
        // Take first: restore and delete are single-consumer operations even
        // if click and Enter arrive in the same frame.
        const { entry, durable } = await takeStashEntry(id);
        if (!entry) return;

        const memorySnapshot = stashSnapshotsRef.current.get(id);
        const useMemorySnapshot =
          memorySnapshot !== undefined &&
          (options?.preferMemorySnapshot === true || entry.pendingImageCount > 0);
        let imageCandidates: ComposerImageAttachment[];
        let hydrationUnreadableNames: string[] = [];
        if (useMemorySnapshot && memorySnapshot) {
          imageCandidates = memorySnapshot.images;
        } else {
          const hydrated = hydrateImagesFromPersistedWithFailures(entry.attachments);
          imageCandidates = hydrated.images;
          hydrationUnreadableNames = hydrated.unreadableImageNames;
        }

        const draft = getComposerDraft(composerDraftTarget);
        const currentImages = draft?.images ?? [];
        const existingIds = new Set(currentImages.map((image) => image.id));
        const existingDedupKeys = new Set(
          currentImages.map((image) => composerDraftImageDedupKey(image)),
        );
        const acceptedImages: ComposerImageAttachment[] = [];
        const duplicateImageNames: string[] = [];
        const attachmentLimitImageNames: string[] = [];
        for (const image of imageCandidates) {
          const dedupKey = composerDraftImageDedupKey(image);
          if (existingIds.has(image.id) || existingDedupKeys.has(dedupKey)) {
            duplicateImageNames.push(image.name);
            continue;
          }
          if (currentImages.length + acceptedImages.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
            attachmentLimitImageNames.push(image.name);
            continue;
          }
          acceptedImages.push(image);
          existingIds.add(image.id);
          existingDedupKeys.add(dedupKey);
        }

        const currentPrompt = draft?.prompt ?? "";
        const nextPrompt = mergeStashedPrompt(currentPrompt, entry.prompt);
        if (nextPrompt !== currentPrompt) setPrompt(nextPrompt);
        if (acceptedImages.length > 0) {
          addComposerDraftImages(composerDraftTarget, acceptedImages);
        }
        if (stashTargetRef.current === stashTargetKey) {
          if (nextPrompt !== currentPrompt) {
            promptRef.current = nextPrompt;
            const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
            setComposerCursor(nextCursor);
            setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
          }
          if (acceptedImages.length > 0) {
            composerImagesRef.current = [...currentImages, ...acceptedImages];
          }
          setIsStashPickerOpen(false);
          scheduleComposerFocus();
        }
        releaseStashSnapshot(id);

        if (!durable) {
          toastManager.add({
            type: "warning",
            title: "Restored stash may reappear after reload",
            description: "The prompt was restored, but browser storage could not save its removal.",
            data: { hideCopyButton: true },
          });
        }

        const imageWarnings: string[] = [];
        if (!useMemorySnapshot && entry.unreadableImageNames.length > 0) {
          imageWarnings.push(
            `Unreadable while saving: ${formatStashImageNames(entry.unreadableImageNames)}.`,
          );
        }
        if (!useMemorySnapshot && hydrationUnreadableNames.length > 0) {
          imageWarnings.push(
            `Unreadable while restoring: ${formatStashImageNames(hydrationUnreadableNames)}.`,
          );
        }
        if (!useMemorySnapshot && entry.droppedImageNames.length > 0) {
          imageWarnings.push(
            `Not saved because the stash image budget was full: ${formatStashImageNames(entry.droppedImageNames)}.`,
          );
        }
        if (!useMemorySnapshot && entry.pendingImageCount > 0) {
          imageWarnings.push(
            `${entry.pendingImageCount} image${entry.pendingImageCount === 1 ? " was" : "s were"} still saving and could not be restored.`,
          );
        }
        if (duplicateImageNames.length > 0) {
          imageWarnings.push(
            `Already attached and skipped: ${formatStashImageNames(duplicateImageNames)}.`,
          );
        }
        if (attachmentLimitImageNames.length > 0) {
          imageWarnings.push(
            `Not restored because this composer can hold ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} images: ${formatStashImageNames(attachmentLimitImageNames)}.`,
          );
        }
        if (imageWarnings.length > 0) {
          toastManager.add({
            type: "warning",
            title: "Some stashed images could not be restored",
            description: imageWarnings.join(" "),
            data: { hideCopyButton: true },
          });
        }
      },
      [
        addComposerDraftImages,
        composerDraftTarget,
        composerImagesRef,
        promptRef,
        releaseStashSnapshot,
        scheduleComposerFocus,
        setPrompt,
        getComposerDraft,
        stashTargetKey,
        takeStashEntry,
      ],
    );

    const deleteStashEntry = useCallback(
      async (id: string) => {
        const { entry, durable } = await takeStashEntry(id);
        if (!entry) return;
        releaseStashSnapshot(id);
        if (!durable) {
          toastManager.add({
            type: "warning",
            title: "Deleted stash may reappear after reload",
            description: "Browser storage could not save the deletion.",
            data: { hideCopyButton: true },
          });
        }
      },
      [releaseStashSnapshot, takeStashEntry],
    );

    const stashCurrentPrompt = useCallback(async () => {
      // The shortcut is still handled by the capture listener in these
      // states, preventing the browser Save dialog without mutating hidden or
      // pending-answer composer content.
      if (stashTargetKey === null) return;

      const originalPrompt = promptRef.current;
      const stashedPrompt = stripInlineTerminalContextPlaceholders(originalPrompt);
      const images = [...composerImagesRef.current];
      const promptForEntry = stashedPrompt.trim().length > 0 ? stashedPrompt : "";
      if (promptForEntry.length === 0 && images.length === 0) {
        setIsStashPickerOpen((open) => !open);
        return;
      }

      if (images.some((image) => image.bytesPending)) {
        // A saved draft's attachments are still loading; the stash needs their bytes.
        void ensureComposerDraftAttachmentsRestored();
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Attachments aren't ready",
            description: "They are still loading. Try again in a moment.",
            data: { hideCopyButton: true },
          }),
        );
        return;
      }

      const snapshotKey = stashSnapshotKey(composerDraftTarget, promptForEntry, images);
      if (inFlightStashKeysRef.current.has(snapshotKey)) {
        return;
      }
      inFlightStashKeysRef.current.add(snapshotKey);

      const entryId = randomUUID();
      const entry: PromptStashEntry = {
        id: entryId,
        createdAt: new Date().toISOString(),
        prompt: promptForEntry,
        attachments: [],
        droppedImageNames: [],
        unreadableImageNames: [],
        pendingImageCount: images.length,
      };
      const write = await stashEntry(entry).catch(() => null);
      if (!write?.written) {
        inFlightStashKeysRef.current.delete(snapshotKey);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not stash this prompt",
            description: "Browser storage rejected the stash. The composer was left unchanged.",
            data: { hideCopyButton: true },
          }),
        );
        return;
      }

      stashSnapshotsRef.current.set(entryId, { key: snapshotKey, images });
      if (write.evicted) {
        releaseStashSnapshot(write.evicted.id);
      }

      // Clear only the exact snapshot the shortcut captured. Typing, image
      // changes and navigation can all happen while the storage lock is held.
      const current = getComposerDraft(composerDraftTarget);
      const clearOriginal =
        stashTargetRef.current === stashTargetKey &&
        current?.prompt === originalPrompt &&
        current.images.length === images.length &&
        current.images.every((image, index) => image.id === images[index]?.id);
      if (clearOriginal) {
        clearComposerDraftPromptAndImages(composerDraftTarget);
        const clearedPrompt = getComposerDraft(composerDraftTarget)?.prompt ?? "";
        promptRef.current = clearedPrompt;
        composerImagesRef.current = [];
        const clearedCursor = collapseExpandedComposerCursor(clearedPrompt, clearedPrompt.length);
        setComposerCursor(clearedCursor);
        setComposerTrigger(null);
        setComposerHighlightedItemId(null);
        setIsStashPickerOpen(false);
      }

      toastManager.add({
        type: "success",
        title: "Prompt stashed",
        description:
          images.length > 0
            ? `Saving ${images.length} image${images.length === 1 ? "" : "s"} in the background.`
            : undefined,
        actionProps: {
          children: "Undo",
          // Undo a copy by deleting it. Only merge back a draft we cleared.
          onClick: () =>
            clearOriginal
              ? restoreStashEntry(entryId, { preferMemorySnapshot: true })
              : deleteStashEntry(entryId),
        },
        data: { hideCopyButton: true },
      });

      if (!write.durable) {
        toastManager.add({
          type: "warning",
          title: "Stashed prompt will not survive a reload",
          description:
            "Browser storage is unavailable, so this stash is kept in memory for this page session only.",
          data: { hideCopyButton: true },
        });
      }
      if (write.evicted) {
        toastManager.add({
          type: "warning",
          title: "Oldest stashed prompt discarded",
          description: `The stash holds ${PROMPT_STASH_MAX_ENTRIES} prompts; the oldest was removed.`,
          data: { hideCopyButton: true },
        });
      }

      if (images.length === 0) {
        releaseStashSnapshot(entryId);
        return;
      }
      void (async () => {
        const encodedImages = await Promise.all(
          images.map(async (image) => {
            if (image.type === "file") {
              const status = fileUploadRecords.get(image.id)?.status;
              if (status?.kind === "uploaded") {
                return {
                  attachment: {
                    type: "file",
                    id: image.id,
                    name: image.name,
                    mimeType: image.mimeType,
                    sizeBytes: image.sizeBytes,
                    uploadToken: status.uploadToken,
                    expiresAt: status.expiresAt,
                  } satisfies PersistedComposerImageAttachment,
                  unreadableName: null,
                };
              }
            }
            try {
              return {
                attachment: {
                  type: image.type,
                  id: image.id,
                  name: image.name,
                  mimeType: image.mimeType,
                  sizeBytes: image.sizeBytes,
                  dataUrl: encodeComposerAttachmentDataUrl(await webAttachmentCodec.encode(image)),
                } satisfies PersistedComposerImageAttachment,
                unreadableName: null,
              };
            } catch {
              return { attachment: null, unreadableName: image.name };
            }
          }),
        );
        const attachments = encodedImages.flatMap((result) =>
          result.attachment ? [result.attachment] : [],
        );
        const unreadableImageNames = encodedImages.flatMap((result) =>
          result.unreadableName ? [result.unreadableName] : [],
        );
        const finalized = await finalizeStashEntryImages(entryId, {
          attachments,
          droppedImageNames: [],
          unreadableImageNames,
        }).catch(() => null);
        if (!finalized?.attached) {
          if (!finalized?.written) {
            toastManager.add({
              type: "warning",
              title: "Stashed images were not saved",
              description:
                "The prompt is still stashed, but browser storage rejected its image data.",
              data: { hideCopyButton: true },
            });
          }
          return;
        }

        const finalizedEntry = usePromptStashStore
          .getState()
          .entries.find((candidate) => candidate.id === entryId);
        const imageWarnings: string[] = [];
        if (finalizedEntry?.unreadableImageNames.length) {
          imageWarnings.push(
            `Could not read: ${formatStashImageNames(finalizedEntry.unreadableImageNames)}.`,
          );
        }
        if (finalizedEntry?.droppedImageNames.length) {
          imageWarnings.push(
            `Over the stash image budget: ${formatStashImageNames(finalizedEntry.droppedImageNames)}.`,
          );
        }
        if (imageWarnings.length > 0) {
          toastManager.add({
            type: "warning",
            title: "Some images were not added to the stash",
            description: imageWarnings.join(" "),
            data: { hideCopyButton: true },
          });
        } else if (write.durable && !finalized.durable) {
          toastManager.add({
            type: "warning",
            title: "Stashed images will not survive a reload",
            description:
              "The prompt was saved, but browser storage rejected the later image update.",
            data: { hideCopyButton: true },
          });
        }
      })().finally(() => {
        releaseStashSnapshot(entryId);
      });
    }, [
      clearComposerDraftPromptAndImages,
      composerDraftTarget,
      composerImagesRef,
      fileUploadRecords,
      deleteStashEntry,
      finalizeStashEntryImages,
      getComposerDraft,
      stashTargetKey,
      promptRef,
      releaseStashSnapshot,
      restoreStashEntry,
      stashEntry,
    ]);

    // The window shortcut listener below stays registered across renders and
    // calls the latest committed handler.
    useLayoutEffect(() => {
      stashCommandHandlerRef.current = stashCurrentPrompt;
    }, [stashCurrentPrompt]);

    usePaneEffect(() => {
      const handler = (event: globalThis.KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) {
          return;
        }
        const isComposerTarget =
          composerFormRef.current !== null &&
          event.composedPath().includes(composerFormRef.current);
        const isDocumentRootTarget =
          event.target === window || event.target === document || event.target === document.body;
        if (
          !isComposerTarget &&
          !isDocumentRootTarget &&
          shouldIgnoreGlobalNavigationShortcut(event)
        ) {
          return;
        }
        const command = resolveShortcutCommand(event, keybindings, {
          context: {
            terminalFocus: isTerminalFocused(),
            terminalOpen,
            modelPickerOpen: isComposerModelPickerOpen,
            composerFocus: isComposerFocused,
            modEnterSends: modEnterSends(composerSendShortcut),
          },
        });
        // Captured at the window, so it runs before the editor's own Enter handling, which gets
        // the key whenever this declines it.
        if (command === "composer.sendAndNextThread") {
          if (!isComposerTarget || !sendAndNextThreadHandlerRef.current()) return;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (command !== "composer.stash") return;
        event.preventDefault();
        event.stopPropagation();
        stashCommandHandlerRef.current();
      };
      window.addEventListener("keydown", handler, true);
      return () => window.removeEventListener("keydown", handler, true);
    }, [
      composerSendShortcut,
      isComposerFocused,
      isComposerModelPickerOpen,
      keybindings,
      terminalOpen,
    ]);

    useEffect(() => {
      setIsStashPickerOpen(false);
    }, [composerDraftTarget, isMobileViewport]);

    const handleInterruptPrimaryAction = useCallback(() => {
      void onInterrupt();
    }, [onInterrupt]);
    const handleImplementPlanInNewThreadPrimaryAction = useCallback(() => {
      void onImplementPlanInNewThread();
    }, [onImplementPlanInNewThread]);
    const scheduleComposerCollapseCheck = useCallback(() => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      composerBlurFrameRef.current = window.requestAnimationFrame(() => {
        composerBlurFrameRef.current = null;
        const composerSurface = composerSurfaceRef.current;
        const activeElement = document.activeElement;
        if (activeElement instanceof Element && isInsideComposerFloatingLayer(activeElement)) {
          return;
        }
        // Focus that landed on a control the composer does not own — the
        // thread dock, the approval panel, the pending-input panel — is not
        // composer focus, even though those controls are descendants of the
        // surface. Without the exclusion, focusing the dock's workspace toggle
        // blurs the editor (the software keyboard leaves) while the composer
        // keeps its full expanded height, because nothing ever moves focus back
        // out of the surface. Controls that open a sheet self-correct, since
        // the portal takes focus outside the surface; the plain toggle does not.
        if (
          composerSurface &&
          activeElement instanceof Element &&
          composerSurface.contains(activeElement) &&
          activeElement.closest('[data-chat-composer-collapsed-controls="true"]') === null
        ) {
          return;
        }
        setIsComposerFocused(false);
        setIsWriting(false);
        onComposerIntent?.("blur");
      });
    }, [onComposerIntent]);

    useEffect(() => {
      return () => {
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
        }
      };
    }, []);

    // ------------------------------------------------------------------
    // One line or the open card
    // ------------------------------------------------------------------
    const restsInOneLine =
      !isMobileViewport &&
      activeThreadStarted &&
      (isReadingChat || !isWriting) &&
      !showPlanFollowUpPrompt &&
      !composerMenuOpen &&
      !isDragOverComposer &&
      threadMentionDrop.verdict === null &&
      workspaceFileDrop.verdict === null;
    // While it listens it keeps the shape it had.
    const [shapeBeforeDictation, setShapeBeforeDictation] = useState(restsInOneLine);
    if (!dictation.active && shapeBeforeDictation !== restsInOneLine) {
      setShapeBeforeDictation(restsInOneLine);
    }
    const isComposerCompact = dictation.active
      ? activeThreadStarted && shapeBeforeDictation
      : restsInOneLine;

    // ------------------------------------------------------------------
    // Imperative handle
    // ------------------------------------------------------------------
    useImperativeHandle(
      ref,
      () => ({
        collapseForReading: () => {
          if (
            !isMobileViewport &&
            !isInsideComposerFloatingLayer(document.activeElement ?? document.body)
          ) {
            setIsReadingChat(true);
          }
        },
        focusAtEnd: () => {
          setIsReadingChat(false);
          if (paneFocusedRef.current) composerEditorRef.current?.focusAtEnd();
        },
        focusIfOpen: () => {
          if (!isComposerCompact && paneFocusedRef.current) composerEditorRef.current?.focus();
        },
        focusAt: (cursor: number) => {
          setIsReadingChat(false);
          paneFocusedRef.current && composerEditorRef.current?.focusAt(cursor);
        },
        openModelPicker: () => {
          setIsComposerModelPickerOpen(true);
        },
        toggleModelPicker: () => {
          setIsComposerModelPickerOpen((open) => !open);
        },
        isModelPickerOpen: () => isComposerModelPickerOpen,
        readSnapshot: () => {
          return readComposerSnapshot();
        },
        resetCursorState: (options?: {
          cursor?: number;
          prompt?: string;
          detectTrigger?: boolean;
        }) => {
          const promptForState = options?.prompt ?? promptRef.current;
          const cursor = clampCollapsedComposerCursor(promptForState, options?.cursor ?? 0);
          setComposerHighlightedItemId(null);
          setComposerCursor(cursor);
          setComposerTrigger(
            options?.detectTrigger
              ? detectComposerTrigger(
                  promptForState,
                  expandCollapsedComposerCursor(promptForState, cursor),
                )
              : null,
          );
        },
        addTerminalContext: (selection: TerminalContextSelection) => {
          if (!activeThreadId) return;
          const snapshot = composerEditorRef.current?.readSnapshot() ?? {
            value: promptRef.current,
            cursor: composerCursor,
            expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
            terminalContextIds: composerTerminalContexts.map((context) => context.id),
          };
          const insertion = insertInlineTerminalContextPlaceholder(
            snapshot.value,
            snapshot.expandedCursor,
          );
          const nextCollapsedCursor = collapseExpandedComposerCursor(
            insertion.prompt,
            insertion.cursor,
          );
          const inserted = insertComposerDraftTerminalContext(
            composerDraftTarget,
            insertion.prompt,
            {
              id: randomUUID(),
              threadId: activeThreadId,
              createdAt: new Date().toISOString(),
              ...selection,
            },
            insertion.contextIndex,
          );
          if (!inserted) return;
          promptRef.current = insertion.prompt;
          setComposerCursor(nextCollapsedCursor);
          setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
          window.requestAnimationFrame(() => {
            paneFocusedRef.current && composerEditorRef.current?.focusAt(nextCollapsedCursor);
          });
        },
        insertTriggerAtCursor: (text: string) => {
          if (isMobileViewport) {
            setIsComposerFocused(true);
          }
          const snapshot = composerEditorRef.current?.readSnapshot() ?? {
            value: promptRef.current,
            cursor: composerCursor,
            expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
            terminalContextIds: composerTerminalContexts.map((context) => context.id),
          };
          const { text: nextPrompt, cursor: nextExpandedCursor } = replaceTextRange(
            snapshot.value,
            snapshot.expandedCursor,
            snapshot.expandedCursor,
            text,
          );
          const nextCollapsedCursor = collapseExpandedComposerCursor(
            nextPrompt,
            nextExpandedCursor,
          );
          promptRef.current = nextPrompt;
          setComposerDraftPrompt(composerDraftTarget, nextPrompt);
          setComposerCursor(nextCollapsedCursor);
          setComposerTrigger(detectComposerTrigger(nextPrompt, nextExpandedCursor));
          window.requestAnimationFrame(() => {
            paneFocusedRef.current && composerEditorRef.current?.focusAt(nextCollapsedCursor);
          });
        },
        getSendContext: () => ({
          prompt: promptRef.current,
          images: composerImagesRef.current,
          terminalContexts: composerTerminalContextsRef.current,
          fileReferences: composerFileReferencesRef.current,
          sourceControlContexts: composerSourceControlContexts,
          selectedPromptEffort,
          selectedModelOptionsForDispatch,
          selectedModelSelection,
          selectedProvider,
          selectedModel,
          selectedProviderModels,
        }),
      }),
      [
        activeThreadId,
        composerDraftTarget,
        composerCursor,
        composerSourceControlContexts,
        composerTerminalContexts,
        insertComposerDraftTerminalContext,
        isMobileViewport,
        promptRef,
        composerImagesRef,
        composerTerminalContextsRef,
        composerFileReferencesRef,
        isComposerCompact,
        isComposerModelPickerOpen,
        readComposerSnapshot,
        selectedModel,
        selectedModelOptionsForDispatch,
        selectedModelSelection,
        selectedPromptEffort,
        selectedProvider,
        selectedProviderModels,
        setComposerDraftPrompt,
      ],
    );

    // Memoized: the footer is, and a fresh element would re-render it on every keystroke.
    const toolsMenuThreadId = isServerThread ? activeThreadId : null;
    const toolsMenuDraftTarget = isServerThread ? null : composerDraftTarget;
    const toolsMenuDisabledReason = mutationUnavailableReason ?? traitsMutationCapability.reason;
    const composerToolsMenu = useMemo(
      () => (
        <ComposerToolsMenu
          environmentId={environmentId}
          threadId={toolsMenuThreadId}
          draftTarget={toolsMenuDraftTarget}
          driver={selectedProvider}
          running={phase === "running"}
          disabled={!traitsMutationCapability.allowed}
          disabledReason={toolsMenuDisabledReason}
        />
      ),
      [
        environmentId,
        toolsMenuThreadId,
        toolsMenuDraftTarget,
        selectedProvider,
        phase,
        traitsMutationCapability.allowed,
        toolsMenuDisabledReason,
      ],
    );

    // Render
    // ------------------------------------------------------------------
    return (
      <form
        ref={composerFormRef}
        onSubmit={submitComposer}
        className="relative mx-auto w-full min-w-0 max-w-(--chat-composer-max-width)"
        data-chat-composer-form="true"
      >
        <input
          ref={reattachFileInputRef}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={handleReattachFileChange}
        />
        {pendingHandoff ? (
          <div
            className={cn(
              "mb-2 flex min-w-0 items-center px-4 not-phone:justify-center",
              stashEntries.length > 0 && "pr-24 not-phone:pl-24",
            )}
          >
            {pendingHandoff.kind === "fork" ? (
              <PendingForkHandoffChip />
            ) : (
              <PendingContextHandoffChip
                source={pendingHandoff.source}
                target={pendingHandoff.target}
                onCancel={onCancelContextHandoff}
              />
            )}
          </div>
        ) : null}
        {!isMobileViewport ? (
          <>
            <ComposerStashBadge
              count={stashEntries.length}
              open={isStashPickerOpen}
              onToggle={() => setIsStashPickerOpen((open) => !open)}
            />
            {isStashPickerOpen && stashPickerReady ? (
              <LazyComposerStashPicker
                entries={stashEntries}
                onRestore={(id) => restoreStashEntry(id)}
                onDelete={deleteStashEntry}
                onClose={() => setIsStashPickerOpen(false)}
              />
            ) : null}
          </>
        ) : null}
        <div
          {...THREAD_MENTION_DROP_ZONE_PROPS}
          className={cn(
            "group relative rounded-3xl p-px transition-colors duration-200",
            !isMobileViewport && "composer-frame",
            composerProviderState.composerFrameClassName,
          )}
          onMouseDown={(event) => {
            const { target, currentTarget } = event;
            // A press in one of its menus arrives here too, through the React tree.
            if (isMobileViewport || !(target instanceof Element) || !currentTarget.contains(target))
              return;
            const button = target.closest("button");
            const writing =
              document.activeElement?.matches("[contenteditable]") === true &&
              composerSurfaceRef.current?.contains(document.activeElement) === true;
            resumesWritingRef.current =
              writing && !isComposerCompact && button?.hasAttribute("aria-haspopup") === true;
            // Pressing a control while writing leaves the cursor in the text: otherwise the card
            // would fold up, and move, under the press. So does a press between the controls.
            if (
              button
                ? writing
                : composerSurfaceRef.current?.contains(target) === true &&
                  isBetweenComposerControls(target)
            ) {
              event.preventDefault();
            }
          }}
          onDragEnter={onComposerDragEnter}
          onDragOver={(event) => {
            if (threadMentionDrop.onDragOver(event) || workspaceFileDrop.onDragOver(event)) return;
            onComposerDragOver(event);
          }}
          onDragLeave={(event) => {
            if (threadMentionDrop.onDragLeave(event) || workspaceFileDrop.onDragLeave(event)) {
              return;
            }
            onComposerDragLeave(event);
          }}
          onDrop={(event) => {
            if (threadMentionDrop.onDrop(event) || workspaceFileDrop.onDrop(event)) return;
            onComposerDrop(event);
          }}
        >
          {threadMentionDrop.verdict ? (
            <ComposerMentionDropHint
              refused={threadMentionDrop.verdict.kind === "refused"}
              label={threadMentionDropLabel(threadMentionDrop.verdict)}
            />
          ) : workspaceFileDrop.verdict ? (
            <ComposerMentionDropHint
              refused={workspaceFileDrop.verdict.kind === "refused"}
              label={workspaceFileDropLabel(workspaceFileDrop.verdict)}
            />
          ) : null}
          {!isMobileViewport && deckReady ? <LazyComposerDeck /> : null}
          <div
            ref={composerSurfaceRef}
            tabIndex={!isMobileViewport && isComposerEditorDisabled ? -1 : undefined}
            data-chat-composer-compact={!isMobileViewport ? String(isComposerCompact) : undefined}
            onPointerDownCapture={(event) => {
              const { target, currentTarget } = event;
              if (!(target instanceof Element) || !currentTarget.contains(target)) return;
              if (target.closest("button") === null) setIsReadingChat(false);
            }}
            onKeyDownCapture={(event) => {
              if (event.key === "Tab") resumesWritingRef.current = false;
              if (isComposerEditorElement(event.target)) setIsReadingChat(false);
            }}
            data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? "true" : "false"}
            className={cn(
              // A tonal plate with the dialogs' material: the same alpha and
              // frost, set by the Transparency preference (opaque at Solid). No
              // border, no rim, no shadow. The fill never changes on hover —
              // the pointer crosses this surface constantly and a hover tint
              // read as flicker — nor on focus; only a drag-over tints it,
              // because that one has to read as a drop target.
              "app-composer-surface border-0 outline-none",
              isMobileViewport
                ? "rounded-[max(0px,calc(var(--radius-3xl)-2px))] transition-[background-color,box-shadow] duration-(--app-motion-duration-pop) ease-(--app-motion-ease)"
                : "composer-low",
              isDragOverComposer || isMentionDragOver
                ? isMobileViewport
                  ? "bg-[color-mix(in_srgb,var(--accent)_38%,var(--app-composer-surface))] ring-1 ring-inset ring-primary/45"
                  : "composer-over"
                : null,
              environmentUnavailable ? "opacity-75" : null,
              composerProviderState.composerSurfaceClassName,
            )}
            onFocusCapture={(event) => {
              const activeElement = event.target;
              // Still required after the collapsed pills were removed: the
              // container also holds the approval actions, the pending
              // user-input panel, and the thread dock. Focusing one of those is
              // an answer to that panel or an action on the thread, not a
              // request to open the composer, so it must not expand the
              // composer under the user's finger — and, when the composer is
              // already expanded, must not cancel the pending collapse check
              // either, or the editor blurs (the software keyboard leaves)
              // while the composer keeps its full expanded height. Focus
              // reaching the editor itself is outside this container and does
              // expand. Unconditional on the collapsed state: the approval and
              // pending-input panels only carry the marker while collapsed, so
              // this widens nothing but the dock.
              if (
                activeElement instanceof HTMLElement &&
                activeElement.closest('[data-chat-composer-collapsed-controls="true"]')
              ) {
                return;
              }
              if (composerBlurFrameRef.current !== null) {
                window.cancelAnimationFrame(composerBlurFrameRef.current);
                composerBlurFrameRef.current = null;
              }
              setIsComposerFocused(true);
              if (
                isComposerEditorElement(activeElement) ||
                // Text that is switched off takes no focus: the card takes it instead, and the
                // keyboard opens the card from any of its controls.
                (isComposerEditorDisabled &&
                  (activeElement === event.currentTarget ||
                    activeElement.matches(":focus-visible")))
              ) {
                resumesWritingRef.current = false;
                setIsWriting(true);
                setIsReadingChat(false);
              } else if (
                resumesWritingRef.current &&
                event.currentTarget.contains(activeElement) &&
                activeElement.getAttribute("aria-expanded") !== "true"
              ) {
                resumesWritingRef.current = false;
                window.requestAnimationFrame(() => composerEditorRef.current?.focus());
              }
              onComposerIntent?.("focus");
            }}
            onBlurCapture={() => {
              scheduleComposerCollapseCheck();
            }}
            onClick={(event) => {
              if (!isMobileViewport) {
                // The whole card is the text field, between its controls too.
                if (
                  isComposerEditorDisabled &&
                  event.target instanceof Element &&
                  event.currentTarget.contains(event.target) &&
                  (isComposerEditorElement(event.target) || isBetweenComposerControls(event.target))
                ) {
                  event.currentTarget.focus();
                  return;
                }
                if (
                  !dictation.active &&
                  event.target instanceof Element &&
                  event.currentTarget.contains(event.target) &&
                  isBetweenComposerControls(event.target) &&
                  !(
                    isComposerEditorElement(document.activeElement) &&
                    event.currentTarget.contains(document.activeElement)
                  )
                ) {
                  composerEditorRef.current?.focus();
                }
                return;
              }
              // Normal case: the collapsed editor is the tap target and the
              // browser focuses it natively, which expands through
              // onFocusCapture. A disabled editor is `contenteditable="false"`
              // and cannot take focus, and the collapsed surface has no other
              // focusable node, so without this the composer would be an inert
              // line whenever the environment is connecting or unavailable.
              // Expanding here cannot reintroduce the deferred-focus defect: a
              // disabled editor raises no software keyboard either way.
              if (!isComposerCollapsedMobile || !isComposerEditorDisabled) {
                return;
              }
              const target = event.target;
              if (
                target instanceof HTMLElement &&
                target.closest('[data-chat-composer-collapsed-controls="true"]')
              ) {
                return;
              }
              setIsComposerFocused(true);
            }}
          >
            {isMobileViewport ? null : (
              <ComposerShapeMotion
                card={composerSurfaceRef}
                compact={isComposerCompact}
                scope={composerTargetKey(composerDraftTarget)}
              />
            )}
            {isMobileViewport && !isComposerCollapsedMobile ? (
              activePendingApproval ? (
                <div className="rounded-t-[max(0px,calc(var(--radius-3xl)-3px))] border-b border-border/65 bg-muted/20">
                  <ApprovalCard
                    environmentId={environmentId}
                    approval={activePendingApproval}
                    pendingCount={pendingApprovals.length}
                    isResponding={respondingRequestIds.includes(activePendingApproval.requestId)}
                    onRespondToApproval={onRespondToApproval}
                  />
                </div>
              ) : showsQuestionPanel ? (
                <div className="rounded-t-[max(0px,calc(var(--radius-3xl)-3px))] border-b border-border/65 bg-muted/20">
                  <LazyComposerPendingUserInputPanel
                    pendingUserInputs={pendingUserInputs}
                    respondingRequestIds={respondingRequestIds}
                    answers={activePendingDraftAnswers}
                    questionIndex={activePendingQuestionIndex}
                    onToggleOption={onSelectActivePendingUserInputOption}
                    onAdvance={onAdvanceActivePendingUserInput}
                  />
                </div>
              ) : showPlanFollowUpPrompt && activeProposedPlan ? (
                <div className="rounded-t-[max(0px,calc(var(--radius-3xl)-3px))] border-b border-border/65 bg-muted/20">
                  <ComposerPlanFollowUpBanner
                    key={activeProposedPlan.id}
                    planTitle={proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null}
                  />
                </div>
              ) : null
            ) : null}

            {isComposerCollapsedMobile && activePendingApproval ? (
              <div
                className="rounded-t-[max(0px,calc(var(--radius-3xl)-3px))] border-b border-border/65 bg-muted/20"
                data-chat-composer-collapsed-controls="true"
              >
                <ApprovalCard
                  environmentId={environmentId}
                  approval={activePendingApproval}
                  pendingCount={pendingApprovals.length}
                  isResponding={respondingRequestIds.includes(activePendingApproval.requestId)}
                  onRespondToApproval={onRespondToApproval}
                />
              </div>
            ) : isComposerCollapsedMobile && showsQuestionPanel ? (
              <div
                className="rounded-t-[max(0px,calc(var(--radius-3xl)-3px))] border-b border-border/65 bg-muted/20"
                data-chat-composer-collapsed-controls="true"
              >
                <LazyComposerPendingUserInputPanel
                  pendingUserInputs={pendingUserInputs}
                  respondingRequestIds={respondingRequestIds}
                  answers={activePendingDraftAnswers}
                  questionIndex={activePendingQuestionIndex}
                  onToggleOption={onSelectActivePendingUserInputOption}
                  onAdvance={onAdvanceActivePendingUserInput}
                />
                {activePendingProgress?.activeQuestion?.multiSelect ? (
                  <div className="px-3 pb-3 sm:px-4">
                    <div
                      data-chat-composer-mobile-pending-compact="true"
                      className="flex min-w-0 items-center justify-end gap-2 rounded-lg border border-border/55 bg-background/55 p-1.5"
                    >
                      <ComposerPrimaryActions
                        compact
                        pendingAction={pendingPrimaryAction}
                        isRunning={false}
                        showPlanFollowUpPrompt={false}
                        promptHasText={false}
                        isSendBusy={isSendBusy}
                        isConnecting={isConnecting}
                        isEnvironmentUnavailable={environmentUnavailable !== null}
                        isPreparingWorktree={false}
                        hasSendableContent={false}
                        mutationUnavailableReason={mutationUnavailableReason}
                        preserveComposerFocusOnPointerDown
                        onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                        onInterrupt={handleInterruptPrimaryAction}
                        onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* The thread dock: the workspace toggle and the thread-actions
                overflow that used to sit in the app bar's top-right corner,
                with the contextual strip between them. It renders here, below
                the approval and pending-input panels and above the prompt row,
                so an open panel grows the composer upward *past* the dock
                instead of carrying it out of the bottom third.

                It carries the collapsed-controls marker for the same reason
                the panels above it do: focusing or tapping a dock control is
                an action on the thread, not a request to open the composer,
                so it must neither expand the composer under the user's finger
                nor — since it is now a descendant of the composer surface —
                hold an expanded composer open after the editor has blurred.
                The dock is laid out in normal flow above the prompt row and
                never overlays the collapsed editor, so the editor still takes
                the activating tap natively. */}
            {phoneThreadDock && phoneThreadDockReady ? (
              <div className="px-3 pt-2 sm:px-4" data-chat-composer-collapsed-controls="true">
                <LazyPhoneThreadDock {...phoneThreadDock} />
              </div>
            ) : null}

            <ComposerPromptShell
              editorRef={composerEditorRef}
              historyScope={composerTargetKey(composerDraftTarget)}
              threadKey={
                typeof composerDraftTarget === "string"
                  ? null
                  : scopedThreadKey(composerDraftTarget)
              }
              environmentId={environmentId}
              isPhoneTier={isMobileViewport}
              isComposerCollapsedMobile={isComposerCollapsedMobile}
              hasComposerHeader={hasComposerHeader}
              answers={composerAnswers}
              dictation={dictation}
              threadStarted={activeThreadStarted}
              isApprovalLocked={isComposerApprovalLocked}
              resolvedTheme={resolvedTheme}
              composerMenuOpen={composerMenuOpen}
              composerMenuItems={composerMenuItems}
              isComposerMenuLoading={isComposerMenuLoading}
              composerTriggerKind={composerTriggerKind}
              composerTrigger={composerTrigger}
              composerMenuEmptyState={composerMenuEmptyState}
              activeComposerMenuItemId={activeComposerMenuItem?.id ?? null}
              onComposerMenuItemHighlighted={onComposerMenuItemHighlighted}
              onSelectComposerItem={onSelectComposerItem}
              composerSourceControlContexts={composerSourceControlContexts}
              onRemoveSourceControlContext={handleRemoveSourceControlContext}
              leadingContextChips={taskChip}
              composerFileReferences={composerFileReferences}
              onRemoveFileReference={handleRemoveFileReference}
              composerImages={composerImages}
              nonPersistedComposerImageIdSet={nonPersistedComposerImageIdSet}
              fileUploadRecords={fileUploadRecords}
              onExpandImage={onExpandImage}
              onRemoveImage={removeComposerImage}
              onRetryFileUpload={retryComposerFileUpload}
              onReattachFile={handleReattachFile}
              pendingUserInputCount={pendingUserInputs.length}
              prompt={prompt}
              composerCursor={composerCursor}
              composerTerminalContexts={composerTerminalContexts}
              skills={selectedProviderStatus?.skills ?? []}
              showMobilePendingAnswerActions={showMobilePendingAnswerActions}
              onRemoveTerminalContext={removeComposerTerminalContextFromDraft}
              onPromptChange={onPromptChange}
              onComposerCommandKey={onComposerCommandKey}
              onComposerPaste={onComposerPaste}
              onComposerPasteText={onComposerPasteText}
              activePendingProgress={activePendingProgress}
              showPlanFollowUpPrompt={showPlanFollowUpPrompt}
              activeProposedPlan={activeProposedPlan}
              environmentUnavailable={environmentUnavailable}
              phase={phase}
              runningFollowUpEffect={runningFollowUp?.effective ?? null}
              promptSuggestion={offeredPromptSuggestion}
              isConnecting={isConnecting}
              isEditorDisabled={isComposerEditorDisabled}
              showCollapsedSendAction={showCollapsedMobileSendAction}
              collapsedSendActionLabel={collapsedComposerPrimaryActionLabel}
              collapsedSendActionDisabled={collapsedComposerPrimaryActionDisabled}
              onCollapsedSend={submitComposer}
              isSendBusy={isSendBusy}
              pendingPrimaryAction={pendingPrimaryAction}
              onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
              onInterrupt={handleInterruptPrimaryAction}
              onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
            />

            {/* Bottom toolbar. It stays while an approval waits, except on the
                frozen phone tier, where the approval card above the editor
                carries the only action set. */}
            {isComposerCollapsedMobile ? null : isComposerApprovalLocked ? null : (
              <ComposerFooter
                dictationControl={
                  // The web phone tier is frozen; the phone app has its own dictation.
                  isMobileViewport ? null : <ComposerDictationControl dictation={dictation} />
                }
                isFooterCompact={isComposerFooterCompact}
                isPrimaryActionsCompact={isComposerPrimaryActionsCompact}
                isMobileViewport={isMobileViewport}
                hideOnMobilePendingAnswers={showMobilePendingAnswerActions}
                environmentId={environmentId}
                gitCwd={gitCwd}
                onSelectIssue={handleSelectIssue}
                onSelectChangeRequest={handleSelectChangeRequest}
                onAttachFile={(file) => {
                  void addComposerAttachments([file]);
                }}
                {...(canCaptureWindow ? { onCaptureWindow: handleCaptureWindow } : {})}
                executionTargets={props.executionTargets}
                selectedExecutionEnvironmentId={environmentId}
                executionTargetLocked={props.executionTargetLocked}
                onExecutionTargetChange={props.onExecutionTargetChange}
                executionTargetHoisted={props.executionTargetHoisted === true}
                selectedInstanceId={selectedInstanceId}
                selectedModel={selectedModelForPickerWithCustomFallback}
                lockedProvider={lockedProvider}
                lockedContinuationGroupKey={lockedContinuationGroupKey}
                providerInstanceEntries={providerInstanceEntries}
                keybindings={keybindings}
                modelOptionsByInstance={modelOptionsByInstance}
                modelOptions={selectedModelOptionsForDispatch}
                savedModelOptionsByInstance={composerModelOptions ?? undefined}
                terminalOpen={terminalOpen}
                isModelPickerOpen={isComposerModelPickerOpen}
                {...(composerProviderState.modelPickerIconClassName
                  ? { modelPickerIconClassName: composerProviderState.modelPickerIconClassName }
                  : {})}
                onModelPickerOpenChange={setIsComposerModelPickerOpen}
                onProviderModelSelect={onProviderModelSelect}
                showInteractionModeToggle={composerProviderControls.showInteractionModeToggle}
                askModeSupported={composerProviderControls.askModeSupported}
                autoModeUnavailableReason={composerProviderControls.autoModeUnavailableReason}
                interactionMode={interactionMode}
                runtimeMode={runtimeMode}
                tokenMode={tokenSaving ? tokenMode : null}
                providerTraitsMenuContent={providerTraitsMenuContent}
                providerExtraTraitsMenuContent={providerExtraTraitsMenuContent}
                providerTraitsChips={providerTraitsChips}
                toolsMenu={composerToolsMenu}
                providerModelTuning={providerModelTuning}
                providerModelTuningSummary={providerModelTuningSummary}
                onInteractionModeChange={handleInteractionModeChange}
                onRuntimeModeChange={handleRuntimeModeChange}
                onTokenModeChange={handleTokenModeChange}
                contextWindowUsage={contextWindowUsage}
                contextWindowRateLimits={contextWindowRateLimits}
                contextWindowRateLimitsCheckedAt={
                  selectedProviderStatus &&
                  isRateLimitSnapshotAvailable(
                    selectedProviderStatus,
                    environmentUnavailable === null,
                  )
                    ? rateLimitsObservedAt(selectedProviderStatus)
                    : undefined
                }
                contextWindowAccount={contextWindowAccount}
                contextWindowEnvironmentId={environmentId}
                claudeCacheObservation={claudeCacheObservation}
                compactNow={compactNow}
                pendingAction={pendingPrimaryAction}
                isRunning={phase === "running" || isWorktreeSetupRunning}
                showPlanFollowUpPrompt={pendingUserInputs.length === 0 && showPlanFollowUpPrompt}
                promptHasText={planFollowUpHasRefinement}
                isSendBusy={isSendBusy}
                isConnecting={isConnecting}
                isEnvironmentUnavailable={environmentUnavailable !== null}
                isPreparingWorktree={isPreparingWorktree}
                hasSendableContent={composerHasSendableContent && !redirectWaitsForUploads}
                sendRedirectsApproval={sendRedirectsApproval}
                followUps={composerFollowUps}
                answers={composerAnswers}
                sendDisabledReason={primarySendBlockedReason}
                sendsQueueUntilReady={primaryCaption}
                mutationUnavailableReason={mutationUnavailableReason}
                onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                onInterrupt={handleInterruptPrimaryAction}
                onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryAction}
              />
            )}
          </div>
        </div>
      </form>
    );
  }),
);
