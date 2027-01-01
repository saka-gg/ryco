import type { ProviderOptionSelection } from "@ryco/contracts";
import {
  ORCHESTRATION_WS_METHODS,
  type AgentTokenMode,
  type ChangeRequest,
  type ClaudeCacheObservation,
  type EnvironmentId,
  type ProviderInteractionMode,
  type ResolvedKeybindingsConfig,
  type RuntimeMode,
  type ServerProvider,
  type SourceControlIssueSummary,
} from "@ryco/contracts";
import type { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts";
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ComposerExpandableLabelControl } from "./ComposerExpandableLabelControl";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ComposerSendControls, type ComposerFollowUps } from "./ComposerSendControls";
import {
  ASK_MODE_UNSUPPORTED_DESCRIPTION,
  CompactComposerControlsMenu,
} from "./CompactComposerControlsMenu";
import { ContextPickerButton } from "./ContextPickerButton";
import {
  type ContextWindowAccount,
  type ContextWindowCompactNow,
  ContextWindowMeter,
} from "./ContextWindowMeter";
import type { ComposerExecutionTarget } from "./ExecutionTarget.logic";
import { ExecutionTargetSelect } from "./ExecutionTargetSelect";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { ModelPickMeta } from "./modelPickerTuningBridge";
import type { ModelTuningSummary } from "@ryco/client-runtime/state/composer/modelTuning";
import {
  CAUTION_RUNTIME_MODE,
  CAUTION_RUNTIME_MODE_CLASS_NAME,
  interactionModeConfig,
  interactionModeOptions,
  runtimeModeConfig,
  runtimeModeOptions,
} from "./sessionPolicyPresentation";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { cn } from "~/lib/utils";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import type { ContextWindowUsage } from "../../lib/contextWindow";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { AppModelOption } from "../../modelSelection";
import { useUiStateStore } from "../../uiStateStore";
import { LazyPhoneSessionPolicyControl } from "../shell/phone/lazyPhoneThreadSurfaces";
import { usePhoneThreadSurfaceReady } from "../shell/phone/usePhoneThreadSurfaceReady";
import { tokenModeOptions, tokenModePresentation } from "../../tokenModePresentation";

const SELECT_OPEN_SUPPRESSION_MS = 300;
/** The secondary line under each mode option's label: a step below the label. */
const MODE_OPTION_DESCRIPTION_CLASS_NAME = "text-[11px] leading-3.5 text-muted-foreground";

/** The token mode, shown while the node's token saving is on (`@ryco/shared/tokenSaving`). */
function ComposerTokenModeSelect(props: {
  readonly value: AgentTokenMode;
  readonly onChange: (mode: AgentTokenMode) => void;
}) {
  const tokenModeOption = tokenModePresentation[props.value];
  const TokenModeIcon = tokenModeOption.icon;
  const wideComposerControlsAutoCollapse = useUiStateStore(
    (state) => state.wideComposerControlsAutoCollapse,
  );
  const [open, setOpen] = useState(false);
  const [openSuppressed, setOpenSuppressed] = useState(false);
  const suppressOpenUntilRef = useRef(0);
  const suppressOpenTimeoutRef = useRef<number | null>(null);
  const suppressOpen = useCallback(() => {
    suppressOpenUntilRef.current = performance.now() + SELECT_OPEN_SUPPRESSION_MS;
    setOpenSuppressed(true);
    if (suppressOpenTimeoutRef.current !== null) {
      window.clearTimeout(suppressOpenTimeoutRef.current);
    }
    suppressOpenTimeoutRef.current = window.setTimeout(() => {
      suppressOpenTimeoutRef.current = null;
      setOpenSuppressed(false);
    }, SELECT_OPEN_SUPPRESSION_MS);
  }, []);
  const closeAfterItemPress = useCallback(() => {
    suppressOpen();
    window.setTimeout(() => setOpen(false), 0);
  }, [suppressOpen]);
  useEffect(
    () => () => {
      if (suppressOpenTimeoutRef.current !== null) {
        window.clearTimeout(suppressOpenTimeoutRef.current);
      }
    },
    [],
  );
  return (
    <Select
      value={props.value}
      open={open}
      onOpenChange={(next) => {
        if (next && performance.now() < suppressOpenUntilRef.current) {
          return;
        }
        setOpen(next);
      }}
      onValueChange={(value) => {
        if (!value) return;
        props.onChange(value as AgentTokenMode);
        suppressOpen();
        setOpen(false);
      }}
    >
      <SelectTrigger
        variant="ghost"
        size="xs"
        className={cn(
          "composer-when-open group/composer-label-control gap-1 px-1.5 font-medium text-muted-foreground/80 hover:text-foreground/80 sm:px-1.5",
          wideComposerControlsAutoCollapse && "min-w-7 justify-center px-1 sm:px-1",
          wideComposerControlsAutoCollapse && "[&_[data-slot=select-icon]]:hidden",
        )}
        aria-label={`Token mode: ${tokenModeOption.triggerLabel}`}
        title={tokenModeOption.description}
      >
        {wideComposerControlsAutoCollapse ? (
          <ComposerExpandableLabelControl
            collapsed
            expanded={open || openSuppressed}
            icon={<TokenModeIcon className="size-4" />}
            label={<SelectValue>{tokenModeOption.triggerLabel}</SelectValue>}
          />
        ) : (
          <>
            <TokenModeIcon className="size-4" />
            <SelectValue>{tokenModeOption.triggerLabel}</SelectValue>
          </>
        )}
      </SelectTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        className="w-60 [&_[data-slot=select-item]]:min-h-7"
      >
        {tokenModeOptions.map((mode) => {
          const option = tokenModePresentation[mode];
          const OptionIcon = option.icon;
          return (
            <SelectItem
              key={mode}
              value={mode}
              className="min-w-0 py-1.5"
              onClick={closeAfterItemPress}
            >
              <div className="grid min-w-0 gap-0.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  {option.label}
                </span>
                <span className={MODE_OPTION_DESCRIPTION_CLASS_NAME}>{option.description}</span>
              </div>
            </SelectItem>
          );
        })}
      </SelectPopup>
    </Select>
  );
}

export const ComposerFooterModeControls = memo(function ComposerFooterModeControls(props: {
  showInteractionModeToggle: boolean;
  askModeSupported: boolean;
  /** Why the selected model cannot run Auto mode; the server downgrades an Auto session. */
  autoModeUnavailableReason?: string | null | undefined;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  /** Null while the node's token saving is off: no control for it. */
  tokenMode: AgentTokenMode | null;
  onInteractionModeChange: (mode: ProviderInteractionMode) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onTokenModeChange: (mode: AgentTokenMode) => void;
}) {
  const runtimeModeOption = runtimeModeConfig[props.runtimeMode];
  const RuntimeModeIcon = runtimeModeOption.icon;
  const interactionModeOption = interactionModeConfig[props.interactionMode];
  const InteractionModeIcon = interactionModeOption.icon;
  const wideComposerControlsAutoCollapse = useUiStateStore(
    (state) => state.wideComposerControlsAutoCollapse,
  );
  const [interactionModeSelectOpen, setInteractionModeSelectOpen] = useState(false);
  const [runtimeModeSelectOpen, setRuntimeModeSelectOpen] = useState(false);
  const [interactionModeSelectOpenSuppressed, setInteractionModeSelectOpenSuppressed] =
    useState(false);
  const [runtimeModeSelectOpenSuppressed, setRuntimeModeSelectOpenSuppressed] = useState(false);
  const interactionModeSuppressOpenUntilRef = useRef(0);
  const runtimeModeSuppressOpenUntilRef = useRef(0);
  const interactionModeSuppressOpenTimeoutRef = useRef<number | null>(null);
  const runtimeModeSuppressOpenTimeoutRef = useRef<number | null>(null);
  const isSelectOpenSuppressed = useCallback((suppressUntilRef: { current: number }) => {
    return performance.now() < suppressUntilRef.current;
  }, []);
  const startInteractionModeOpenSuppression = useCallback(() => {
    interactionModeSuppressOpenUntilRef.current = performance.now() + SELECT_OPEN_SUPPRESSION_MS;
    setInteractionModeSelectOpenSuppressed(true);
    if (interactionModeSuppressOpenTimeoutRef.current !== null) {
      window.clearTimeout(interactionModeSuppressOpenTimeoutRef.current);
    }
    interactionModeSuppressOpenTimeoutRef.current = window.setTimeout(() => {
      interactionModeSuppressOpenTimeoutRef.current = null;
      setInteractionModeSelectOpenSuppressed(false);
    }, SELECT_OPEN_SUPPRESSION_MS);
  }, []);
  const startRuntimeModeOpenSuppression = useCallback(() => {
    runtimeModeSuppressOpenUntilRef.current = performance.now() + SELECT_OPEN_SUPPRESSION_MS;
    setRuntimeModeSelectOpenSuppressed(true);
    if (runtimeModeSuppressOpenTimeoutRef.current !== null) {
      window.clearTimeout(runtimeModeSuppressOpenTimeoutRef.current);
    }
    runtimeModeSuppressOpenTimeoutRef.current = window.setTimeout(() => {
      runtimeModeSuppressOpenTimeoutRef.current = null;
      setRuntimeModeSelectOpenSuppressed(false);
    }, SELECT_OPEN_SUPPRESSION_MS);
  }, []);
  const closeInteractionModeSelectAfterItemPress = useCallback(() => {
    startInteractionModeOpenSuppression();
    window.setTimeout(() => setInteractionModeSelectOpen(false), 0);
  }, [startInteractionModeOpenSuppression]);
  const closeRuntimeModeSelectAfterItemPress = useCallback(() => {
    startRuntimeModeOpenSuppression();
    window.setTimeout(() => setRuntimeModeSelectOpen(false), 0);
  }, [startRuntimeModeOpenSuppression]);

  useEffect(() => {
    return () => {
      if (interactionModeSuppressOpenTimeoutRef.current !== null) {
        window.clearTimeout(interactionModeSuppressOpenTimeoutRef.current);
      }
      if (runtimeModeSuppressOpenTimeoutRef.current !== null) {
        window.clearTimeout(runtimeModeSuppressOpenTimeoutRef.current);
      }
    };
  }, []);

  return (
    <>
      <Select
        value={props.runtimeMode}
        open={runtimeModeSelectOpen}
        onOpenChange={(open) => {
          if (open && isSelectOpenSuppressed(runtimeModeSuppressOpenUntilRef)) {
            return;
          }
          setRuntimeModeSelectOpen(open);
        }}
        onValueChange={(value) => {
          if (!value) return;
          props.onRuntimeModeChange(value);
          startRuntimeModeOpenSuppression();
          setRuntimeModeSelectOpen(false);
        }}
      >
        <SelectTrigger
          variant="ghost"
          size="xs"
          className={cn(
            "group/composer-label-control gap-1 px-1.5 font-medium sm:px-1.5",
            wideComposerControlsAutoCollapse &&
              "min-w-7 justify-center px-1 sm:px-1 [&_[data-slot=select-icon]]:hidden",
            props.runtimeMode === CAUTION_RUNTIME_MODE && CAUTION_RUNTIME_MODE_CLASS_NAME,
          )}
          aria-label={`Runtime mode: ${runtimeModeOption.triggerLabel}`}
          title={
            props.runtimeMode === "auto" && props.autoModeUnavailableReason
              ? `${props.autoModeUnavailableReason} Sessions ask before commands and file changes instead.`
              : runtimeModeOption.description
          }
        >
          <ComposerExpandableLabelControl
            collapsed={wideComposerControlsAutoCollapse}
            expanded={runtimeModeSelectOpen || runtimeModeSelectOpenSuppressed}
            icon={<RuntimeModeIcon className="size-4" />}
            label={<SelectValue>{runtimeModeOption.triggerLabel}</SelectValue>}
          />
        </SelectTrigger>
        <SelectPopup
          alignItemWithTrigger={false}
          className="w-56 [&_[data-slot=select-item]]:min-h-7"
        >
          {runtimeModeOptions.map((mode) => {
            const option = runtimeModeConfig[mode];
            const OptionIcon = option.icon;
            const unavailableReason = mode === "auto" ? props.autoModeUnavailableReason : null;
            return (
              <SelectItem
                key={mode}
                value={mode}
                disabled={Boolean(unavailableReason)}
                className="min-w-0 py-1.5"
                onClick={closeRuntimeModeSelectAfterItemPress}
              >
                <div className="grid min-w-0 gap-0.5">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 font-medium text-foreground",
                      mode === CAUTION_RUNTIME_MODE && CAUTION_RUNTIME_MODE_CLASS_NAME,
                    )}
                    data-runtime-mode-option-label={mode}
                  >
                    <OptionIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        mode !== CAUTION_RUNTIME_MODE && "text-muted-foreground",
                      )}
                    />
                    {option.label}
                  </span>
                  <span
                    className={cn(
                      MODE_OPTION_DESCRIPTION_CLASS_NAME,
                      mode === CAUTION_RUNTIME_MODE && CAUTION_RUNTIME_MODE_CLASS_NAME,
                    )}
                    data-runtime-mode-option-description={mode}
                  >
                    {unavailableReason || option.description}
                  </span>
                </div>
              </SelectItem>
            );
          })}
        </SelectPopup>
      </Select>

      {props.showInteractionModeToggle ? (
        <>
          <Select
            value={props.interactionMode}
            open={interactionModeSelectOpen}
            onOpenChange={(open) => {
              if (open && isSelectOpenSuppressed(interactionModeSuppressOpenUntilRef)) {
                return;
              }
              setInteractionModeSelectOpen(open);
            }}
            onValueChange={(value) => {
              if (!value) return;
              props.onInteractionModeChange(value);
              startInteractionModeOpenSuppression();
              setInteractionModeSelectOpen(false);
            }}
          >
            <SelectTrigger
              variant="ghost"
              size="xs"
              className={cn(
                "group/composer-label-control gap-1 px-1.5 font-medium text-muted-foreground/70 hover:text-foreground/80 sm:px-1.5",
                // The one line names a mode only when it is not the usual one.
                props.interactionMode === "default" && "composer-when-open",
                wideComposerControlsAutoCollapse &&
                  "min-w-7 justify-center px-1 sm:px-1 [&_[data-slot=select-icon]]:hidden",
              )}
              aria-label={`Interaction mode: ${interactionModeOption.triggerLabel}`}
              title={interactionModeOption.description}
            >
              <ComposerExpandableLabelControl
                collapsed={wideComposerControlsAutoCollapse}
                expanded={interactionModeSelectOpen || interactionModeSelectOpenSuppressed}
                icon={<InteractionModeIcon className="size-4 sm:size-3.5" />}
                label={<SelectValue>{interactionModeOption.triggerLabel}</SelectValue>}
              />
            </SelectTrigger>
            <SelectPopup
              alignItemWithTrigger={false}
              className="w-56 [&_[data-slot=select-item]]:min-h-7"
            >
              {interactionModeOptions.map((mode) => {
                const option = interactionModeConfig[mode];
                const OptionIcon = option.icon;
                const unsupported = mode === "ask" && !props.askModeSupported;
                return (
                  <SelectItem
                    key={mode}
                    value={mode}
                    disabled={unsupported}
                    className="min-w-0 py-1.5"
                    onClick={closeInteractionModeSelectAfterItemPress}
                  >
                    <div className="grid min-w-0 gap-0.5">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        {option.label}
                      </span>
                      <span className={MODE_OPTION_DESCRIPTION_CLASS_NAME}>
                        {unsupported ? ASK_MODE_UNSUPPORTED_DESCRIPTION : option.description}
                      </span>
                    </div>
                  </SelectItem>
                );
              })}
            </SelectPopup>
          </Select>
        </>
      ) : null}

      {props.tokenMode === null ? null : (
        <ComposerTokenModeSelect value={props.tokenMode} onChange={props.onTokenModeChange} />
      )}
    </>
  );
});

export const ComposerFooterPrimaryActions = memo(function ComposerFooterPrimaryActions(props: {
  compact: boolean;
  contextWindowUsage: ContextWindowUsage;
  contextWindowRateLimits: ServerProvider["rateLimits"] | undefined;
  contextWindowRateLimitsCheckedAt?: string | undefined;
  contextWindowAccount?: ContextWindowAccount | undefined;
  contextWindowEnvironmentId?: EnvironmentId | undefined;
  claudeCacheObservation?: ClaudeCacheObservation | null | undefined;
  compactNow?: ContextWindowCompactNow | undefined;
  isPreparingWorktree: boolean;
  pendingAction: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    isResponding: boolean;
    isComplete: boolean;
  } | null;
  isRunning: boolean;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  isConnecting: boolean;
  isEnvironmentUnavailable: boolean;
  hasSendableContent: boolean;
  sendRedirectsApproval?: boolean;
  sendDisabledReason?: string | null | undefined;
  sendsQueueUntilReady?: string | null | undefined;
  mutationUnavailableReason?: string | null | undefined;
  preserveComposerFocusOnPointerDown?: boolean;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
}) {
  return (
    <>
      <ContextWindowMeter
        usage={props.contextWindowUsage}
        rateLimits={props.contextWindowRateLimits}
        checkedAt={props.contextWindowRateLimitsCheckedAt}
        available={!props.isEnvironmentUnavailable}
        claudeCache={props.claudeCacheObservation}
        account={props.contextWindowAccount}
        environmentId={props.contextWindowEnvironmentId}
        compactNow={props.compactNow}
      />
      <ComposerPrimaryActions
        compact={props.compact}
        pendingAction={props.pendingAction}
        isRunning={props.isRunning}
        showPlanFollowUpPrompt={props.showPlanFollowUpPrompt}
        promptHasText={props.promptHasText}
        isSendBusy={props.isSendBusy}
        isConnecting={props.isConnecting}
        isEnvironmentUnavailable={props.isEnvironmentUnavailable}
        isPreparingWorktree={props.isPreparingWorktree}
        hasSendableContent={props.hasSendableContent}
        sendRedirectsApproval={props.sendRedirectsApproval ?? false}
        sendDisabledReason={props.sendDisabledReason}
        sendsQueueUntilReady={props.sendsQueueUntilReady}
        mutationUnavailableReason={props.mutationUnavailableReason}
        preserveComposerFocusOnPointerDown={props.preserveComposerFocusOnPointerDown ?? false}
        onPreviousPendingQuestion={props.onPreviousPendingQuestion}
        onInterrupt={props.onInterrupt}
        onImplementPlanInNewThread={props.onImplementPlanInNewThread}
      />
    </>
  );
});

export interface ComposerFooterProps {
  isFooterCompact: boolean;
  isPrimaryActionsCompact: boolean;
  isMobileViewport: boolean;
  hideOnMobilePendingAnswers: boolean;

  // Context picker
  environmentId: EnvironmentId;
  gitCwd: string | null;
  onSelectIssue: (issue: SourceControlIssueSummary) => void;
  onSelectChangeRequest: (cr: ChangeRequest) => void;
  onAttachFile: (file: File) => void;
  /** Present only where the desktop app can capture windows (macOS). */
  onCaptureWindow?: (windowId: number) => void;
  executionTargets?: ReadonlyArray<ComposerExecutionTarget>;
  selectedExecutionEnvironmentId?: EnvironmentId;
  executionTargetLocked?: boolean;
  onExecutionTargetChange?: (environmentId: EnvironmentId) => void;
  /**
   * The device is shown outside the composer: as a pill above it on the
   * new-thread surface, or as a label under it once the thread is bound.
   */
  executionTargetHoisted?: boolean;

  // Model picker
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  modelOptions?: ReadonlyArray<ProviderOptionSelection> | undefined;
  savedModelOptionsByInstance?:
    | Readonly<Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
    | undefined;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  isModelPickerOpen: boolean;
  modelPickerIconClassName?: string | undefined;
  onModelPickerOpenChange: (open: boolean) => void;
  onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: ReadonlyArray<ProviderOptionSelection>,
    meta?: ModelPickMeta,
  ) => void;

  // Mode controls
  showInteractionModeToggle: boolean;
  askModeSupported: boolean;
  /** Why the selected model cannot run Auto mode (desktop pickers only). */
  autoModeUnavailableReason?: string | null | undefined;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  /** Null while the node's token saving is off: no control for it. */
  tokenMode: AgentTokenMode | null;
  /** Every provider option, as menu rows: the phone tier's traits overflow. */
  providerTraitsMenuContent: ReactNode;
  /** Only the options the tuning dial does not own: the desktop compact overflow. */
  providerExtraTraitsMenuContent: ReactNode;
  /** Chips for the options the tuning dial does not own (agent, variants). */
  providerTraitsChips: ReactNode;
  /** The thread's Tools menu (Ryco's MCP servers and skills); not on the phone tier. */
  toolsMenu?: ReactNode;
  /** Effort / fast mode / context dial docked in the model picker (desktop). */
  providerModelTuning: ReactNode;
  /** The model pill's readout of the same options. */
  providerModelTuningSummary: ModelTuningSummary | null;
  /** The dictation control, beside the send button. */
  dictationControl?: ReactNode;
  onInteractionModeChange: (mode: ProviderInteractionMode) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onTokenModeChange: (mode: AgentTokenMode) => void;

  // Primary actions
  contextWindowUsage: ContextWindowUsage;
  contextWindowRateLimits: ServerProvider["rateLimits"] | undefined;
  contextWindowRateLimitsCheckedAt?: string | undefined;
  /** The selected instance and its login, for the context popup's account details. */
  contextWindowAccount?: ContextWindowAccount | undefined;
  /** The thread's node, whose machine load the context popup shows. */
  contextWindowEnvironmentId?: EnvironmentId | undefined;
  claudeCacheObservation?: ClaudeCacheObservation | null | undefined;
  /** Compact now in the context meter, for a thread whose provider can compact on request. */
  compactNow?: ContextWindowCompactNow | undefined;
  pendingAction: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    isResponding: boolean;
    isComplete: boolean;
  } | null;
  isRunning: boolean;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  isConnecting: boolean;
  isEnvironmentUnavailable: boolean;
  isPreparingWorktree: boolean;
  hasSendableContent: boolean;
  /** A send declines the waiting approval and redirects the turn. */
  sendRedirectsApproval?: boolean;
  /** Off the phone tier: what a message does to the running turn. */
  followUps?: ComposerFollowUps | null;
  /** Off the phone tier: what was typed answers something the deck asks. */
  answers?: "text" | "approval" | null;
  sendDisabledReason?: string | null | undefined;
  /** Set while a send waits in the queue for the environment; the caption says when it goes out. */
  sendsQueueUntilReady?: string | null | undefined;
  /**
   * Why actions that must reach the node now are unavailable, worded for this
   * environment; `null` when they are available.
   */
  mutationUnavailableReason?: string | null | undefined;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
}

export const ComposerFooter = memo(function ComposerFooter(props: ComposerFooterProps) {
  // The read-only mutation capability of this composer's environment, not a
  // connectivity probe: the composer asks whether the dispatch method is
  // available and renders accordingly. No second readiness or authorization
  // implementation lives here; the parent only words the refusal.
  const mutationCapability = useHostedRpcCapability(
    ORCHESTRATION_WS_METHODS.dispatchCommand,
    props.environmentId,
  );
  const mutationsBlocked = !mutationCapability.allowed;
  const mutationsBlockedReason = mutationsBlocked
    ? (props.mutationUnavailableReason ?? mutationCapability.reason)
    : null;
  const isPhoneTier = usePresentationTier() === "phone";
  const phoneSessionPolicyReady = usePhoneThreadSurfaceReady(
    LazyPhoneSessionPolicyControl,
    isPhoneTier,
  );
  return (
    <div
      data-chat-composer-footer="true"
      data-chat-composer-footer-compact={props.isFooterCompact ? "true" : "false"}
      // Every control rests on the same bottom edge, 8px above the border:
      // the 24px selectors are not centered against the 32px round send
      // button, which would float them 4px higher. The left inset puts the
      // first icon (4px inside its trigger) on the prompt text's left edge.
      className={
        isPhoneTier
          ? cn(
              "flex min-w-0 flex-nowrap items-end justify-between gap-1.5 overflow-visible px-2 pb-2 sm:pl-3",
              props.isFooterCompact ? "gap-1.5" : "sm:gap-0",
              // The flag is only set on the phone tier; the tier-keyed hide keeps
              // the footer's primary actions from doubling the absolute mobile
              // pending-answer overlay at >=640px phone-tier widths.
              props.hideOnMobilePendingAnswers && "phone:hidden",
            )
          : "composer-bar"
      }
    >
      <div
        className={
          isPhoneTier
            ? "-m-0.5 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            : "composer-bar-start"
        }
      >
        <ContextPickerButton
          plus={!isPhoneTier}
          environmentId={props.environmentId}
          cwd={props.gitCwd ?? ""}
          onSelectIssue={props.onSelectIssue}
          onSelectChangeRequest={props.onSelectChangeRequest}
          onAttachFile={props.onAttachFile}
          {...(props.onCaptureWindow ? { onCaptureWindow: props.onCaptureWindow } : {})}
        />
        <ProviderModelPicker
          openOnHover
          compact={props.isFooterCompact}
          activeInstanceId={props.selectedInstanceId}
          model={props.selectedModel}
          modelOptions={props.modelOptions}
          savedModelOptionsByInstance={props.savedModelOptionsByInstance}
          lockedProvider={props.lockedProvider}
          lockedContinuationGroupKey={props.lockedContinuationGroupKey}
          instanceEntries={props.providerInstanceEntries}
          keybindings={props.keybindings}
          modelOptionsByInstance={props.modelOptionsByInstance}
          terminalOpen={props.terminalOpen}
          open={props.isModelPickerOpen}
          triggerSize="xs"
          phoneSheet
          disabled={mutationsBlocked}
          {...(mutationsBlockedReason ? { disabledReason: mutationsBlockedReason } : {})}
          {...(props.modelPickerIconClassName
            ? { activeProviderIconClassName: props.modelPickerIconClassName }
            : {})}
          {...(isPhoneTier
            ? {}
            : {
                tuning: props.providerModelTuning,
                triggerTraits: props.providerModelTuningSummary,
              })}
          onOpenChange={props.onModelPickerOpenChange}
          onInstanceModelChange={props.onProviderModelSelect}
        />
        {!props.executionTargetHoisted &&
        (props.executionTargets?.length ?? 0) > 0 &&
        props.executionTargets &&
        props.selectedExecutionEnvironmentId ? (
          <ExecutionTargetSelect
            targets={props.executionTargets}
            selectedEnvironmentId={props.selectedExecutionEnvironmentId}
            locked={props.executionTargetLocked === true}
            onChange={props.onExecutionTargetChange}
          />
        ) : null}

        {isPhoneTier ? (
          <>
            {/* Session policy gets its own control on the phone tier: mode,
                access, and token budget are not model options, and full access
                must not be buried under a model list. */}
            {phoneSessionPolicyReady ? (
              <LazyPhoneSessionPolicyControl
                interactionMode={props.interactionMode}
                runtimeMode={props.runtimeMode}
                tokenMode={props.tokenMode}
                showInteractionModeToggle={props.showInteractionModeToggle}
                askModeSupported={props.askModeSupported}
                disabled={mutationsBlocked}
                {...(mutationsBlockedReason ? { disabledReason: mutationsBlockedReason } : {})}
                onInteractionModeChange={props.onInteractionModeChange}
                onRuntimeModeChange={props.onRuntimeModeChange}
                onTokenModeChange={props.onTokenModeChange}
              />
            ) : null}
            {/* The overflow survives only to carry provider traits, which the
                policy sheet does not own. Without traits it would be empty. */}
            {props.providerTraitsMenuContent ? (
              <CompactComposerControlsMenu
                interactionMode={props.interactionMode}
                runtimeMode={props.runtimeMode}
                tokenMode={props.tokenMode}
                showInteractionModeToggle={props.showInteractionModeToggle}
                askModeSupported={props.askModeSupported}
                showSessionPolicy={false}
                traitsMenuContent={props.providerTraitsMenuContent}
                onInteractionModeChange={props.onInteractionModeChange}
                onRuntimeModeChange={props.onRuntimeModeChange}
                onTokenModeChange={props.onTokenModeChange}
              />
            ) : null}
          </>
        ) : props.isFooterCompact ? (
          <CompactComposerControlsMenu
            interactionMode={props.interactionMode}
            runtimeMode={props.runtimeMode}
            tokenMode={props.tokenMode}
            showInteractionModeToggle={props.showInteractionModeToggle}
            askModeSupported={props.askModeSupported}
            autoModeUnavailableReason={props.autoModeUnavailableReason}
            traitsMenuContent={props.providerExtraTraitsMenuContent}
            onInteractionModeChange={props.onInteractionModeChange}
            onRuntimeModeChange={props.onRuntimeModeChange}
            onTokenModeChange={props.onTokenModeChange}
          />
        ) : (
          <>
            {props.providerTraitsChips}
            <ComposerFooterModeControls
              showInteractionModeToggle={props.showInteractionModeToggle}
              askModeSupported={props.askModeSupported}
              autoModeUnavailableReason={props.autoModeUnavailableReason}
              interactionMode={props.interactionMode}
              runtimeMode={props.runtimeMode}
              tokenMode={props.tokenMode}
              onInteractionModeChange={props.onInteractionModeChange}
              onRuntimeModeChange={props.onRuntimeModeChange}
              onTokenModeChange={props.onTokenModeChange}
            />
          </>
        )}
        {/* The frozen phone tier gets no new controls (see AGENTS.md). */}
        {isPhoneTier ? null : props.toolsMenu}
      </div>

      {/* Right side: send / stop button */}
      <div
        data-chat-composer-actions="right"
        data-chat-composer-primary-actions-compact={
          props.isPrimaryActionsCompact ? "true" : "false"
        }
        className={
          isPhoneTier
            ? "flex shrink-0 flex-nowrap items-start justify-end gap-2"
            : "composer-bar-end"
        }
      >
        {isPhoneTier ? (
          <ComposerFooterPrimaryActions
            compact={props.isPrimaryActionsCompact}
            contextWindowUsage={props.contextWindowUsage}
            contextWindowRateLimits={props.contextWindowRateLimits}
            contextWindowRateLimitsCheckedAt={props.contextWindowRateLimitsCheckedAt}
            contextWindowAccount={props.contextWindowAccount}
            contextWindowEnvironmentId={props.contextWindowEnvironmentId}
            claudeCacheObservation={props.claudeCacheObservation}
            compactNow={props.compactNow}
            pendingAction={props.pendingAction}
            isRunning={props.isRunning}
            showPlanFollowUpPrompt={props.showPlanFollowUpPrompt}
            promptHasText={props.promptHasText}
            isSendBusy={props.isSendBusy}
            isConnecting={props.isConnecting}
            isEnvironmentUnavailable={props.isEnvironmentUnavailable}
            isPreparingWorktree={props.isPreparingWorktree}
            hasSendableContent={props.hasSendableContent}
            sendRedirectsApproval={props.sendRedirectsApproval ?? false}
            sendDisabledReason={props.sendDisabledReason}
            sendsQueueUntilReady={props.sendsQueueUntilReady}
            mutationUnavailableReason={props.mutationUnavailableReason}
            preserveComposerFocusOnPointerDown={props.isMobileViewport}
            onPreviousPendingQuestion={props.onPreviousPendingQuestion}
            onInterrupt={props.onInterrupt}
            onImplementPlanInNewThread={props.onImplementPlanInNewThread}
          />
        ) : (
          <ComposerSendControls
            isRunning={props.isRunning}
            hasSendableContent={props.hasSendableContent}
            followUps={props.followUps ?? null}
            answers={props.answers ?? null}
            showPlanFollowUpPrompt={props.showPlanFollowUpPrompt}
            promptHasText={props.promptHasText}
            isSendBusy={props.isSendBusy}
            isConnecting={props.isConnecting}
            isEnvironmentUnavailable={props.isEnvironmentUnavailable}
            isPreparingWorktree={props.isPreparingWorktree}
            sendDisabledReason={props.sendDisabledReason}
            sendsQueueUntilReady={props.sendsQueueUntilReady}
            mutationUnavailableReason={props.mutationUnavailableReason}
            mic={props.dictationControl}
            meter={
              <ContextWindowMeter
                look="ring"
                usage={props.contextWindowUsage}
                rateLimits={props.contextWindowRateLimits}
                checkedAt={props.contextWindowRateLimitsCheckedAt}
                available={!props.isEnvironmentUnavailable}
                claudeCache={props.claudeCacheObservation}
                account={props.contextWindowAccount}
                environmentId={props.contextWindowEnvironmentId}
                compactNow={props.compactNow}
              />
            }
            onInterrupt={props.onInterrupt}
            onImplementPlanInNewThread={props.onImplementPlanInNewThread}
          />
        )}
      </div>
    </div>
  );
});
