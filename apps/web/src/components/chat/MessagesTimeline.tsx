import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  interThreadMessageOf,
  startingIntegrationOf,
} from "@ryco/client-runtime/state/threads/interThreadMessage";
import type { RememberedThreadReadingAnchor } from "@ryco/client-runtime/state/threads";
import {
  type EnvironmentId,
  type MessageId,
  type ProviderDriverKind,
  type ServerConfig,
  type ServerProviderSkill,
  type TurnId,
} from "@ryco/contracts";
import {
  createContext,
  memo,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  deriveTimelineEntries,
  formatElapsed,
  timelineRowShowsMessage,
  type ContextHandoffTimelineEntry,
} from "../../session-logic";
import { emptyAgentPanelModel, type AgentPanelModel } from "../../threadWorkspaceViewModel";
import { AgentSpawnRow } from "./AgentSpawnRow";
import { type TurnDiffSummary } from "../../types";
import { summarizeTurnDiffStats } from "../../lib/turnDiffTree";
import ChatMarkdown from "../ChatMarkdown";
import { TerminalSnippetActions } from "./TerminalSnippetActions";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CornerDownRightIcon,
  EyeIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitForkIcon,
  GlobeIcon,
  HammerIcon,
  type LucideIcon,
  PencilIcon,
  RotateCcwIcon,
  SearchIcon,
  MonitorIcon,
  SmartphoneIcon,
  TerminalIcon,
  Undo2Icon,
  WrenchIcon,
  ZapIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { MessageAttachments } from "./MessageAttachments";
import { UserMessageMeta } from "./HeldSendStatus";
import { EnteringSteerIdsCtx, UserMessageFrame, useEnteringSteerIds } from "./SteeredMessageFrame";
import {
  isWorktreeLaunchSettingUp,
  resolveWorktreeSetupScriptChip,
  type WorktreeSetupScriptChip,
} from "@ryco/client-runtime/state/worktree-setup";
import { isReducedMotionEffective } from "~/themes/appearancePreferences";
import { RollingText } from "./RollingText";
import {
  SetupDoneGlyph,
  SetupFailedGlyph,
  SetupRunningGlyph,
  WorktreeSetupCard,
} from "./worktreeLaunch/WorktreeSetupCard";
import {
  EnteringMessageIdCtx,
  WorktreeSetupTimelineCtx,
  type WorktreeSetupTimelineState,
} from "./worktreeLaunch/WorktreeSetupTimelineContext";
import { type ExpandedImagePreview } from "./ExpandedImagePreview";
import { HtmlRenderCards } from "./HtmlRenderCards";
import { HtmlRenderOpenerProvider } from "./HtmlRenderDialog";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { IntegrationActionRow, StartedByIntegration } from "./IntegrationMark";
import { VscodeEntryIcon } from "./VscodeEntryIcon";
import { MessageCopyButton } from "./MessageCopyButton";
import { ReadAloudButton } from "./ReadAloudButton";
import { readAloudKey, stopReadAloudInThread } from "../../speech/readAloud";
import {
  buildTimelineStableState,
  buildTimelineStreamingState,
  computeStableMessagesTimelineRows,
  deriveTimelineMinimapItems,
  stableTimelineMinimapItems,
  isErroredWorkEntry,
  isTimelineScrolledToEnd,
  MAX_VISIBLE_CHANGED_FILES,
  deriveMessagesTimelineRows,
  findMessagesTimelineRowIndex,
  messagesOfTimelineRow,
  normalizeCompactToolLabel,
  resolveAssistantMessageCopyState,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapHitStripWidth,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapInteractiveWidth,
  resolveTimelineMinimapTopPercent,
  type StableMessagesTimelineRowsState,
  type MessagesTimelineRow,
  type TimelineMinimapItem,
  type TimelineForkRequest,
  type TimelineMessageActionsRequest,
  type TimelineStableState,
  type TimelineStreamingState,
  type TimelineLatestTurn,
  TIMELINE_MINIMAP_MIN_ITEMS,
  timelineRowItemType,
} from "./MessagesTimeline.logic";
import { LazyMessageActionsSheet } from "../shell/phone/lazyPhoneThreadSurfaces";
import { usePhoneThreadSurfaceReady } from "../shell/phone/usePhoneThreadSurfaceReady";
import { ContextHandoffMarkerRow } from "./ContextHandoffMarkerRow";
import { ForkOriginMarkerRow } from "./ForkOriginMarkerRow";
import { ModelSwitchMarkerRow } from "./ModelSwitchMarkerRow";
import { InterThreadMessageRow, type DelegationReplyHandler } from "./InterThreadMessageRow";
import { UserInputExchangeRow } from "./UserInputExchangeRow";
import { THREAD_FORK_COPY } from "@ryco/client-runtime/state/threads";
import {
  describeModelSwitch,
  EDIT_FROM_HERE_COPY,
  type ModelSwitchCatalogProvider,
  type ModelSwitchTimelineEntry,
} from "@ryco/client-runtime/state/session";
import { useLongPress } from "~/hooks/useLongPress";
import { usePresentationTier } from "~/hooks/usePresentationTier";
import type { ThreadMessageSearchOccurrence } from "./ThreadMessageSearch.logic";
import { TerminalContextInlineChip } from "./TerminalContextInlineChip";
import { QuoteCitationChip } from "./QuoteCitationChip";
import { QuoteCitationContext } from "./quoteCitationContext";
import { useQuoteSourceHighlight } from "./useQuoteSourceHighlight";
import { usePendingQuoteHighlight } from "./usePendingQuoteHighlight";
import type { NumberedQuoteCitation } from "@ryco/shared/quoteCitations";
import { proseDirection } from "@ryco/shared/textDirection";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  agentMessageFoldOf,
  browserElementReferenceKey,
  deriveDisplayedUserMessageContext,
  fileReferenceKey,
  type ParsedTerminalContextEntry,
} from "~/lib/terminalContext";
import { BrowserElementChip, FileReferenceChip } from "./FileReferenceChip";
import { deriveDisplayedUserMessageForTier } from "~/lib/userMessageDisplay";
import { cn } from "~/lib/utils";
import { preloadableLazy, useLazyComponentReady } from "~/lib/preloadableLazy";
import { useUiStateStore } from "~/uiStateStore";
import { type TimestampFormat } from "@ryco/contracts/settings";
import { formatTimestamp } from "../../timestampFormat";
import { usePerfMark, useTimelineRevealMark } from "../../perf/tabSwitchInstrumentation";
import { visibleSecondTicker } from "../../lib/perf/ticker";
import {
  type ActivityPayloadOutput,
  useActivityPayloadOutput,
} from "../../rpc/useActivityPayloadOutput";

// Only a very long message the window sent as its head loads these (see MessageTextPreview.tsx).
const LazyMessageTextPreview = preloadableLazy(() =>
  import("./MessageTextPreview").then((module) => module.default),
);
/**
 * A previewed message's control, or with `toCopyText` its whole-text copy
 * button. Nothing shows until the chunk is there; a failed load leaves the
 * preview as it is (the row's text stays readable).
 */
function MessageTextPreviewSlot(props: ComponentProps<typeof LazyMessageTextPreview>) {
  const ready = useLazyComponentReady(LazyMessageTextPreview, true, {
    onLoadError: ignoreLoadError,
  });
  return ready ? <LazyMessageTextPreview {...props} /> : null;
}
const ignoreLoadError = () => undefined;

const userMessageCopyText = (text: string) =>
  deriveDisplayedUserMessageContext(text).copyText ?? text;
const identityText = (text: string) => text;

/** The props `MessageTextPreview` needs for a previewed message row, or null for a whole one. */
function messageTextPreviewProps(
  row: TimelineMessageRow,
  environmentId: EnvironmentId | null | undefined,
  routeThreadKey: string | null | undefined,
) {
  const threadId = routeThreadKey ? parseScopedThreadKey(routeThreadKey)?.threadId : undefined;
  const preview = row.message.textPreview;
  if (preview === undefined || !environmentId || !threadId) return null;
  return {
    environmentId,
    threadId,
    messageId: row.message.id,
    fullLength: preview.fullLength,
  };
}

import {
  buildInlineTerminalContextText,
  formatInlineTerminalContextLabel,
  textContainsInlineTerminalContextLabels,
} from "./userMessageTerminalContexts";
import { SkillInlineText, type SkillInlineTextSearchHighlight } from "./SkillInlineText";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../../lib/disclosureMotion";
import {
  canHtmlRenderSendFromMessage,
  deriveReadableCommandDisplay,
  normalizeToolTextForComparison,
  resolveCommandVisualKind,
  resolveWorkEntryStatus,
} from "@ryco/client-runtime/state/session";
import {
  computerWorkEntryPresentation,
  deviceWorkEntryPresentation,
  rycoToolWorkEntryPresentation,
  formatWorkEntryElapsed,
  formatWorkEntryStatusLabel,
  workEntryActivityMeta,
} from "./workEntryActivity";
import {
  classifyChapterStep,
  isFileReadToolEntry,
  workEntryPreview,
  workEntryRawCommand,
} from "./workChapters.logic";
import { WorkChapterRow } from "./WorkChapterRow";
import { WINDOW_FILE_ROWS_AFTER, WindowedRows } from "./WindowedRows";
import { StreamedMessageMarkdown } from "./StreamedMessageMarkdown";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { PROVIDER_ICON_BY_PROVIDER } from "./providerIconUtils";
import {
  useTimelineReadingPosition,
  type ReadingPositionOutcome,
} from "./useTimelineReadingPosition";
import { useTimelineRowHeightHints } from "./useTimelineRowHeightHints";

// ---------------------------------------------------------------------------
// Context — shared state consumed by row components via useContext. Split into
// two contexts so streaming transitions (activeTurnInProgress / isWorking / …)
// do not invalidate the stable context value (theme/cwd/skills/timestampFormat/
// callbacks). Rows that only read stable state skip re-rendering during
// streaming. Propagates through LegendList's memo boundaries. `nowIso` is
// intentionally excluded — self-ticking components (WorkingTimer, LiveElapsed)
// handle it.
// ---------------------------------------------------------------------------

const TimelineStreamingCtx = createContext<TimelineStreamingState>(null!);
const TimelineStableCtx = createContext<TimelineStableState>(null!);
// The agent fold changes with every activity of a thread with subagents; only
// spawn CTA rows read it, so it has its own context instead of re-rendering
// every row through the streaming one.
const TimelineAgentPanelCtx = createContext<AgentPanelModel>(emptyAgentPanelModel());
function TimelineStableProvider({
  value,
  agentPanelModel,
  children,
}: {
  value: TimelineStableState;
  agentPanelModel: AgentPanelModel;
  children: ReactNode;
}) {
  const threadRef = useMemo(
    () => parseScopedThreadKey(value.routeThreadKey),
    [value.routeThreadKey],
  );
  const content = (
    <TimelineStableCtx.Provider value={value}>
      <TimelineAgentPanelCtx.Provider value={agentPanelModel}>
        {children}
      </TimelineAgentPanelCtx.Provider>
    </TimelineStableCtx.Provider>
  );
  return threadRef ? (
    <TerminalSnippetActions key={value.routeThreadKey} threadRef={threadRef}>
      {content}
    </TerminalSnippetActions>
  ) : (
    content
  );
}
const NOOP_CLOSE_DIFF = () => {};
/* Top clearance mirrors the footer: when the desktop header overlays the
   transcript, the chat shell publishes `--chat-header-clearance` and the
   first row always clears the floating bar. */
const TIMELINE_LIST_HEADER = (
  <div className="h-[var(--chat-header-clearance,0.75rem)] sm:h-[var(--chat-header-clearance,1rem)]" />
);
/* When the desktop composer overlays the transcript, the chat column
   publishes `--chat-composer-clearance` (bar height + gap) and this footer
   becomes the internal scroll clearance — content scrolls beneath the glass
   bar but the last line can always clear it. Unset (phone tier, new-thread
   hero), it falls back to the original static spacer. */
const TIMELINE_LIST_FOOTER = (
  <div className="h-[var(--chat-composer-clearance,0.75rem)] sm:h-[var(--chat-composer-clearance,1rem)]" />
);
const EMPTY_TIMELINE_SKILLS: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">> = [];
const EMPTY_AGENT_PANEL_MODEL = emptyAgentPanelModel();
const NOOP_OPEN_AGENTS = () => {};
const NOOP_OPEN_AGENT = (_agentId: string) => {};
const EMPTY_THREAD_MESSAGE_SEARCH_OCCURRENCES_BY_MESSAGE_ID: ReadonlyMap<
  MessageId,
  ReadonlyArray<ThreadMessageSearchOccurrence>
> = new Map();
const EMPTY_EXPANSION_OVERRIDES: Readonly<Record<string, boolean>> = {};
const MESSAGE_SEARCH_HIGHLIGHT_DURATION_MS = 1_800;
/** The transcript scroller's side padding; the row-width probe mirrors it. */
const TIMELINE_SCROLLER_GUTTER_CLASS_NAME = "px-3 sm:px-5";
const MESSAGE_ACTION_BUTTON_CLASS_NAME =
  "size-6 min-w-6 rounded-md border-0 bg-transparent px-0 text-muted-foreground/45 shadow-none transition-[background-color,color,box-shadow] before:hidden hover:bg-foreground/8 hover:text-foreground/75 hover:shadow-sm/5 focus-visible:ring-1 focus-visible:ring-ring/60 disabled:hover:bg-transparent disabled:hover:text-muted-foreground/35";

// ---------------------------------------------------------------------------
// Props (public API)
// ---------------------------------------------------------------------------

interface MessagesTimelineProps {
  agentPanelModel?: AgentPanelModel;
  onOpenAgents?: () => void;
  /** Opens one agent in the Agents panel. */
  onOpenAgent?: (agentId: string) => void;
  isWorking: boolean;
  activeTurnInProgress: boolean;
  activeTurnId?: TurnId | null;
  latestTurn?: TimelineLatestTurn | null;
  /** The session ended in an error: an interrupted latest turn reads "Interrupted". */
  latestTurnEndedBySession?: boolean;
  activeTurnStartedAt: string | null;
  listRef: React.RefObject<LegendListRef | null>;
  targetMessageId?: MessageId | null;
  targetMessageRequestId?: number;
  targetMessageRowHighlight?: boolean;
  threadMessageSearchQuery?: string;
  threadMessageSearchOccurrencesByMessageId?: ReadonlyMap<
    MessageId,
    ReadonlyArray<ThreadMessageSearchOccurrence>
  >;
  activeThreadMessageSearchOccurrence?: ThreadMessageSearchOccurrence | null;
  timelineEntries: ReturnType<typeof deriveTimelineEntries>;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  openDiffTurnId?: TurnId | null;
  routeThreadKey: string;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onCloseDiff?: () => void;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  undoTurnCountByTurnId?: ReadonlyMap<TurnId, number> | undefined;
  onRevertUserMessage: (messageId: MessageId) => void;
  onUndoTurn: (turnCount: number) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  /**
   * Opens an agent's HTML render in the workspace panel's page tab. Absent
   * where the view has no panel (the phone tier); renders then open in a
   * dialog.
   */
  onOpenHtmlRender?: ((messageId: MessageId, attachmentId: string) => void) | undefined;
  activeThreadEnvironmentId: EnvironmentId;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  skills?: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  /** Enables LegendList's automatic pinning only while the user follows live output. */
  liveFollowEnabled?: boolean;
  onIsAtEndChange: (isAtEnd: boolean) => void;
  onManualNavigation?: () => void;
  onUserReachedEnd?: () => void;
  /**
   * Where the thread was left away from its end, as the chat view read it
   * when the thread opened. Read on mount only: the view is keyed by thread.
   * The chat view opens such a thread without live follow and learns from
   * `onReadingPositionResolved` how the restore went.
   */
  readingAnchor?: RememberedThreadReadingAnchor | null;
  /**
   * The rows come from the thread's live detail. Rows painted from a read
   * cache (message text only) or none yet may still gain the remembered row.
   */
  detailLive?: boolean;
  onReadingPositionResolved?: (outcome: ReadingPositionOutcome) => void;
  canLoadOlder?: boolean;
  isLoadingOlder?: boolean;
  loadOlderError?: string | null;
  onLoadOlder?: () => void;
  onReplyToDelegation?: DelegationReplyHandler;
  onInspectContextHandoff?: (
    marker: ContextHandoffTimelineEntry,
    trigger: HTMLButtonElement,
  ) => void;
  /**
   * Offers "Fork from here" on eligible terminal replies. Never offered on the
   * frozen phone tier, even when passed.
   */
  onForkFromMessage?: (request: TimelineForkRequest, trigger: HTMLButtonElement) => void;
  /** Driver of the thread's provider; its mark animates on the live turn header. */
  providerDriverKind?: ProviderDriverKind | null;
  /** A first send's worktree setup, which the working row presents. */
  worktreeSetup?: WorktreeSetupTimelineState | null;
  /** See `deriveMessagesTimelineRows`' `launchTurnDurationStart`. */
  launchTurnDurationStart?: string | null;
  /** The user message a first send just placed; it rises in. */
  enteringMessageId?: string | null;
}

// ---------------------------------------------------------------------------
// MessagesTimeline — list owner
// ---------------------------------------------------------------------------

export const MessagesTimeline = memo(function MessagesTimeline({
  agentPanelModel = EMPTY_AGENT_PANEL_MODEL,
  onOpenAgents = NOOP_OPEN_AGENTS,
  onOpenAgent = NOOP_OPEN_AGENT,
  isWorking,
  activeTurnInProgress,
  activeTurnId,
  latestTurn = null,
  latestTurnEndedBySession = false,
  activeTurnStartedAt,
  listRef,
  targetMessageId = null,
  targetMessageRequestId = 0,
  targetMessageRowHighlight = true,
  threadMessageSearchQuery = "",
  threadMessageSearchOccurrencesByMessageId = EMPTY_THREAD_MESSAGE_SEARCH_OCCURRENCES_BY_MESSAGE_ID,
  activeThreadMessageSearchOccurrence = null,
  timelineEntries,
  turnDiffSummaryByAssistantMessageId,
  openDiffTurnId = null,
  routeThreadKey,
  onOpenTurnDiff,
  onCloseDiff,
  revertTurnCountByUserMessageId,
  undoTurnCountByTurnId,
  onRevertUserMessage,
  onUndoTurn,
  isRevertingCheckpoint,
  onImageExpand,
  onOpenHtmlRender,
  activeThreadEnvironmentId,
  markdownCwd,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  skills = EMPTY_TIMELINE_SKILLS,
  liveFollowEnabled = true,
  onIsAtEndChange,
  onManualNavigation,
  onUserReachedEnd,
  readingAnchor = null,
  detailLive = true,
  onReadingPositionResolved,
  canLoadOlder = false,
  isLoadingOlder = false,
  loadOlderError = null,
  onLoadOlder,
  onInspectContextHandoff,
  onReplyToDelegation,
  onForkFromMessage,
  providerDriverKind = null,
  worktreeSetup = null,
  launchTurnDurationStart = null,
  enteringMessageId = null,
}: MessagesTimelineProps) {
  usePerfMark("MessagesTimeline");
  // The frozen phone tier gets nothing new: no fork action, no fork divider.
  const isPhoneTier = usePresentationTier() === "phone";
  const offerFork = onForkFromMessage !== undefined && !isPhoneTier;
  // Messages open their action sheet on a phone long-press only.
  const messageActionsSheetReady = usePhoneThreadSurfaceReady(LazyMessageActionsSheet, isPhoneTier);
  // Where this thread was left: the view is keyed by thread, and only its
  // first layout restores.
  const [rememberedAnchor] = useState(readingAnchor);
  // Leaving the thread (or closing its pane) stops a reply of it being read aloud.
  useEffect(() => () => stopReadAloudInThread(routeThreadKey), [routeThreadKey]);
  const smoothAssistantText = useEnvironmentServerConfigSelector(
    activeThreadEnvironmentId,
    selectSmoothsAssistantText,
  );
  // Model switch dividers name models and efforts from the thread's environment catalog.
  const providerCatalog = useEnvironmentServerConfigSelector(
    activeThreadEnvironmentId,
    selectProviderCatalog,
  );
  const describeModelSwitchMarker = useCallback(
    (marker: ModelSwitchTimelineEntry) => describeModelSwitch(marker, providerCatalog),
    [providerCatalog],
  );
  const turnFoldExpandedById = useUiStateStore(
    (store) => store.threadTurnFoldExpandedById[routeThreadKey] ?? EMPTY_EXPANSION_OVERRIDES,
  );
  const workGroupExpandedById = useUiStateStore(
    (store) => store.threadWorkGroupExpandedById[routeThreadKey] ?? EMPTY_EXPANSION_OVERRIDES,
  );
  // Turns seen running in this view keep their chapter outline open once they
  // settle; a fresh load starts every settled turn folded. A thread reopened
  // at a remembered row keeps the turns it watched open, so that row is
  // still there.
  const runningTurnIdForFolds = isWorking || activeTurnInProgress ? (activeTurnId ?? null) : null;
  const [observedRunningTurnIds, setObservedRunningTurnIds] = useState<ReadonlySet<TurnId>>(
    () =>
      new Set([
        ...(rememberedAnchor?.watchedTurnIds ?? []),
        // The one the anchor sits in, also when read back after a reload.
        ...(rememberedAnchor?.turnId === undefined ? [] : [rememberedAnchor.turnId]),
        ...(runningTurnIdForFolds === null ? [] : [runningTurnIdForFolds]),
      ]),
  );
  useEffect(() => {
    if (runningTurnIdForFolds === null) return;
    setObservedRunningTurnIds((current) =>
      current.has(runningTurnIdForFolds) ? current : new Set([...current, runningTurnIdForFolds]),
    );
  }, [runningTurnIdForFolds]);
  // A search hit or deep link inside a folded chapter opens that chapter.
  const revealedMessageIds = useMemo(() => {
    const ids = new Set<string>(threadMessageSearchOccurrencesByMessageId.keys());
    if (targetMessageId !== null) ids.add(targetMessageId);
    return ids;
  }, [threadMessageSearchOccurrencesByMessageId, targetMessageId]);
  const rawRows = useMemo(
    () =>
      deriveMessagesTimelineRows({
        timelineEntries,
        latestTurn,
        latestTurnEndedBySession,
        runningTurnId: runningTurnIdForFolds,
        turnFoldExpandedById,
        workGroupExpandedById,
        isWorking,
        showSetupRow: worktreeSetup?.launch.phase === "failed",
        activeTurnStartedAt,
        launchTurnDurationStart,
        turnDiffSummaryByAssistantMessageId,
        revertTurnCountByUserMessageId,
        undoTurnCountByTurnId,
        liveSettledTurnIds: observedRunningTurnIds,
        revealedMessageIds,
        offerFork,
        showForkOrigin: !isPhoneTier,
        ...(isPhoneTier ? {} : { describeModelSwitch: describeModelSwitchMarker }),
        showUserInputExchanges: !isPhoneTier,
        foldEarlierChapters: !isPhoneTier,
        showSteerJoins: !isPhoneTier,
      }),
    [
      observedRunningTurnIds,
      revealedMessageIds,
      offerFork,
      isPhoneTier,
      describeModelSwitchMarker,
      timelineEntries,
      latestTurn,
      latestTurnEndedBySession,
      runningTurnIdForFolds,
      turnFoldExpandedById,
      workGroupExpandedById,
      isWorking,
      worktreeSetup?.launch.phase,
      activeTurnStartedAt,
      launchTurnDurationStart,
      turnDiffSummaryByAssistantMessageId,
      revertTurnCountByUserMessageId,
      undoTurnCountByTurnId,
    ],
  );
  const rows = useStableRows(rawRows);
  const enteringSteerIds = useEnteringSteerIds(rows);
  const readingPosition = useTimelineReadingPosition({
    listRef,
    routeThreadKey,
    rows,
    rowsLive: detailLive,
    openingAnchor: rememberedAnchor,
    restoreSuppressed: targetMessageId !== null,
    liveFollowEnabled,
    watchedTurnIds: observedRunningTurnIds,
    onResolved: onReadingPositionResolved,
  });
  const {
    cancelRestore: cancelReadingRestore,
    hold: readingPositionHold,
    holdRef: readingPositionHoldRef,
    restoring: restoringReadingPosition,
  } = readingPosition;
  const minimapItems = useStableMinimapItems(rows, isPhoneTier ? "phone" : "desktop");
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const [timelineViewportElement, setTimelineViewportElement] = useState<HTMLDivElement | null>(
    null,
  );
  useQuoteSourceHighlight(routeThreadKey, timelineViewportElement);
  // The frozen phone tier gets nothing new: no marks for a draft's quotes.
  usePendingQuoteHighlight(routeThreadKey, isPhoneTier ? null : timelineViewportElement);
  // Sized like the timeline column, which the Chat width setting widens without a viewport resize.
  const timelineColumnProbeRef = useRef<HTMLDivElement | null>(null);
  // Unmeasured rows are laid out at what they measured before (same thread, width and font)
  // or at an estimate from their content, so the scroll range is right before rows render.
  const {
    getEstimatedItemSize,
    onItemSizeChanged,
    onRowColumnResize,
    rowColumnRef: rowHeightColumnRef,
  } = useTimelineRowHeightHints({ listRef, routeThreadKey });
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  const [minimapHitStripWidth, setMinimapHitStripWidth] = useState(0);
  const [highlightedMessageId, setHighlightedMessageId] = useState<MessageId | null>(null);
  // Long-press target for the phone message action sheet.
  const [messageActionsRequest, setMessageActionsRequest] =
    useState<TimelineMessageActionsRequest | null>(null);
  const manualScrollIntentRef = useRef(false);
  const manualScrollIntentTimerRef = useRef<number | null>(null);
  const markManualScrollIntent = useCallback(() => {
    manualScrollIntentRef.current = true;
    if (manualScrollIntentTimerRef.current !== null) {
      window.clearTimeout(manualScrollIntentTimerRef.current);
    }
    manualScrollIntentTimerRef.current = window.setTimeout(() => {
      manualScrollIntentRef.current = false;
      manualScrollIntentTimerRef.current = null;
    }, 800);
  }, []);
  const onOpenMessageActions = useCallback((request: TimelineMessageActionsRequest) => {
    setMessageActionsRequest(request);
  }, []);

  // Measure the live scroller instead of LegendList's cached `isAtEnd`: that
  // flag is only refreshed inside the list's own layout/scroll passes, so a
  // transcript short enough never to scroll keeps whatever value it was
  // initialised with and the scroll-to-bottom pill sticks around forever.
  // Silent while a reading-position restore holds the list: where it rests
  // then (its end, while the restore waits for its row) is not the reader's,
  // and a chat view told "at the end" pins it for a resizing composer, which
  // ends the restore.
  const evaluateIsAtEnd = useCallback((): boolean | null => {
    if (readingPositionHoldRef.current !== null) return null;
    const scrollNode = listRef.current?.getScrollableNode?.();
    if (!(scrollNode instanceof HTMLElement)) {
      return null;
    }
    const isAtEnd = isTimelineScrolledToEnd(scrollNode);
    onIsAtEndChange(isAtEnd);
    return isAtEnd;
  }, [listRef, onIsAtEndChange, readingPositionHoldRef]);

  const { rememberPosition } = readingPosition;
  const handleScroll = useCallback(() => {
    // A restore owns the list while it waits for its row and until that row
    // holds still; the next pass then reports the settled position.
    if (readingPositionHoldRef.current !== null) return;
    const isAtEnd = evaluateIsAtEnd();
    const scrollNode = listRef.current?.getScrollableNode?.();
    const state = listRef.current?.getState?.();
    if (scrollNode instanceof HTMLElement && isAtEnd !== null) {
      rememberPosition(state, scrollNode, isAtEnd);
    }
    if (
      scrollNode instanceof HTMLElement &&
      scrollNode.scrollTop <= 320 &&
      canLoadOlder &&
      !isLoadingOlder
    ) {
      onLoadOlder?.();
    }
    if (isAtEnd === true && manualScrollIntentRef.current) {
      manualScrollIntentRef.current = false;
      if (manualScrollIntentTimerRef.current !== null) {
        window.clearTimeout(manualScrollIntentTimerRef.current);
        manualScrollIntentTimerRef.current = null;
      }
      onUserReachedEnd?.();
    }
    if (!state || minimapItems.length === 0) {
      return;
    }

    const scrollTop = state.scroll ?? 0;
    const scrollBottom = scrollTop + (state.scrollLength ?? 0);

    for (const item of minimapItems) {
      const strip = minimapStripMap.get(item.id);
      if (!strip) {
        continue;
      }

      const rowTop = resolveTimelineRowTop(state, item.rowIndex);
      const rowHeight = resolveTimelineRowHeight(state, item.rowIndex);
      const inView =
        rowTop !== null &&
        rowTop < scrollBottom &&
        rowTop + Math.max(1, rowHeight ?? 1) > scrollTop;

      strip.dataset.inView = inView ? "true" : "false";
    }
  }, [
    canLoadOlder,
    evaluateIsAtEnd,
    isLoadingOlder,
    listRef,
    minimapItems,
    minimapStripMap,
    onLoadOlder,
    onUserReachedEnd,
    readingPositionHoldRef,
    rememberPosition,
  ]);

  const listHeader = useMemo(
    () => (
      <>
        {TIMELINE_LIST_HEADER}
        {canLoadOlder || isLoadingOlder || loadOlderError ? (
          <div className="mx-auto flex min-h-9 w-full max-w-(--chat-timeline-max-width) items-center justify-center px-3 pb-2 text-xs text-muted-foreground">
            {isLoadingOlder ? (
              <span role="status">Loading earlier history…</span>
            ) : (
              <Button size="sm" variant="ghost" onClick={onLoadOlder}>
                {loadOlderError ? "Retry earlier history" : "Load earlier history"}
              </Button>
            )}
          </div>
        ) : null}
      </>
    ),
    [canLoadOlder, isLoadingOlder, loadOlderError, onLoadOlder],
  );

  useEffect(() => {
    let removeListeners: (() => void) | null = null;
    let frame: number | null = null;

    const attach = (remainingAttempts: number) => {
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const scrollNode = listRef.current?.getScrollableNode?.();
        if (!(scrollNode instanceof HTMLElement)) {
          if (remainingAttempts > 0) attach(remainingAttempts - 1);
          return;
        }

        const contentOverflows = () => scrollNode.scrollHeight - scrollNode.clientHeight > 1;
        const viewportIsAwayFromEnd = () => !isTimelineScrolledToEnd(scrollNode);
        const breakLiveFollow = () => {
          markManualScrollIntent();
          onManualNavigation?.();
        };
        const handleWheel = (event: WheelEvent) => {
          cancelReadingRestore();
          if (!contentOverflows()) return;
          if (event.deltaY < 0) {
            // Upward navigation can only move away from the end. Do not arm
            // the "user reached end" latch: a responsive remeasurement that
            // temporarily reports the bottom must not turn live follow back
            // on after the user deliberately left it.
            onManualNavigation?.();
            return;
          }
          if (event.deltaY > 0) markManualScrollIntent();
        };
        const handleTouchMove = () => {
          cancelReadingRestore();
          markManualScrollIntent();
          if (viewportIsAwayFromEnd()) onManualNavigation?.();
        };
        const handlePointerDown = (event: PointerEvent) => {
          cancelReadingRestore();
          markManualScrollIntent();
          if (event.target === scrollNode ? contentOverflows() : viewportIsAwayFromEnd()) {
            onManualNavigation?.();
          }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
          switch (event.key) {
            case "PageUp":
            case "Home":
            case "ArrowUp":
              cancelReadingRestore();
              if (contentOverflows()) breakLiveFollow();
              break;
            case "PageDown":
            case "End":
            case "ArrowDown":
              cancelReadingRestore();
              markManualScrollIntent();
              break;
            default:
              break;
          }
        };

        scrollNode.addEventListener("wheel", handleWheel, { passive: true });
        scrollNode.addEventListener("touchmove", handleTouchMove, {
          passive: true,
        });
        scrollNode.addEventListener("pointerdown", handlePointerDown, {
          passive: true,
        });
        scrollNode.addEventListener("keydown", handleKeyDown);
        removeListeners = () => {
          scrollNode.removeEventListener("wheel", handleWheel);
          scrollNode.removeEventListener("touchmove", handleTouchMove);
          scrollNode.removeEventListener("pointerdown", handlePointerDown);
          scrollNode.removeEventListener("keydown", handleKeyDown);
        };
      });
    };

    attach(12);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      removeListeners?.();
    };
  }, [cancelReadingRestore, listRef, markManualScrollIntent, onManualNavigation]);

  useEffect(
    () => () => {
      if (manualScrollIntentTimerRef.current !== null) {
        window.clearTimeout(manualScrollIntentTimerRef.current);
      }
    },
    [],
  );

  // Also once a restore lets go of the list: a restore that settles, or one
  // the reader takes over, emits no scroll event of its own.
  useEffect(() => {
    const frame = requestAnimationFrame(handleScroll);
    return () => cancelAnimationFrame(frame);
    // `rows`, not their count: a row that changed in place can move what is in view.
  }, [handleScroll, readingPositionHold, rows]);

  // The scroller emits no event when rows grow, shrink, or finish measuring, so
  // re-check the bottom whenever LegendList republishes a content size. Without
  // this the pill survives a transcript that shrinks back under the viewport.
  useEffect(() => {
    if (!timelineViewportElement) {
      return;
    }
    const state = listRef.current?.getState?.();
    if (!state?.listen) {
      return;
    }
    const unsubscribes = [
      state.listen("totalSize", evaluateIsAtEnd),
      state.listen("headerSize", evaluateIsAtEnd),
      state.listen("footerSize", evaluateIsAtEnd),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [evaluateIsAtEnd, listRef, timelineViewportElement]);

  useEffect(() => {
    if (!timelineViewportElement) {
      return;
    }

    const columnProbe = timelineColumnProbeRef.current;
    const measure = () => {
      const viewportWidth = timelineViewportElement.getBoundingClientRect().width;
      // Without the probe, treat the column as full width so the strip stays inert.
      const contentWidth = columnProbe?.getBoundingClientRect().width ?? viewportWidth;
      const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(
        viewportWidth,
        contentWidth,
      );
      setMinimapHasPersistentGutter((current) =>
        current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
      );
      setMinimapHitStripWidth(resolveTimelineMinimapHitStripWidth(viewportWidth, contentWidth));
      // Rows wrap at a new width: remembered heights of the old one stop applying.
      onRowColumnResize();
      // A shorter viewport can turn a non-scrolling transcript into a
      // scrolling one (and back), so the pill has to be re-decided here too.
      evaluateIsAtEnd();
    };

    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(timelineViewportElement);
    if (columnProbe) observer.observe(columnProbe);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [evaluateIsAtEnd, onRowColumnResize, timelineViewportElement]);

  // The list mounts only when there is something to show (see the empty branch below).
  const showsList = rows.length > 0 || isWorking;
  // Opt-in perf marks for when the transcript actually becomes visible (LegendList keeps its rows
  // hidden until its initial scroll lands).
  useTimelineRevealMark(listRef, routeThreadKey, showsList);

  // Diagnostic: LegendList keeps its rows hidden until it decides the layout is
  // ready, and an opened thread has sometimes stayed blank until the user
  // scrolled. Once rows stop changing for a second, a transcript that is still
  // hidden (or shows no row) is reported once per mount with the list's state.
  const reportedBlankRef = useRef(false);
  useEffect(() => {
    if (reportedBlankRef.current || rows.length === 0) return;
    const timeoutId = window.setTimeout(() => {
      const scrollNode = listRef.current?.getScrollableNode?.();
      if (!(scrollNode instanceof HTMLElement)) return;
      const blank = describeBlankTimeline(scrollNode);
      if (!blank) return;
      reportedBlankRef.current = true;
      const state = listRef.current?.getState?.();
      console.warn("[MessagesTimeline] transcript still blank 1s after its rows settled", {
        routeThreadKey,
        rows: rows.length,
        ...blank,
        scrollTop: scrollNode.scrollTop,
        scrollHeight: scrollNode.scrollHeight,
        clientHeight: scrollNode.clientHeight,
        listScroll: state?.scroll,
        listScrollLength: state?.scrollLength,
        listContentLength: state?.contentLength,
        listRange: [state?.start, state?.end],
        listBufferedRange: [state?.startBuffered, state?.endBuffered],
        listIsAtEnd: state?.isAtEnd,
      });
    }, 1_000);
    return () => window.clearTimeout(timeoutId);
  }, [listRef, routeThreadKey, rows]);

  const previousRowCountRef = useRef(rows.length);
  useEffect(() => {
    const previousRowCount = previousRowCountRef.current;
    previousRowCountRef.current = rows.length;

    if (previousRowCount > 0 || rows.length === 0) {
      return;
    }

    // A restore bringing its row back owns the list. One still waiting for
    // its row keeps the list at its end without telling the chat view, which
    // would then pin the end for a resizing composer and end the wait.
    const hold = readingPositionHoldRef.current;
    if (hold?.kind === "restoring") return;
    if (hold === null) onIsAtEndChange(true);
    const frameId = window.requestAnimationFrame(() => {
      void listRef.current?.scrollToEnd?.({ animated: false });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [listRef, onIsAtEndChange, readingPositionHoldRef, rows.length]);

  // The target last brought into view (thread, message, request) and its
  // highlight timer. Rows change with every streamed delta; a target already
  // shown is never pulled back into view by them, and its highlight timer is
  // not tied to the effect, so the highlight still expires.
  const targetRevealRef = useRef<{ readonly key: string; readonly timeoutId: number } | null>(null);
  useEffect(() => {
    const revealed = targetRevealRef.current;
    if (targetMessageId === null) {
      targetRevealRef.current = null;
      setHighlightedMessageId(null);
      return;
    }

    // A page row also stands in for the blank reply its turn ended on (a fork's boundary).
    const targetRowIndex = findMessagesTimelineRowIndex(rows, targetMessageId);
    if (targetRowIndex < 0) {
      setHighlightedMessageId(null);
      return;
    }

    // A deep link's request id is always 0: the thread key tells two threads' links apart,
    // and the target turning null in between lets the same link reveal again.
    const revealKey = `${routeThreadKey}\n${targetMessageId}\n${targetMessageRequestId}`;
    if (revealed?.key === revealKey) return;
    window.clearTimeout(revealed?.timeoutId);

    setHighlightedMessageId(targetMessageRowHighlight ? targetMessageId : null);
    cancelReadingRestore();
    onManualNavigation?.();
    void listRef.current?.scrollToIndex?.({
      animated: true,
      index: targetRowIndex,
      viewPosition: 0.45,
    });

    window.requestAnimationFrame(() => {
      if (!targetMessageRowHighlight) {
        const activeSearchHit = document.querySelector<HTMLElement>(
          '[data-thread-message-search-active="true"]',
        );
        if (activeSearchHit) {
          activeSearchHit.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
          return;
        }
      }
      for (const element of document.querySelectorAll<HTMLElement>("[data-message-id]")) {
        if (element.dataset.messageId === targetMessageId) {
          element.scrollIntoView({ behavior: "smooth", block: "center" });
          break;
        }
      }
    });
    const timeoutId = window.setTimeout(() => {
      setHighlightedMessageId((current) => (current === targetMessageId ? null : current));
    }, MESSAGE_SEARCH_HIGHLIGHT_DURATION_MS);
    targetRevealRef.current = { key: revealKey, timeoutId };
  }, [
    cancelReadingRestore,
    listRef,
    onManualNavigation,
    routeThreadKey,
    rows,
    targetMessageId,
    targetMessageRequestId,
    targetMessageRowHighlight,
  ]);

  // Streaming-frequent context — rebuilt on turn-lifecycle transitions.
  const streamingState = useMemo<TimelineStreamingState>(
    () =>
      buildTimelineStreamingState({
        activeTurnInProgress,
        activeTurnId: activeTurnId ?? null,
        isWorking,
        isRevertingCheckpoint,
        openDiffTurnId,
      }),
    [activeTurnInProgress, activeTurnId, isWorking, isRevertingCheckpoint, openDiffTurnId],
  );

  // Stable context — identity preserved across streaming transitions so rows
  // that only read stable state do not re-render. Callbacks from ChatView are
  // useCallback-stable.
  const stableState = useMemo<TimelineStableState>(
    () =>
      buildTimelineStableState({
        timestampFormat,
        routeThreadKey,
        markdownCwd,
        resolvedTheme,
        workspaceRoot,
        skills,
        activeThreadEnvironmentId,
        smoothAssistantText,
        highlightedMessageId,
        threadMessageSearchQuery,
        threadMessageSearchOccurrencesByMessageId,
        activeThreadMessageSearchOccurrence,
        onRevertUserMessage,
        onUndoTurn,
        onImageExpand,
        onOpenTurnDiff,
        onCloseDiff: onCloseDiff ?? NOOP_CLOSE_DIFF,
        onOpenAgents,
        onOpenAgent,
        onOpenMessageActions,
        providerDriverKind,
        ...(onInspectContextHandoff ? { onInspectContextHandoff } : {}),
        ...(onReplyToDelegation ? { onReplyToDelegation } : {}),
        ...(offerFork ? { onForkFromMessage } : {}),
      }),
    [
      offerFork,
      onReplyToDelegation,
      onForkFromMessage,
      providerDriverKind,
      timestampFormat,
      routeThreadKey,
      markdownCwd,
      resolvedTheme,
      workspaceRoot,
      skills,
      activeThreadEnvironmentId,
      smoothAssistantText,
      highlightedMessageId,
      threadMessageSearchQuery,
      threadMessageSearchOccurrencesByMessageId,
      activeThreadMessageSearchOccurrence,
      onRevertUserMessage,
      onUndoTurn,
      onImageExpand,
      onOpenTurnDiff,
      onCloseDiff,
      onOpenAgents,
      onOpenAgent,
      onOpenMessageActions,
      onInspectContextHandoff,
    ],
  );

  // Stable renderItem — no closure deps. Row components read shared state
  // from the split timeline contexts, which propagate through LegendList's memo.
  const renderItem = useCallback(
    ({ item }: { item: MessagesTimelineRow }) => (
      <div
        className="mx-auto w-full min-w-0 max-w-(--chat-timeline-max-width) overflow-x-hidden"
        data-timeline-root="true"
      >
        <TimelineRowContent row={item} />
      </div>
    ),
    [],
  );

  // A thread with nothing to show is rendered by `ChatView` as `NewThreadHero`
  // instead of mounting this timeline; the empty branch here only covers the
  // narrow window where an optimistic send has cleared the hero but no row has
  // materialized yet, so it stays blank rather than flashing placeholder copy.
  if (!showsList) {
    return <div aria-hidden className="h-full" />;
  }

  const timeline = (
    <TimelineStableProvider value={stableState} agentPanelModel={agentPanelModel}>
      <TimelineStreamingCtx.Provider value={streamingState}>
        <WorktreeSetupTimelineCtx.Provider value={worktreeSetup}>
          <EnteringMessageIdCtx.Provider value={enteringMessageId}>
            <HtmlRenderOpenerProvider onOpenInPanel={onOpenHtmlRender}>
              <div
                ref={setTimelineViewportElement}
                className="relative h-full min-h-0"
                data-reading-position-hold={readingPosition.hold ?? undefined}
              >
                <div
                  ref={timelineColumnProbeRef}
                  aria-hidden
                  className="pointer-events-none invisible absolute inset-x-0 top-0 mx-auto h-0 max-w-(--chat-timeline-max-width)"
                />
                {/* Exactly as wide as a row: the scroller's gutter, then the row column. It
                    precedes the list, so its width is readable when the list first lays out. */}
                <div
                  aria-hidden
                  className={cn(
                    "pointer-events-none invisible absolute inset-x-0 top-0 h-0",
                    TIMELINE_SCROLLER_GUTTER_CLASS_NAME,
                  )}
                >
                  <div
                    ref={rowHeightColumnRef}
                    data-timeline-row-column-probe=""
                    className="mx-auto h-0 w-full max-w-(--chat-timeline-max-width)"
                  />
                </div>
                <LegendList<MessagesTimelineRow>
                  ref={listRef}
                  data={rows}
                  keyExtractor={keyExtractor}
                  getItemType={timelineRowItemType}
                  getEstimatedItemSize={getEstimatedItemSize}
                  onItemSizeChanged={onItemSizeChanged}
                  renderItem={renderItem}
                  // Sizes the initial container pool and the out-of-range fallback only; each
                  // row's own height comes from `getEstimatedItemSize`.
                  estimatedItemSize={56}
                  recycleItems={false}
                  initialScrollAtEnd={readingPosition.initialScrollAtEnd}
                  {...(readingPosition.alwaysRender
                    ? { alwaysRender: readingPosition.alwaysRender }
                    : {})}
                  // A restore measures its row into place; the list must not
                  // pin its end or shift content under it meanwhile.
                  maintainScrollAtEnd={liveFollowEnabled && !restoringReadingPosition}
                  maintainScrollAtEndThreshold={0.1}
                  maintainVisibleContentPosition={!restoringReadingPosition}
                  onScroll={handleScroll}
                  // The transcript scrolls without a visible scrollbar. Hiding it
                  // also removes the gutter entirely, so the content column no longer
                  // shifts when overflow appears — which is what `scrollbar-gutter:
                  // stable` used to reserve space for. `chat-transcript-viewport`
                  // fades its edges under the floating bars on a translucent
                  // window (index.css).
                  className={cn(
                    "chat-transcript-viewport h-full overflow-x-hidden overscroll-y-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                    TIMELINE_SCROLLER_GUTTER_CLASS_NAME,
                  )}
                  ListHeaderComponent={listHeader}
                  ListFooterComponent={TIMELINE_LIST_FOOTER}
                />
                <TimelineMinimap
                  hasPersistentGutter={minimapHasPersistentGutter}
                  hitStripWidth={minimapHitStripWidth}
                  items={minimapItems}
                  stripMap={minimapStripMap}
                  onSelect={(item) => {
                    cancelReadingRestore();
                    markManualScrollIntent();
                    onManualNavigation?.();
                    void listRef.current?.scrollToIndex({
                      index: item.rowIndex,
                      animated: true,
                      viewOffset: 24,
                    });
                  }}
                />
              </div>
              {messageActionsSheetReady ? (
                <LazyMessageActionsSheet
                  target={messageActionsRequest}
                  onOpenChange={(open) => {
                    if (!open) setMessageActionsRequest(null);
                  }}
                  revertDisabled={isRevertingCheckpoint || isWorking}
                  onRevert={() => {
                    if (messageActionsRequest) {
                      onRevertUserMessage(messageActionsRequest.messageId);
                    }
                  }}
                />
              ) : null}
            </HtmlRenderOpenerProvider>
          </EnteringMessageIdCtx.Provider>
        </WorktreeSetupTimelineCtx.Provider>
      </TimelineStreamingCtx.Provider>
    </TimelineStableProvider>
  );
  return (
    <EnteringSteerIdsCtx.Provider value={enteringSteerIds}>{timeline}</EnteringSteerIdsCtx.Provider>
  );
});

function keyExtractor(item: MessagesTimelineRow) {
  return item.id;
}

interface TimelinePositionState {
  readonly scroll?: number;
  readonly scrollLength?: number;
  readonly positionAtIndex?: (index: number) => number | undefined;
  readonly sizeAtIndex?: (index: number) => number | undefined;
}

/**
 * Why a laid-out transcript shows nothing, or null when it shows rows. A
 * collapsed scroller (a hidden pane) is not reported.
 */
function describeBlankTimeline(
  scrollNode: HTMLElement,
): { readonly hidden: boolean; readonly mountedRows: number; readonly rowsInView: number } | null {
  const viewport = scrollNode.getBoundingClientRect();
  if (viewport.height <= 0) return null;
  const rowElements = scrollNode.querySelectorAll<HTMLElement>("[data-timeline-root]");
  let hidden = false;
  for (let node = rowElements[0]?.parentElement ?? null; node && node !== scrollNode;) {
    if (node.style.opacity === "0") hidden = true;
    node = node.parentElement;
  }
  let rowsInView = 0;
  for (const element of rowElements) {
    const box = element.getBoundingClientRect();
    if (box.height > 0 && box.bottom > viewport.top && box.top < viewport.bottom) rowsInView += 1;
  }
  if (!hidden && rowsInView > 0) return null;
  return { hidden, mountedRows: rowElements.length, rowsInView };
}

function resolveTimelineRowTop(state: TimelinePositionState, rowIndex: number): number | null {
  const top = state.positionAtIndex?.(rowIndex);
  return typeof top === "number" && Number.isFinite(top) ? top : null;
}

function resolveTimelineRowHeight(state: TimelinePositionState, rowIndex: number): number | null {
  const height = state.sizeAtIndex?.(rowIndex);
  return typeof height === "number" && Number.isFinite(height) ? height : null;
}

function timelineMinimapEventTargetsPreview(target: EventTarget): boolean {
  return target instanceof Element && target.closest("[data-minimap-preview]") !== null;
}

function TimelineMinimap({
  hasPersistentGutter,
  hitStripWidth,
  items,
  stripMap,
  onSelect,
}: {
  hasPersistentGutter: boolean;
  hitStripWidth: number;
  items: ReadonlyArray<TimelineMinimapItem>;
  stripMap: Map<string, HTMLSpanElement>;
  onSelect: (item: TimelineMinimapItem) => void;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex < items.length ? activeIndex : null;
  const activeItem = resolvedActiveIndex === null ? null : (items[resolvedActiveIndex] ?? null);
  const activeTopPercent =
    resolvedActiveIndex === null
      ? 0
      : resolveTimelineMinimapTopPercent(resolvedActiveIndex, items.length);
  const activeTooltipTranslate =
    resolvedActiveIndex === null
      ? "-50%"
      : resolvedActiveIndex === 0
        ? "0%"
        : resolvedActiveIndex === items.length - 1
          ? "-100%"
          : "-50%";

  const resolveActiveIndexFromPointer = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      return resolveTimelineMinimapIndexFromPointer({
        itemCount: items.length,
        railTop: rect.top,
        railHeight: rect.height,
        pointerY: event.clientY,
      });
    },
    [items.length],
  );

  const updateActiveIndexFromPointer = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      setActiveIndex(resolveActiveIndexFromPointer(event));
    },
    [resolveActiveIndexFromPointer],
  );

  const moveActiveIndex = useCallback(
    (delta: number) => {
      setActiveIndex((current) => {
        const base = current ?? 0;
        return Math.max(0, Math.min(items.length - 1, base + delta));
      });
    },
    [items.length],
  );

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS) {
    return null;
  }

  return (
    <div
      className="group/minimap pointer-events-none absolute inset-y-0 left-0 z-40 hidden w-18 opacity-100 [@media(pointer:fine)]:block"
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
      data-testid="timeline-minimap"
    >
      <div className="relative h-full w-full select-none">
        <button
          aria-label={`Jump to message: ${activeItem?.userText ?? "User message"}`}
          className={cn(
            "absolute top-1/2 left-3 -translate-y-1/2 cursor-pointer bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
            hitStripWidth > 0 ? "pointer-events-auto" : "pointer-events-none",
          )}
          data-testid="timeline-minimap-hit-strip"
          onBlur={() => setActiveIndex(null)}
          onClick={(event) => {
            if (timelineMinimapEventTargetsPreview(event.target)) {
              return;
            }
            const nextIndex = resolveActiveIndexFromPointer(event);
            const nextItem = nextIndex === null ? null : (items[nextIndex] ?? null);
            if (nextItem) {
              onSelect(nextItem);
            }
            event.currentTarget.blur();
          }}
          onFocus={() => setActiveIndex((current) => current ?? 0)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              moveActiveIndex(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              moveActiveIndex(-1);
            } else if (event.key === "Home") {
              event.preventDefault();
              setActiveIndex(0);
            } else if (event.key === "End") {
              event.preventDefault();
              setActiveIndex(items.length - 1);
            } else if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (activeItem) {
                onSelect(activeItem);
              }
            }
          }}
          onMouseDown={(event) => {
            if (!timelineMinimapEventTargetsPreview(event.target)) {
              event.preventDefault();
            }
          }}
          onMouseLeave={() => setActiveIndex(null)}
          onMouseMove={updateActiveIndexFromPointer}
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            width: resolveTimelineMinimapInteractiveWidth(hitStripWidth, activeItem !== null),
          }}
          type="button"
        >
          <span aria-hidden="true" className="absolute top-0 left-3 h-full w-px bg-border/15" />
          {items.map((item, index) => {
            const activeDistance =
              resolvedActiveIndex === null ? null : Math.abs(index - resolvedActiveIndex);

            return (
              <span
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute left-0 h-0.5 -translate-y-1/2 rounded-full bg-muted-foreground/35 transition-[background-color,width] duration-150 data-[in-view=true]:bg-foreground/90",
                  activeDistance === 0
                    ? "w-6 bg-muted-foreground/75"
                    : activeDistance === 1
                      ? "w-4"
                      : activeDistance === 2
                        ? "w-2.5"
                        : "w-2",
                )}
                data-in-view="false"
                data-minimap-message-id={item.id}
                data-minimap-strip
                key={item.id}
                ref={(node) => {
                  if (node) {
                    stripMap.set(item.id, node);
                  } else {
                    stripMap.delete(item.id);
                  }
                }}
                style={{
                  top: `${resolveTimelineMinimapTopPercent(index, items.length)}%`,
                }}
              />
            );
          })}
          {activeItem ? (
            <span
              className="pointer-events-auto absolute left-8 w-80 cursor-text select-text"
              data-minimap-preview
              onMouseMove={(event) => event.stopPropagation()}
              style={{
                top: `${activeTopPercent}%`,
                transform: `translateY(${activeTooltipTranslate})`,
              }}
            >
              <span className="selection-glass-surface block rounded-xl border p-3 text-left text-popover-foreground">
                <span className="block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium leading-5">
                  {activeItem.userText ?? "User message"}
                </span>
                {activeItem.assistantText ? (
                  <span
                    className="mt-1 max-h-[3.75rem] overflow-hidden text-muted-foreground text-sm leading-5"
                    style={{
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: 3,
                    }}
                  >
                    {activeItem.assistantText}
                  </span>
                ) : null}
              </span>
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TimelineRowContent — the actual row component
// ---------------------------------------------------------------------------

type TimelineWorkEntry = Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"][number];
type TimelineRow = MessagesTimelineRow;

const EMPTY_PROVIDER_CATALOG: ReadonlyArray<ModelSwitchCatalogProvider> = [];

function selectProviderCatalog(
  config: ServerConfig | null,
): ReadonlyArray<ModelSwitchCatalogProvider> {
  return config?.providers ?? EMPTY_PROVIDER_CATALOG;
}

/**
 * Token streaming lands text in network clumps that the reveal smooths. Paragraph and
 * whole-message releases are finished blocks, so they appear at once (and fade in). Nodes
 * that predate the modes stream as before.
 */
function selectSmoothsAssistantText(config: ServerConfig | null): boolean {
  if (config?.environment.capabilities.responseStreamingModes !== true) return true;
  return config.settings.responseStreamingMode === "token";
}

function renderChapterEntryPanel(entry: TimelineWorkEntry, panelId: string) {
  return (
    <WorkEntryExpandedPanel
      workEntry={entry}
      panelId={panelId}
      headingLabel={toolWorkEntryHeading(entry)}
    />
  );
}

function TimelineRowContent({ row }: { row: TimelineRow }) {
  const [agentFoldOpen, setAgentFoldOpen] = useState(false);
  // This row renderer reads both contexts (it depends on streaming + stable
  // fields), so it re-renders on streaming transitions as before. The merged
  // object is local — it does not propagate through any context boundary.
  const ctx = { ...use(TimelineStableCtx), ...use(TimelineStreamingCtx) };
  const enteringMessageId = use(EnteringMessageIdCtx);
  const enteringSteerIds = use(EnteringSteerIdsCtx);
  // Phone tier: long-press on a message bubble opens the message action
  // sheet with the same copy/revert actions as the desktop hover row.
  const isPhoneTier = usePresentationTier() === "phone";
  // Another chat's message (an agent's, or a delegated task's result) sits between the
  // person's and the agent's. The frozen phone tier keeps its one-line fold.
  const interThread =
    row.kind === "message" && !isPhoneTier ? interThreadMessageOf(row.message) : null;
  // Ryco's own wakes (and, on the phone tier, other chats') read as one line until opened.
  const agentFold =
    row.kind === "message" && interThread === null ? agentMessageFoldOf(row.message) : null;
  const messageLongPress = useLongPress(
    () => {
      if (row.kind !== "message") return;
      if (row.message.role === "user") {
        const displayedUserMessage = deriveDisplayedUserMessageContext(row.message.text);
        const copyText = displayedUserMessage.copyText ?? null;
        const canRevert = typeof row.revertTurnCount === "number";
        // No actions apply (nothing to copy, no checkpoint): open no sheet.
        if (copyText === null && !canRevert) return;
        ctx.onOpenMessageActions({
          messageId: row.message.id,
          role: "user",
          copyText,
          canRevert,
        });
        return;
      }
      if (row.message.role !== "assistant") return;
      const assistantCopyState = resolveAssistantRowCopyState(row, ctx);
      const copyText = assistantCopyState.visible ? (assistantCopyState.text ?? null) : null;
      // A streaming or copy-ineligible response has no actions: open no sheet.
      if (copyText === null) return;
      ctx.onOpenMessageActions({
        messageId: row.message.id,
        role: "assistant",
        copyText,
        canRevert: false,
      });
    },
    { disabled: !isPhoneTier || row.kind !== "message" },
  );
  // A message row, or the page row standing in for its turn's blank reply.
  const highlightable = row.kind === "message" || row.kind === "html-render";
  const isHighlightedMessage =
    highlightable && timelineRowShowsMessage(messagesOfTimelineRow(row), ctx.highlightedMessageId);
  const messageSearchOccurrences =
    row.kind === "message"
      ? ctx.threadMessageSearchOccurrencesByMessageId.get(row.message.id)
      : undefined;
  const chapterMessageId = row.kind === "chapter" ? (row.message?.id ?? null) : null;
  const chapterSearchOccurrences = chapterMessageId
    ? ctx.threadMessageSearchOccurrencesByMessageId.get(chapterMessageId)
    : undefined;
  const chapterSearchHighlight =
    chapterMessageId !== null &&
    chapterSearchOccurrences !== undefined &&
    chapterSearchOccurrences.length > 0 &&
    ctx.threadMessageSearchQuery.trim().length > 0
      ? {
          query: ctx.threadMessageSearchQuery,
          activeOccurrenceIndex:
            ctx.activeThreadMessageSearchOccurrence?.messageId === chapterMessageId
              ? ctx.activeThreadMessageSearchOccurrence.messageOccurrenceIndex
              : null,
        }
      : undefined;
  const messageSearchHighlight =
    row.kind === "message" &&
    messageSearchOccurrences !== undefined &&
    messageSearchOccurrences.length > 0 &&
    ctx.threadMessageSearchQuery.trim().length > 0
      ? {
          query: ctx.threadMessageSearchQuery,
          activeOccurrenceIndex:
            ctx.activeThreadMessageSearchOccurrence?.messageId === row.message.id
              ? ctx.activeThreadMessageSearchOccurrence.messageOccurrenceIndex
              : null,
        }
      : undefined;

  return (
    <div
      className={cn(
        row.kind === "work" || row.kind === "chapter"
          ? row.kind === "chapter"
            ? null
            : "pb-0.5"
          : row.kind === "work-toggle" ||
              row.kind === "html-render" ||
              (row.kind === "message" &&
                row.message.role === "assistant" &&
                !row.showAssistantCopyButton)
            ? "pb-2"
            : "pb-4",
        highlightable
          ? "scroll-mt-12 rounded-xl transition-[background-color,box-shadow] duration-500"
          : null,
        isHighlightedMessage ? "bg-primary/10 ring-1 ring-primary/30" : null,
        (row.kind === "message" && row.message.role === "assistant") ||
          (row.kind === "html-render" && row.forkFrom !== undefined)
          ? "group/assistant"
          : null,
        row.kind === "message" && row.message.id === enteringMessageId
          ? "worktree-setup-enter"
          : null,
      )}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={row.kind === "message" ? row.message.id : undefined}
      data-message-highlighted={isHighlightedMessage ? "true" : undefined}
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.kind === "work" && <WorkGroupSection groupedEntries={row.groupedEntries} />}
      {row.kind === "work-toggle" && <WorkGroupToggleTimelineRow row={row} />}
      {row.kind === "turn-fold" && <TurnFoldTimelineRow row={row} />}
      {row.kind === "chapter" && (
        <WorkChapterRow
          row={row}
          routeThreadKey={ctx.routeThreadKey}
          workspaceRoot={ctx.workspaceRoot}
          markdownCwd={ctx.markdownCwd}
          environmentId={ctx.activeThreadEnvironmentId}
          skills={ctx.skills}
          searchHighlight={chapterSearchHighlight}
          smoothStreaming={ctx.smoothAssistantText}
          renderEntryPanel={renderChapterEntryPanel}
        />
      )}

      {row.kind === "context-compaction" && (
        <ContextCompactionMarkerRow createdAt={row.createdAt} label={row.marker.label} />
      )}

      {row.kind === "context-handoff" && (
        <ContextHandoffMarkerRow
          marker={row.marker}
          {...(ctx.onInspectContextHandoff ? { onInspect: ctx.onInspectContextHandoff } : {})}
        />
      )}

      {row.kind === "model-switch" && <ModelSwitchMarkerRow description={row.description} />}

      {row.kind === "integration-action" && (
        <IntegrationActionRow
          integration={row.integration}
          label={row.label}
          createdAt={row.createdAt}
        />
      )}

      {row.kind === "fork-origin" && !isPhoneTier && (
        <ForkOriginMarkerRow marker={row.marker} environmentId={ctx.activeThreadEnvironmentId} />
      )}

      {row.kind === "user-input-exchange" && (
        <UserInputExchangeRow exchange={row.exchange} timestampFormat={ctx.timestampFormat} />
      )}

      {row.kind === "message" && interThread !== null ? (
        <InterThreadMessageRow
          message={row.message}
          inter={interThread}
          environmentId={ctx.activeThreadEnvironmentId}
          threadId={parseScopedThreadKey(ctx.routeThreadKey)?.threadId}
          onReplyToDelegation={ctx.onReplyToDelegation}
        />
      ) : null}

      {row.kind === "message" && row.message.role === "user" && agentFold && !agentFoldOpen ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="flex min-w-0 max-w-[80%] items-center gap-2 rounded-xl border border-border/60 px-3 py-1.5 text-left text-muted-foreground text-xs transition-colors hover:bg-foreground/5"
            aria-expanded={false}
            data-agent-message-fold={agentFold.kind}
            onClick={() => setAgentFoldOpen(true)}
          >
            <BotIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="shrink-0 font-medium text-foreground/80">{agentFold.label}</span>
            {agentFold.summary ? (
              <span className="min-w-0 truncate">{agentFold.summary}</span>
            ) : null}
            <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {row.kind === "message" && row.message.role === "user" && agentFold && agentFoldOpen ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="mb-1 flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground"
            aria-expanded={true}
            onClick={() => setAgentFoldOpen(false)}
          >
            <BotIcon className="size-3.5" aria-hidden="true" />
            {agentFold.label}
            <ChevronDownIcon className="size-3.5 rotate-180" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {row.kind === "message" &&
        row.message.role === "user" &&
        interThread === null &&
        (!agentFold || agentFoldOpen) &&
        (() => {
          const userImages = row.message.attachments ?? [];
          const textPreview = messageTextPreviewProps(
            row,
            ctx.activeThreadEnvironmentId,
            ctx.routeThreadKey,
          );
          const displayedUserMessage = deriveDisplayedUserMessageForTier(
            row.message.text,
            isPhoneTier ? "phone" : "desktop",
          );
          const terminalContexts = displayedUserMessage.contexts;
          const fileReferences = displayedUserMessage.fileReferences;
          const browserElements = displayedUserMessage.browserElements;
          const hasUserMessageBody =
            displayedUserMessage.visibleText.trim().length > 0 ||
            terminalContexts.length > 0 ||
            displayedUserMessage.quotes.length > 0;
          const canRevertAgentWork = typeof row.revertTurnCount === "number";
          const startedBy = startingIntegrationOf(row.message);
          const steerJoin = row.steer;
          return (
            <UserMessageFrame join={steerJoin} entering={enteringSteerIds.has(row.id)}>
              <div
                className={cn(
                  "group flex min-w-0 max-w-[80%] flex-col items-end",
                  steerJoin && "steer-message",
                )}
              >
                {startedBy ? <StartedByIntegration integration={startedBy} /> : null}
                <div
                  className={cn(
                    "relative rounded-2xl rounded-br-sm px-3 py-2 transition-[background-color,box-shadow] duration-200",
                    steerJoin
                      ? // Quieter than a message that starts a turn: this one joins work in flight.
                        "bg-foreground/5 ring-1 ring-foreground/8 group-hover:bg-foreground/8"
                      : "bg-foreground/8 shadow-md/5 group-hover:bg-foreground/10 group-hover:shadow-lg/8",
                  )}
                  {...messageLongPress}
                >
                  <MessageAttachments
                    attachments={userImages}
                    variant="user"
                    onImageExpand={ctx.onImageExpand}
                    environmentId={ctx.activeThreadEnvironmentId}
                    threadId={parseScopedThreadKey(ctx.routeThreadKey)?.threadId}
                    messageId={row.message.id}
                  />
                  {fileReferences.length > 0 || browserElements.length > 0 ? (
                    <div
                      className={cn("flex flex-wrap gap-1", hasUserMessageBody && "mb-1")}
                      data-user-message-file-references="true"
                    >
                      {browserElements.map((element) => (
                        <BrowserElementChip
                          key={browserElementReferenceKey(element)}
                          element={element}
                        />
                      ))}
                      {fileReferences.map((reference) => (
                        <FileReferenceChip
                          key={fileReferenceKey(reference)}
                          reference={reference}
                          theme={ctx.resolvedTheme}
                        />
                      ))}
                    </div>
                  ) : null}
                  {hasUserMessageBody && (
                    <QuoteCitationContext
                      value={
                        isPhoneTier
                          ? null
                          : {
                              quotes: displayedUserMessage.quotes,
                              currentThreadKey: ctx.routeThreadKey,
                            }
                      }
                    >
                      <UserMessageQuotes
                        text={displayedUserMessage.visibleText}
                        quotes={displayedUserMessage.quotes}
                      >
                        <UserMessageBody
                          cwd={ctx.markdownCwd}
                          environmentId={ctx.activeThreadEnvironmentId}
                          text={displayedUserMessage.visibleText}
                          terminalContexts={terminalContexts}
                          skills={ctx.skills}
                          searchHighlight={messageSearchHighlight}
                        />
                      </UserMessageQuotes>
                    </QuoteCitationContext>
                  )}
                  {textPreview ? <MessageTextPreviewSlot {...textPreview} /> : null}
                </div>
                <div className="mt-1 flex items-center justify-end gap-2">
                  <div className="flex items-center gap-1.5 opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100 phone:opacity-100">
                    {displayedUserMessage.copyText &&
                      (textPreview ? (
                        <MessageTextPreviewSlot
                          {...textPreview}
                          className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                          toCopyText={userMessageCopyText}
                        />
                      ) : (
                        <MessageCopyButton
                          text={displayedUserMessage.copyText}
                          size="icon-xs"
                          variant="ghost"
                          className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                          ariaLabel="Copy message"
                        />
                      ))}
                    {canRevertAgentWork && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                        disabled={ctx.isRevertingCheckpoint || ctx.isWorking}
                        onClick={() => ctx.onRevertUserMessage(row.message.id)}
                        title={EDIT_FROM_HERE_COPY.action}
                        aria-label={EDIT_FROM_HERE_COPY.action}
                      >
                        <Undo2Icon className="size-3" />
                      </Button>
                    )}
                  </div>
                  <UserMessageMeta messageId={row.message.id}>
                    <p className="flex items-center justify-end gap-1 text-right text-[11px] text-muted-foreground/50">
                      {steerJoin ? (
                        <CornerDownRightIcon
                          className="size-3 text-muted-foreground/60"
                          aria-hidden
                        />
                      ) : null}
                      <span>
                        {row.message.dispatchMode === "steer" ? "Steered · " : ""}
                        {formatTimestamp(row.message.createdAt, ctx.timestampFormat)}
                      </span>
                    </p>
                  </UserMessageMeta>
                </div>
              </div>
            </UserMessageFrame>
          );
        })()}

      {row.kind === "message" &&
        row.message.role === "assistant" &&
        (() => {
          const messageText =
            row.message.text ||
            (row.message.streaming || row.message.attachments?.length ? "" : "(empty response)");
          const assistantResponseStillInProgress = resolveAssistantRowInProgress(row, ctx);
          const textPreview = messageTextPreviewProps(
            row,
            ctx.activeThreadEnvironmentId,
            ctx.routeThreadKey,
          );
          const assistantCopyState = resolveAssistantRowCopyState(row, ctx);
          // The phone tier is frozen: its rows never carry the fork action.
          const forkFrom =
            ctx.onForkFromMessage !== undefined && !isPhoneTier && !assistantResponseStillInProgress
              ? row.forkFrom
              : undefined;
          const canForkReply = forkFrom !== undefined;
          return (
            <>
              <div className="min-w-0 px-1 py-0.5" {...messageLongPress}>
                <div
                  tabIndex={-1}
                  data-selection-message-id={
                    assistantResponseStillInProgress ? undefined : row.message.id
                  }
                >
                  <StreamedMessageMarkdown
                    routeThreadKey={ctx.routeThreadKey}
                    streamingMessageId={row.message.streaming ? row.message.id : null}
                    allowTerminalInsertion
                    text={messageText}
                    cwd={ctx.markdownCwd}
                    environmentId={ctx.activeThreadEnvironmentId}
                    isStreaming={assistantResponseStillInProgress}
                    smoothStreaming={ctx.smoothAssistantText}
                    skills={ctx.skills}
                    searchHighlight={messageSearchHighlight}
                  />
                </div>
                {textPreview ? <MessageTextPreviewSlot {...textPreview} /> : null}
                <MessageAttachments
                  attachments={row.message.attachments ?? []}
                  onImageExpand={ctx.onImageExpand}
                  environmentId={ctx.activeThreadEnvironmentId}
                  threadId={parseScopedThreadKey(ctx.routeThreadKey)?.threadId}
                  messageId={row.message.id}
                  messageRole={row.message.role}
                />
                {!assistantResponseStillInProgress && row.turnHtmlRenders && (
                  <HtmlRenderCards
                    environmentId={ctx.activeThreadEnvironmentId}
                    threadId={parseScopedThreadKey(ctx.routeThreadKey)?.threadId}
                    renders={row.turnHtmlRenders}
                    appearance={ctx.resolvedTheme}
                    // A turn's pages are on this thread's agent's messages.
                    onAgentMessages
                  />
                )}
                {!assistantResponseStillInProgress && (
                  <AssistantChangedFilesSection
                    turnSummary={row.assistantTurnDiffSummary}
                    undoTurnCount={row.assistantUndoTurnCount}
                    routeThreadKey={ctx.routeThreadKey}
                    resolvedTheme={ctx.resolvedTheme}
                    openDiffTurnId={ctx.openDiffTurnId}
                    onOpenTurnDiff={ctx.onOpenTurnDiff}
                    onCloseDiff={ctx.onCloseDiff}
                  />
                )}
                <div className="mt-1.5 flex items-center gap-2">
                  <p className="text-[10px] text-muted-foreground/30">
                    {row.message.streaming ? (
                      <LiveMessageMeta
                        createdAt={row.message.createdAt}
                        durationStart={row.durationStart}
                        timestampFormat={ctx.timestampFormat}
                      />
                    ) : (
                      formatMessageMeta(
                        row.message.createdAt,
                        formatElapsed(row.durationStart, row.message.completedAt),
                        ctx.timestampFormat,
                      )
                    )}
                  </p>
                  {assistantCopyState.visible || canForkReply ? (
                    <div className="flex items-center gap-1.5 opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover/assistant:opacity-100 has-[[data-reading=true]]:opacity-100 phone:opacity-100">
                      {assistantCopyState.visible && !row.message.streaming && !isPhoneTier ? (
                        <ReadAloudButton
                          messageKey={readAloudKey(ctx.routeThreadKey, row.message.id)}
                          markdown={assistantCopyState.text ?? ""}
                          className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                        />
                      ) : null}
                      {assistantCopyState.visible ? (
                        textPreview ? (
                          <MessageTextPreviewSlot
                            {...textPreview}
                            className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                            ariaLabel="Copy response"
                            toCopyText={identityText}
                          />
                        ) : (
                          <MessageCopyButton
                            text={assistantCopyState.text ?? ""}
                            size="icon-xs"
                            variant="ghost"
                            className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
                            ariaLabel="Copy response"
                          />
                        )
                      ) : null}
                      {forkFrom ? (
                        <ForkFromReplyButton
                          request={forkFrom}
                          disabled={ctx.isRevertingCheckpoint}
                          onFork={ctx.onForkFromMessage}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </>
          );
        })()}

      {row.kind === "proposed-plan" && (
        <div className="min-w-0 px-1 py-0.5">
          <ProposedPlanCard
            planMarkdown={row.proposedPlan.planMarkdown}
            environmentId={ctx.activeThreadEnvironmentId}
            cwd={ctx.markdownCwd}
            workspaceRoot={ctx.workspaceRoot}
          />
        </div>
      )}

      {row.kind === "html-render" && (
        // The reply column, so the page's left edge lines up with reply text.
        <div className="min-w-0 px-1">
          <HtmlRenderFrame
            // A row reused for another page must not keep the first page's frame.
            key={row.attachment.id}
            environmentId={ctx.activeThreadEnvironmentId}
            threadId={parseScopedThreadKey(ctx.routeThreadKey)?.threadId}
            messageId={row.messageId}
            attachment={row.attachment}
            htmlRender={row.htmlRender}
            // A render row is a page on this thread's agent's message.
            canSendMessages={canHtmlRenderSendFromMessage({ role: "assistant" }, row.attachment)}
          />
          {!(
            ctx.activeTurnInProgress &&
            ctx.activeTurnId !== null &&
            row.assistantTurnDiffSummary?.turnId === ctx.activeTurnId
          ) && (
            <AssistantChangedFilesSection
              turnSummary={row.assistantTurnDiffSummary}
              undoTurnCount={row.assistantUndoTurnCount}
              routeThreadKey={ctx.routeThreadKey}
              resolvedTheme={ctx.resolvedTheme}
              openDiffTurnId={ctx.openDiffTurnId}
              onOpenTurnDiff={ctx.onOpenTurnDiff}
              onCloseDiff={ctx.onCloseDiff}
            />
          )}
          {/* A turn that ended on its pages forks from here (never on the frozen phone tier). */}
          {row.forkFrom && ctx.onForkFromMessage && !isPhoneTier ? (
            <div className="mt-1.5 flex items-center gap-1.5 opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover/assistant:opacity-100">
              <ForkFromReplyButton
                request={row.forkFrom}
                disabled={ctx.isRevertingCheckpoint}
                onFork={ctx.onForkFromMessage}
              />
            </div>
          ) : null}
        </div>
      )}

      {row.kind === "working" && <PendingWorkingTimelineRow row={row} />}
    </div>
  );
}

// The settled turn's disclosure and its live twin share one label tone and
// size, so a turn folding shut is a status change rather than a change of
// shape. While the turn runs, the provider's mark turns slowly beside it.
const TURN_FOLD_LABEL_CLASS_NAME = "text-[13px] text-muted-foreground/70 tabular-nums";

function TurnFoldMark({ running }: { running: boolean }) {
  const { providerDriverKind } = use(TimelineStableCtx);
  if (!running) return null;
  const Mark = providerDriverKind ? PROVIDER_ICON_BY_PROVIDER[providerDriverKind] : undefined;
  return Mark ? (
    // The wrappers spin, not the icons: an SVG cannot rotate on the compositor (`ui/spinner`).
    <span aria-hidden className="turn-fold-mark flex size-3.5 shrink-0">
      <Mark className="size-3.5" />
    </span>
  ) : (
    <span aria-hidden className="flex size-3.5 shrink-0 animate-spin text-muted-foreground/60">
      <svg
        viewBox="0 0 16 16"
        className="size-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        <circle cx="8" cy="8" r="6" opacity=".25" />
        <path d="M8 2a6 6 0 0 1 6 6" />
      </svg>
    </span>
  );
}

function TurnFoldTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "turn-fold" }> }) {
  const { routeThreadKey } = use(TimelineStableCtx);
  const setExpanded = useUiStateStore((store) => store.setThreadTurnFoldExpanded);
  const running = row.status === "running";

  return (
    <div className="pt-1 pb-1" data-turn-fold-status={row.status}>
      <button
        type="button"
        aria-expanded={row.expanded}
        onClick={() => setExpanded(routeThreadKey, row.foldId, !row.expanded)}
        className={cn(
          TURN_FOLD_LABEL_CLASS_NAME,
          "-mx-2 flex h-[30px] w-[calc(100%+1rem)] cursor-pointer select-none items-center gap-2 rounded-lg px-2 text-left transition-colors duration-200 hover:bg-accent/50 hover:text-muted-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        )}
      >
        <TurnFoldMark running={running} />
        <span className="min-w-0 truncate">
          {running ? (
            <>
              <span className="shimmer thinking-status-shimmer">Working</span>
              {row.durationStart ? (
                <span className="ml-1.5 text-muted-foreground/50">
                  <WorkingTimer createdAt={row.durationStart} />
                </span>
              ) : null}
            </>
          ) : (
            (row.label ?? "Worked")
          )}
        </span>
        <span className="flex-1" />
        <DisclosureChevron open={row.expanded} className="text-muted-foreground/55" />
      </button>
    </div>
  );
}

/**
 * The live twin of a settled turn's "Worked for …" disclosure before anything
 * has streamed: the same header counting up, with a pulsing chapter node and a
 * "Thinking" line so an agent that has not emitted yet reads as busy.
 */
function PendingWorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const worktreeSetup = use(WorktreeSetupTimelineCtx);
  if (worktreeSetup) return <WorktreeLaunchWorkingRow row={row} setup={worktreeSetup} />;
  return (
    <div className="pt-1 pb-2">
      <div className={cn(TURN_FOLD_LABEL_CLASS_NAME, "flex h-[30px] items-center gap-2")}>
        <TurnFoldMark running />
        <span>
          <span className="shimmer thinking-status-shimmer">Working</span>
          {row.createdAt ? (
            <span className="ml-1.5 text-muted-foreground/50">
              <WorkingTimer createdAt={row.createdAt} />
            </span>
          ) : null}
        </span>
      </div>
      <div className="relative flex h-[30px] items-center pl-[26px] text-[13px] text-muted-foreground/70">
        <span
          aria-hidden
          className="chapter-node-live absolute top-[10px] left-[2.5px] size-2.5 rounded-full bg-background shadow-[inset_0_0_0_1.5px_var(--color-foreground)]"
        />
        <span className="shimmer thinking-status-shimmer">Thinking</span>
      </div>
    </div>
  );
}

// A thread view that mounts this soon after the hand-off (it replaces the
// draft's view) plays the hand-off from the setup state instead of past it.
const WORKTREE_HANDOFF_REPLAY_MS = 1_000;
// The card unfolds on send; a view mounted later shows it as it is.
const WORKTREE_SEND_UNFOLD_MS = 600;
// A finished setup script's chip shows its outcome this long, then fades.
const SETUP_SCRIPT_CHIP_HOLD_MS = 1_500;
const SETUP_SCRIPT_CHIP_FADE_MS = 300;

/** Holds the first state through one painted frame, so a transition can start from it. */
function usePaintedOnce(): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setPainted(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);
  return painted;
}

function WorktreeForkGlyph() {
  return (
    <svg
      aria-hidden
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="6" cy="5" r="2.2" />
      <circle cx="18" cy="5" r="2.2" />
      <circle cx="6" cy="19" r="2.2" />
      <path d="M6 7.2v9.6M18 7.2v2.3a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3" />
    </svg>
  );
}

function SetupScriptChip({
  chip,
  onOpenTerminal,
}: {
  chip: WorktreeSetupScriptChip;
  onOpenTerminal: ((terminalId: string) => void) | undefined;
}) {
  const finishedAtMs = chip.finishedAt === null ? null : Date.parse(chip.finishedAt);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (finishedAtMs === null) return;
    const timers = [
      SETUP_SCRIPT_CHIP_HOLD_MS,
      SETUP_SCRIPT_CHIP_HOLD_MS + SETUP_SCRIPT_CHIP_FADE_MS,
    ]
      .map((at) => finishedAtMs + at - Date.now())
      .filter((delay) => delay > 0)
      .map((delay) => window.setTimeout(() => setNowMs(Date.now()), delay));
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [finishedAtMs]);
  const sinceFinishedMs = finishedAtMs === null ? null : nowMs - finishedAtMs;
  if (
    sinceFinishedMs !== null &&
    sinceFinishedMs >= SETUP_SCRIPT_CHIP_HOLD_MS + SETUP_SCRIPT_CHIP_FADE_MS
  ) {
    return null;
  }
  const terminalId = chip.terminalId;
  return (
    <button
      type="button"
      className="worktree-setup-chip ml-auto inline-flex cursor-pointer items-center gap-[5px] rounded-full border border-border bg-background px-2 py-0.5 text-[11.5px] text-muted-foreground hover:text-foreground disabled:cursor-default"
      style={{
        opacity: sinceFinishedMs !== null && sinceFinishedMs >= SETUP_SCRIPT_CHIP_HOLD_MS ? 0 : 1,
      }}
      disabled={terminalId === null || !onOpenTerminal}
      onClick={terminalId ? () => onOpenTerminal?.(terminalId) : undefined}
      aria-label={`Setup script ${chip.name}: ${chip.status}`}
    >
      <span key={chip.status} className="worktree-setup-pop grid place-items-center">
        {chip.status === "running" ? (
          <SetupRunningGlyph />
        ) : chip.status === "failed" ? (
          <span className="text-destructive">
            <SetupFailedGlyph />
          </span>
        ) : (
          <SetupDoneGlyph />
        )}
      </span>
      <span>{chip.name}</span>
    </button>
  );
}

/**
 * The working row of a first send that sets up a worktree. One header carries
 * the whole wait: it reads "Setting up worktree…" above the stage card from the
 * send on, then rolls in place to "Working" when the agent takes over while
 * its timer keeps counting from the send. The card folds away, a setup script
 * still running shrinks to a chip, and the reserved row below becomes
 * "Thinking". Nothing above the reply moves.
 */
function WorktreeLaunchWorkingRow({
  row,
  setup,
}: {
  row: Extract<TimelineRow, { kind: "working" }>;
  setup: WorktreeSetupTimelineState;
}) {
  const { launch, actions } = setup;
  const settingUp = isWorktreeLaunchSettingUp(launch);
  const failed = launch.phase === "failed";
  const [motion] = useState(() => {
    const nowMs = Date.now();
    if (isReducedMotionEffective()) return "none" as const;
    if (
      launch.phase === "handed-off" &&
      launch.handedOffAtMs !== null &&
      nowMs - launch.handedOffAtMs < WORKTREE_HANDOFF_REPLAY_MS
    ) {
      return "replay-handoff" as const;
    }
    if (settingUp && nowMs - launch.startedAtMs < WORKTREE_SEND_UNFOLD_MS) return "unfold" as const;
    return "none" as const;
  });
  const painted = usePaintedOnce();
  const showsSetup = settingUp || (motion === "replay-handoff" && !painted);
  const cardOpen = (showsSetup || failed) && !(motion === "unfold" && !painted);
  // The row once showed the setup, so "Thinking" arrives as the hand-off.
  const [hadSetup, setHadSetup] = useState(showsSetup);
  if (showsSetup && !hadSetup) setHadSetup(true);

  const label = failed
    ? "Worktree setup failed"
    : launch.phase === "cancelling"
      ? "Cancelling setup…"
      : showsSetup
        ? "Setting up worktree…"
        : "Working";
  const mark = failed ? "failed" : showsSetup ? "fork" : "provider";
  const chip = showsSetup ? null : resolveWorktreeSetupScriptChip(launch);

  return (
    <div
      className="pt-1 pb-2"
      data-testid="worktree-setup-row"
      data-worktree-launch-phase={launch.phase}
    >
      <div
        className={cn(
          TURN_FOLD_LABEL_CLASS_NAME,
          "flex h-[30px] items-center gap-2",
          failed && "text-destructive",
        )}
      >
        <span className="worktree-setup-mark relative grid size-4 shrink-0 place-items-center">
          <span data-shown={mark === "fork"} className="absolute grid place-items-center">
            <WorktreeForkGlyph />
          </span>
          <span data-shown={mark === "provider"} className="absolute grid place-items-center">
            <TurnFoldMark running />
          </span>
          <span data-shown={mark === "failed"} className="absolute grid place-items-center">
            <SetupFailedGlyph size={14} />
          </span>
        </span>
        <span aria-live="polite" className="min-w-0">
          <RollingText
            text={label}
            {...(failed ? {} : { itemClassName: "shimmer thinking-status-shimmer" })}
          />
          {!failed && row.createdAt ? (
            <span className="ml-1.5 text-muted-foreground/50">
              <WorkingTimer createdAt={row.createdAt} />
            </span>
          ) : null}
        </span>
        {chip ? <SetupScriptChip chip={chip} onOpenTerminal={actions.onOpenTerminal} /> : null}
      </div>
      {launch.feedUnavailable ? null : (
        <div
          className="worktree-setup-collapse"
          data-open={cardOpen ? "true" : "false"}
          inert={cardOpen ? undefined : true}
        >
          <div>
            <WorktreeSetupCard launch={launch} actions={actions} />
          </div>
        </div>
      )}
      {failed ? (
        <div className="worktree-setup-enter mt-1.5 ml-6 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">Worktree setup failed — your message is kept.</span>
          <Button size="xs" variant="outline" onClick={actions.onWorkLocally}>
            Work locally
          </Button>
          <Button size="xs" variant="outline" onClick={actions.onRetry}>
            <RotateCcwIcon className="size-3" aria-hidden />
            Retry
          </Button>
        </div>
      ) : (
        <div className="relative flex h-[30px] items-center pl-[26px] text-[13px] text-muted-foreground/70">
          {showsSetup ? null : (
            <span key="thinking" className="contents">
              <span
                aria-hidden
                className="chapter-node-live absolute top-[10px] left-[2.5px] size-2.5 rounded-full bg-background shadow-[inset_0_0_0_1.5px_var(--color-foreground)]"
              />
              <span
                className={cn(
                  "shimmer thinking-status-shimmer",
                  hadSetup && "worktree-setup-enter",
                )}
              >
                Thinking
              </span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Self-ticking labels update their own text nodes so elapsed-time display does
// not create a React commit every second while a response is streaming.
// ---------------------------------------------------------------------------

/** Live "Working for Xs" label. */
function WorkingTimer({ createdAt }: { createdAt: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const initialText = formatWorkingTimerNow(createdAt);

  useEffect(() => {
    const updateText = (nowMs: number) => {
      if (textRef.current) {
        textRef.current.textContent = formatWorkingTimerNow(createdAt, nowMs);
      }
    };
    return visibleSecondTicker.subscribe(updateText);
  }, [createdAt]);

  return <span ref={textRef}>{initialText}</span>;
}

/** Live timestamp + elapsed duration for a streaming assistant message. */
function LiveMessageMeta({
  createdAt,
  durationStart,
  timestampFormat,
}: {
  createdAt: string;
  durationStart: string | null | undefined;
  timestampFormat: TimestampFormat;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const initialText = formatLiveMessageMetaNow(createdAt, durationStart, timestampFormat);

  useEffect(() => {
    const updateText = (nowMs: number) => {
      if (textRef.current) {
        textRef.current.textContent = formatLiveMessageMetaNow(
          createdAt,
          durationStart,
          timestampFormat,
          nowMs,
        );
      }
    };
    if (!durationStart) {
      updateText(Date.now());
      return;
    }
    return visibleSecondTicker.subscribe(updateText);
  }, [createdAt, durationStart, timestampFormat]);

  return <span ref={textRef}>{initialText}</span>;
}

// ---------------------------------------------------------------------------
// Extracted row sections — own their state / store subscriptions so changes
// re-render only the affected row, not the entire list.
// ---------------------------------------------------------------------------

const COMPACT_WORK_ROW_CLASS_NAME =
  "group/tool-row grid min-h-[30px] w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2 text-left";

// One muted resting tone for a tool row's glyph, label, and chevron; the whole
// row brightens to foreground together on hover/focus instead of taking a fill.
const WORK_ROW_TONE_CLASS_NAME =
  "text-muted-foreground/70 transition-colors duration-200 group-hover/tool-row:text-foreground group-focus-visible/tool-row:text-foreground";

/** Renders one already-derived group while individual entry state stays row-local. */
const WorkGroupSection = memo(function WorkGroupSection({
  groupedEntries,
}: {
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
}) {
  const { activeTurnId, isWorking } = use(TimelineStreamingCtx);
  const { workspaceRoot } = use(TimelineStableCtx);
  // The frozen phone tier has no Agents workspace, so spawn CTAs render as
  // plain work rows there instead of dead-end navigation affordances.
  const isPhoneTier = usePresentationTier() === "phone";
  const onlyToolEntries = groupedEntries.every((entry) => entry.tone === "tool");
  // A spawn card names itself ("Kicked off 3 subagents"): a "Work log (1)"
  // heading over each one only lengthens a thread that delegates often.
  const onlySpawnCards = !isPhoneTier && groupedEntries.every((entry) => entry.agentSpawn);
  const groupLabel = onlyToolEntries ? "Tool calls" : "Work log";

  return (
    <div className="space-y-1">
      {!onlyToolEntries && !onlySpawnCards && (
        <div className="flex items-center gap-2 px-2">
          <p className="text-[9px] uppercase tracking-[0.16em] text-muted-foreground/55">
            {groupLabel} ({groupedEntries.length})
          </p>
        </div>
      )}
      <div className="space-y-0.5">
        {groupedEntries.map((workEntry) => {
          const isActive =
            isWorking &&
            activeTurnId !== null &&
            activeTurnId !== undefined &&
            workEntry.turnId === activeTurnId;

          if (workEntry.agentSpawn && !isPhoneTier) {
            return <AgentSpawnCtaRow key={`work-row:${workEntry.id}`} workEntry={workEntry} />;
          }

          if (isFileEditWorkEntry(workEntry) && (workEntry.changedFiles?.length ?? 0) > 0) {
            return (
              <FileEditWorkEntryRow
                key={`work-row:${workEntry.id}`}
                isEditing={isActive && !workEntry.completed && !isErroredWorkEntry(workEntry)}
                workEntry={workEntry}
                workspaceRoot={workspaceRoot}
              />
            );
          }

          return (
            <ExpandableWorkEntryRow
              key={`work-row:${workEntry.id}`}
              workEntry={workEntry}
              workspaceRoot={workspaceRoot}
            />
          );
        })}
      </div>
    </div>
  );
});

/**
 * Spawn row: one anchored row per workflow run (or per-turn direct-spawn
 * batch), derived from the shared agent panel model at render time. Its
 * expansion persists per thread like a tool row's.
 */
const AgentSpawnCtaRow = memo(function AgentSpawnCtaRow(props: { workEntry: TimelineWorkEntry }) {
  const { workEntry } = props;
  const agentPanelModel = use(TimelineAgentPanelCtx);
  const { routeThreadKey, onOpenAgents, onOpenAgent } = use(TimelineStableCtx);
  const expanded = useUiStateStore(
    (store) => store.threadWorkEntryExpandedById[routeThreadKey]?.[workEntry.id] ?? false,
  );
  const setExpanded = useUiStateStore((store) => store.setThreadWorkEntryExpanded);
  const onExpandedChange = useCallback(
    (next: boolean) => setExpanded(routeThreadKey, workEntry.id, next),
    [routeThreadKey, setExpanded, workEntry.id],
  );
  if (!workEntry.agentSpawn) {
    return null;
  }
  return (
    <AgentSpawnRow
      spawn={workEntry.agentSpawn}
      model={agentPanelModel}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
      onOpenAgents={onOpenAgents}
      onOpenAgent={onOpenAgent}
    />
  );
});

function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const { routeThreadKey } = use(TimelineStableCtx);
  const setExpanded = useUiStateStore((store) => store.setThreadWorkGroupExpanded);
  if (row.earlierSteps) {
    // Sits on the chapter column, styled like a live chapter's own
    // "N earlier steps" toggle, which it continues one level up.
    return (
      <button
        type="button"
        aria-expanded={row.expanded}
        onClick={() => setExpanded(routeThreadKey, row.groupId, !row.expanded)}
        data-earlier-steps-toggle="true"
        className="ml-[26px] flex h-6 cursor-pointer items-center gap-1.5 rounded-sm text-[12px] text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        {row.expanded
          ? "Hide earlier steps"
          : `${row.hiddenCount} earlier ${row.hiddenCount === 1 ? "step" : "steps"}`}
        <DisclosureChevron open={row.expanded} className="size-3" />
      </button>
    );
  }
  const labelNoun = row.onlyToolEntries
    ? row.hiddenCount === 1
      ? "tool call"
      : "tool calls"
    : row.hiddenCount === 1
      ? "log entry"
      : "log entries";
  const label = row.summary
    ? `${row.summary.label}${row.summary.hasRunningEntry ? " · Running" : ""}`
    : `${row.hiddenCount} ${labelNoun}`;
  const SummaryIcon = row.summary ? workEntryIcon(row.summary.iconEntry) : ChevronDownIcon;

  return (
    <button
      type="button"
      aria-expanded={row.expanded}
      onClick={() => setExpanded(routeThreadKey, row.groupId, !row.expanded)}
      data-work-group-toggle="true"
      className={cn(
        COMPACT_WORK_ROW_CLASS_NAME,
        "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
      )}
    >
      {/* The recap wears its first folded entry's glyph, so collapsing a run
          keeps the leading icon of the row it hides. */}
      <span className={cn("flex size-5 items-center justify-center", WORK_ROW_TONE_CLASS_NAME)}>
        <SummaryIcon className="size-3.5" aria-hidden />
      </span>
      <span className={cn("truncate text-[12px] leading-5", WORK_ROW_TONE_CLASS_NAME)}>
        {label}
      </span>
      <span className="flex size-5 items-center justify-center">
        <DisclosureChevron open={row.expanded} className={cn("size-3", WORK_ROW_TONE_CLASS_NAME)} />
      </span>
    </button>
  );
}

const ContextCompactionMarkerRow = memo(function ContextCompactionMarkerRow({
  createdAt,
  label,
}: {
  createdAt: string;
  label: string;
}) {
  const { timestampFormat } = use(TimelineStableCtx);
  const timestamp = formatTimestamp(createdAt, timestampFormat);

  return (
    <div className="flex items-center gap-3 py-1.5" aria-label={`${label} at ${timestamp}`}>
      <span className="h-px flex-1 bg-border/55" />
      <span className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border/60 bg-muted/35 px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground/75">
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/35" />
        <span className="truncate">{label}</span>
        <span className="shrink-0 font-normal normal-case tracking-normal text-muted-foreground/45">
          {timestamp}
        </span>
      </span>
      <span className="h-px flex-1 bg-border/55" />
    </div>
  );
});

/** Subscribes directly to the UI state store for expand/collapse state,
 *  so toggling re-renders only this component — not the entire list. */
const AssistantChangedFilesSection = memo(function AssistantChangedFilesSection({
  turnSummary,
  undoTurnCount,
  routeThreadKey,
  resolvedTheme,
  openDiffTurnId,
  onOpenTurnDiff,
  onCloseDiff,
}: {
  turnSummary: TurnDiffSummary | undefined;
  undoTurnCount: number | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  openDiffTurnId: TurnId | null;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onCloseDiff: () => void;
}) {
  if (!turnSummary) return null;
  const checkpointFiles = turnSummary.files;
  if (checkpointFiles.length === 0) return null;

  return (
    <AssistantChangedFilesSectionInner
      turnSummary={turnSummary}
      checkpointFiles={checkpointFiles}
      undoTurnCount={undoTurnCount}
      routeThreadKey={routeThreadKey}
      resolvedTheme={resolvedTheme}
      openDiffTurnId={openDiffTurnId}
      onOpenTurnDiff={onOpenTurnDiff}
      onCloseDiff={onCloseDiff}
    />
  );
});

/** Inner component that only mounts when there are actual changed files,
 *  so the store subscription is unconditional (no hooks after early return). */
function AssistantChangedFilesSectionInner({
  turnSummary,
  checkpointFiles,
  undoTurnCount,
  routeThreadKey,
  resolvedTheme,
  openDiffTurnId,
  onOpenTurnDiff,
  onCloseDiff,
}: {
  turnSummary: TurnDiffSummary;
  checkpointFiles: TurnDiffSummary["files"];
  undoTurnCount: number | undefined;
  routeThreadKey: string;
  resolvedTheme: "light" | "dark";
  openDiffTurnId: TurnId | null;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onCloseDiff: () => void;
}) {
  const { onUndoTurn } = use(TimelineStableCtx);
  const { isRevertingCheckpoint } = use(TimelineStreamingCtx);
  const expanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnSummary.turnId] ?? true,
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const [fileListExpanded, setFileListExpanded] = useState(false);

  const summaryStat = summarizeTurnDiffStats(checkpointFiles);
  const diffOpenForTurn = openDiffTurnId === turnSummary.turnId;
  const editedFilesLabel = `Edited ${checkpointFiles.length} ${
    checkpointFiles.length === 1 ? "file" : "files"
  }`;
  const visibleFiles = fileListExpanded
    ? checkpointFiles
    : checkpointFiles.slice(0, MAX_VISIBLE_CHANGED_FILES);
  const overflowCount = checkpointFiles.length - visibleFiles.length;
  const canUndo = undoTurnCount !== undefined;

  return (
    <div className="chat-final-diff-section mt-2 mb-1 overflow-hidden rounded-[0.65rem] border border-border/70">
      <div
        className={cn(
          "flex items-center justify-between gap-3 bg-muted/40 px-3 py-1.5",
          expanded && "border-b border-border/70",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
          <div className="min-w-0">
            <div className="truncate text-[12px] text-foreground/92">{editedFilesLabel}</div>
            {hasNonZeroStat(summaryStat) && (
              <div className="text-[12px] tabular-nums">
                <DiffStatLabel
                  additions={summaryStat.additions}
                  deletions={summaryStat.deletions}
                />
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canUndo && (
            <button
              type="button"
              data-changed-files-undo="true"
              disabled={isRevertingCheckpoint}
              className="flex items-center gap-1 text-[12px] text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => onUndoTurn(undoTurnCount)}
            >
              Undo
              <Undo2Icon className="size-3" aria-hidden />
            </button>
          )}
          <button
            type="button"
            className="text-[12px] text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => {
              if (diffOpenForTurn) {
                onCloseDiff();
                return;
              }
              onOpenTurnDiff(turnSummary.turnId, checkpointFiles[0]?.path);
            }}
          >
            {diffOpenForTurn ? "Close diff" : "Review changes"}
          </button>
          <button
            type="button"
            data-scroll-anchor-ignore
            aria-expanded={expanded}
            aria-label={expanded ? "Collapse changed files list" : "Expand changed files list"}
            className="inline-flex items-center justify-center rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-foreground/5 hover:text-foreground/80"
            onClick={() => setExpanded(routeThreadKey, turnSummary.turnId, !expanded)}
          >
            <DisclosureChevron open={expanded} className="size-3.5" />
          </button>
        </div>
      </div>
      <DisclosureRegion open={expanded}>
        {visibleFiles.length > WINDOW_FILE_ROWS_AFTER ? (
          // "Show more" on a huge checkpoint renders only the rows in view.
          <WindowedRows
            rows={visibleFiles}
            rowKey={changedFileRowKey}
            renderRow={(file) => (
              <ChangedFileRow
                file={file}
                first={file === visibleFiles[0]}
                windowed
                resolvedTheme={resolvedTheme}
                onOpen={() => onOpenTurnDiff(turnSummary.turnId, file.path)}
              />
            )}
            virtualized
            rowStrideClassName={WINDOWED_CHANGED_FILE_ROW_HEIGHT_CLASS}
          />
        ) : (
          visibleFiles.map((file, index) => (
            <ChangedFileRow
              key={file.path}
              file={file}
              first={index === 0}
              resolvedTheme={resolvedTheme}
              onOpen={() => onOpenTurnDiff(turnSummary.turnId, file.path)}
            />
          ))
        )}
        {overflowCount > 0 || fileListExpanded ? (
          <button
            type="button"
            data-scroll-anchor-ignore
            aria-expanded={fileListExpanded}
            className="flex w-full items-center gap-1.5 border-t border-border/70 px-3 py-2 text-[12px] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
            onClick={() => setFileListExpanded(!fileListExpanded)}
          >
            <DisclosureChevron open={fileListExpanded} className="size-3.5" />
            <span>
              {fileListExpanded
                ? "Show less"
                : `Show ${overflowCount} more ${overflowCount === 1 ? "file" : "files"}`}
            </span>
          </button>
        ) : null}
      </DisclosureRegion>
    </div>
  );
}

// A changed-file row's height with its divider, fixed so a windowed list can lay rows out.
const WINDOWED_CHANGED_FILE_ROW_HEIGHT_CLASS = "h-[35px]";
const changedFileRowKey = (file: TurnDiffSummary["files"][number]) => file.path;

/** One file in the changed-files card: icon, path, and its own +N/-M. */
function ChangedFileRow(props: {
  file: TurnDiffSummary["files"][number];
  /** The first row draws no divider above it. */
  first: boolean;
  /** In a windowed list, where every row is the same height. */
  windowed?: boolean;
  resolvedTheme: "light" | "dark";
  onOpen: () => void;
}) {
  const { file, resolvedTheme, onOpen } = props;
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  const hasDiffStat = additions + deletions > 0;

  return (
    <button
      type="button"
      data-changed-file-row="true"
      title={file.path}
      className={cn(
        "group/file-row flex w-full items-center gap-2 border-border/70 px-3 py-2 text-left transition-colors hover:bg-foreground/5",
        !props.first && "border-t",
        props.windowed && WINDOWED_CHANGED_FILE_ROW_HEIGHT_CLASS,
      )}
      onClick={onOpen}
    >
      <VscodeEntryIcon
        pathValue={file.path}
        kind="file"
        theme={resolvedTheme}
        className="size-4 shrink-0 opacity-80"
      />
      <span className="truncate text-[12px] text-foreground/88 underline-offset-2 group-hover/file-row:underline">
        {file.path}
      </span>
      {hasDiffStat && (
        <span className="ml-auto shrink-0 text-[12px] tabular-nums">
          <DiffStatLabel additions={additions} deletions={deletions} />
        </span>
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Leaf components
// ---------------------------------------------------------------------------

/**
 * "Fork from here" on the row that ends a turn; the dialog grows out of this button. `request`
 * names the turn's reply, which is the fork's boundary.
 */
const ForkFromReplyButton = memo(function ForkFromReplyButton(props: {
  request: TimelineForkRequest;
  disabled: boolean;
  onFork: TimelineStableState["onForkFromMessage"];
}) {
  const { request, onFork } = props;
  const { messageId } = request;
  if (!onFork) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className={MESSAGE_ACTION_BUTTON_CLASS_NAME}
            disabled={props.disabled}
            aria-label={THREAD_FORK_COPY.action}
            data-fork-from-message={messageId}
            onClick={(event) => onFork(request, event.currentTarget)}
          >
            <GitForkIcon className="size-3" aria-hidden />
          </Button>
        }
      />
      <TooltipPopup side="top">{THREAD_FORK_COPY.action}</TooltipPopup>
    </Tooltip>
  );
});

const UserMessageTerminalContextInlineLabel = memo(
  function UserMessageTerminalContextInlineLabel(props: { context: ParsedTerminalContextEntry }) {
    const tooltipText =
      props.context.body.length > 0
        ? `${props.context.header}\n${props.context.body}`
        : props.context.header;

    return <TerminalContextInlineChip label={props.context.header} tooltipText={tooltipText} />;
  },
);

type UserMessageQuotesProps = {
  text: string;
  quotes: ReadonlyArray<NumberedQuoteCitation>;
  children: ReactNode;
};

function UserMessageQuotes(props: UserMessageQuotesProps) {
  return props.quotes.length === 0 ? props.children : <UserMessageWithQuotes {...props} />;
}

function sameNumbers(left: ReadonlyArray<number>, right: ReadonlyArray<number>): boolean {
  return left.length === right.length && left.every((number, index) => number === right[index]);
}

/**
 * Each quote whose `[Quote N]` marker did not render as a chip (missing from
 * the text, or read as Markdown syntax such as a link) leads the message
 * instead, so no quote goes unseen.
 */
function UserMessageWithQuotes(props: UserMessageQuotesProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // A first guess from the text; the chips that rendered settle it before paint.
  const [unplacedNumbers, setUnplacedNumbers] = useState<ReadonlyArray<number>>(() =>
    props.quotes
      .filter((quote) => !props.text.includes(`[Quote ${quote.number}]`))
      .map((quote) => quote.number),
  );
  // The quotes are derived from the message text, so they change with it.
  const { quotes } = props;
  useLayoutEffect(() => {
    const placed = new Set<string>();
    for (const chip of bodyRef.current?.querySelectorAll<HTMLElement>("[data-quote-number]") ??
      []) {
      if (chip.dataset.quoteNumber) placed.add(chip.dataset.quoteNumber);
    }
    const next = quotes
      .map((quote) => quote.number)
      .filter((number) => !placed.has(String(number)));
    setUnplacedNumbers((previous) => (sameNumbers(previous, next) ? previous : next));
  }, [quotes]);
  const unplaced = props.quotes.filter((quote) => unplacedNumbers.includes(quote.number));
  return (
    <>
      {unplaced.length > 0 ? (
        <div className="mb-1 flex flex-wrap gap-1">
          {unplaced.map((quote) => (
            <QuoteCitationChip key={quote.number} citation={quote.citation} />
          ))}
        </div>
      ) : null}
      <div ref={bodyRef} className="contents">
        {props.children}
      </div>
    </>
  );
}

const UserMessageBody = memo(function UserMessageBody(props: {
  cwd: string | undefined;
  environmentId: EnvironmentId;
  text: string;
  terminalContexts: ParsedTerminalContextEntry[];
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  searchHighlight?: Omit<SkillInlineTextSearchHighlight, "cursor" | "keyPrefix"> | undefined;
}) {
  // The search highlight cursor counts occurrences in render order: the
  // children advance it while this render's output is built, so a memoized
  // result would replay stale indexes. The compiler must not cache this body.
  "use no memo";
  const isPhone = usePresentationTier() === "phone";
  const searchHighlightCursorRef = useRef({ occurrenceIndex: 0 });
  searchHighlightCursorRef.current.occurrenceIndex = 0;
  if (!isPhone && /(?:^|\n) {0,3}(?:`{3,}|~{3,})/.test(props.text)) {
    return (
      <>
        {props.terminalContexts.length > 0 ? (
          <div className="mb-1 flex flex-wrap gap-1">
            {props.terminalContexts.map((context) => (
              <UserMessageTerminalContextInlineLabel key={context.header} context={context} />
            ))}
          </div>
        ) : null}
        <ChatMarkdown
          allowTerminalInsertion
          text={props.text}
          cwd={props.cwd}
          environmentId={props.environmentId}
          skills={props.skills}
          searchHighlight={props.searchHighlight}
        />
      </>
    );
  }
  const searchHighlight = props.searchHighlight
    ? {
        ...props.searchHighlight,
        cursor: searchHighlightCursorRef.current,
        keyPrefix: "user-message",
      }
    : undefined;
  // Plain text is one block: it reads in the direction of its dominant script.
  const direction = proseDirection(props.text);

  if (props.terminalContexts.length > 0) {
    const hasEmbeddedInlineLabels = textContainsInlineTerminalContextLabels(
      props.text,
      props.terminalContexts,
    );
    const inlinePrefix = buildInlineTerminalContextText(props.terminalContexts);
    const inlineNodes: ReactNode[] = [];

    if (hasEmbeddedInlineLabels) {
      let cursor = 0;

      for (const context of props.terminalContexts) {
        const label = formatInlineTerminalContextLabel(context.header);
        const matchIndex = props.text.indexOf(label, cursor);
        if (matchIndex === -1) {
          inlineNodes.length = 0;
          break;
        }
        if (matchIndex > cursor) {
          inlineNodes.push(
            <span key={`user-terminal-context-inline-before:${context.header}:${cursor}`}>
              <SkillInlineText
                text={props.text.slice(cursor, matchIndex)}
                skills={props.skills}
                environmentId={props.environmentId}
                searchHighlight={searchHighlight}
              />
            </span>,
          );
        }
        inlineNodes.push(
          <UserMessageTerminalContextInlineLabel
            key={`user-terminal-context-inline:${context.header}`}
            context={context}
          />,
        );
        cursor = matchIndex + label.length;
      }

      if (inlineNodes.length > 0) {
        if (cursor < props.text.length) {
          inlineNodes.push(
            <span key={`user-message-terminal-context-inline-rest:${cursor}`}>
              <SkillInlineText
                text={props.text.slice(cursor)}
                skills={props.skills}
                environmentId={props.environmentId}
                searchHighlight={searchHighlight}
              />
            </span>,
          );
        }

        return (
          <div
            dir={direction}
            className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-foreground"
          >
            {inlineNodes}
          </div>
        );
      }
    }

    for (const context of props.terminalContexts) {
      inlineNodes.push(
        <UserMessageTerminalContextInlineLabel
          key={`user-terminal-context-inline:${context.header}`}
          context={context}
        />,
      );
      inlineNodes.push(
        <span key={`user-terminal-context-inline-space:${context.header}`} aria-hidden="true">
          {" "}
        </span>,
      );
    }

    if (props.text.length > 0) {
      inlineNodes.push(
        <span key="user-message-terminal-context-inline-text">
          <SkillInlineText
            text={props.text}
            skills={props.skills}
            environmentId={props.environmentId}
            searchHighlight={searchHighlight}
          />
        </span>,
      );
    } else if (inlinePrefix.length === 0) {
      return null;
    }

    return (
      <div
        dir={direction}
        className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-foreground"
      >
        {inlineNodes}
      </div>
    );
  }

  if (props.text.length === 0) {
    return null;
  }

  return (
    <div
      dir={direction}
      className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed text-foreground"
    >
      <SkillInlineText
        text={props.text}
        skills={props.skills}
        environmentId={props.environmentId}
        searchHighlight={searchHighlight}
      />
    </div>
  );
});

// ---------------------------------------------------------------------------
// Structural sharing — reuse old row references when data hasn't changed
// so LegendList (and React) can skip re-rendering unchanged items.
// ---------------------------------------------------------------------------

/** Returns a function that structurally shares each call's rows with the
 *  previous call's: a row whose content hasn't changed keeps its object. */
function createRowStabilizer(): (rows: MessagesTimelineRow[]) => MessagesTimelineRow[] {
  let previous: StableMessagesTimelineRowsState = {
    byId: new Map<string, MessagesTimelineRow>(),
    result: [],
  };
  return (rows) => {
    previous = computeStableMessagesTimelineRows(rows, previous);
    return previous.result;
  };
}

/** Returns a structurally-shared copy of `rows`: for each row whose content
 *  hasn't changed since last call, the previous object reference is reused. */
function useStableRows(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const [stabilize] = useState(createRowStabilizer);
  return useMemo(() => stabilize(rows), [stabilize, rows]);
}

function createMinimapItemStabilizer(): (items: TimelineMinimapItem[]) => TimelineMinimapItem[] {
  let previous: TimelineMinimapItem[] = [];
  return (items) => {
    previous = stableTimelineMinimapItems(previous, items);
    return previous;
  };
}

/** The minimap's items, the same array while the rows it shows did not change. */
function useStableMinimapItems(
  rows: MessagesTimelineRow[],
  tier: "phone" | "desktop",
): TimelineMinimapItem[] {
  const [stabilize] = useState(createMinimapItemStabilizer);
  return useMemo(() => stabilize(deriveTimelineMinimapItems(rows, tier)), [stabilize, rows, tier]);
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

type TimelineMessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

/** Shared by the assistant JSX and the phone long-press handler so the copy
 *  affordance and the action sheet can never disagree about availability. */
function resolveAssistantRowInProgress(
  row: TimelineMessageRow,
  ctx: Pick<TimelineStreamingState, "activeTurnInProgress" | "activeTurnId">,
): boolean {
  const assistantTurnStillInProgress =
    ctx.activeTurnInProgress &&
    ctx.activeTurnId !== null &&
    ctx.activeTurnId !== undefined &&
    row.message.turnId === ctx.activeTurnId;
  const assistantSummaryStillInProgress =
    ctx.activeTurnInProgress &&
    ctx.activeTurnId !== null &&
    ctx.activeTurnId !== undefined &&
    row.assistantTurnDiffSummary?.turnId === ctx.activeTurnId;
  return Boolean(
    row.message.streaming || assistantTurnStillInProgress || assistantSummaryStillInProgress,
  );
}

function resolveAssistantRowCopyState(
  row: TimelineMessageRow,
  ctx: Pick<TimelineStreamingState, "activeTurnInProgress" | "activeTurnId">,
): ReturnType<typeof resolveAssistantMessageCopyState> {
  return resolveAssistantMessageCopyState({
    text: row.message.text ?? null,
    showCopyButton: row.showAssistantCopyButton,
    streaming: resolveAssistantRowInProgress(row, ctx),
  });
}

function formatWorkingTimer(startIso: string, endIso: string): string | null {
  const startedAtMs = Date.parse(startIso);
  const endedAtMs = Date.parse(endIso);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    return null;
  }

  const elapsedSeconds = Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000));
  if (elapsedSeconds < 60) {
    return `${elapsedSeconds}s`;
  }

  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }

  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function formatWorkingTimerNow(startIso: string, nowMs: number = Date.now()): string {
  return formatWorkingTimer(startIso, new Date(nowMs).toISOString()) ?? "0s";
}

function formatLiveMessageMetaNow(
  createdAt: string,
  durationStart: string | null | undefined,
  timestampFormat: TimestampFormat,
  nowMs: number = Date.now(),
): string {
  const elapsed = durationStart
    ? formatElapsed(durationStart, new Date(nowMs).toISOString())
    : null;
  return formatMessageMeta(createdAt, elapsed, timestampFormat);
}

function formatMessageMeta(
  createdAt: string,
  duration: string | null,
  timestampFormat: TimestampFormat,
): string {
  if (!duration) return formatTimestamp(createdAt, timestampFormat);
  return `${formatTimestamp(createdAt, timestampFormat)} • ${duration}`;
}

function workToneIcon(tone: TimelineWorkEntry["tone"]): LucideIcon {
  if (tone === "error") return CircleAlertIcon;
  if (tone === "thinking") return BotIcon;
  if (tone === "info") return CheckIcon;
  return ZapIcon;
}

// Command rows reuse the wrapper-aware classifier so wrapped git/gh commands get
// the branch mark and read-only inspections get the search glyph, rather than
// every command collapsing to one terminal icon.
function commandWorkEntryIcon(workEntry: TimelineWorkEntry): LucideIcon {
  const command = workEntry.command ?? workEntry.rawCommand;
  switch (command ? resolveCommandVisualKind(command) : "terminal") {
    case "inspect":
      return SearchIcon;
    case "git":
    case "github":
      return GitBranchIcon;
    case "terminal":
      return TerminalIcon;
  }
}

function workEntryIcon(workEntry: TimelineWorkEntry): LucideIcon {
  if (isErroredWorkEntry(workEntry)) return CircleAlertIcon;
  if (deviceWorkEntryPresentation(workEntry)) return SmartphoneIcon;
  if (computerWorkEntryPresentation(workEntry)) return MonitorIcon;
  if (workEntry.requestKind === "command") return commandWorkEntryIcon(workEntry);
  if (workEntry.requestKind === "file-read") return SearchIcon;
  if (workEntry.requestKind === "file-change") return PencilIcon;

  if (workEntry.itemType === "command_execution" || workEntry.command) {
    return commandWorkEntryIcon(workEntry);
  }
  if (workEntry.itemType === "file_change" || (workEntry.changedFiles?.length ?? 0) > 0) {
    return PencilIcon;
  }
  if (workEntry.itemType === "web_search") return GlobeIcon;
  if (workEntry.itemType === "image_view") return EyeIcon;
  if (isFileReadToolEntry(workEntry)) return SearchIcon;

  switch (workEntry.itemType) {
    case "mcp_tool_call":
      return WrenchIcon;
    case "dynamic_tool_call":
      return HammerIcon;
    case "collab_agent_tool_call":
      return BotIcon;
  }

  // Subagent lifecycle rows (grouped by taskId) get agent identity chrome.
  if (workEntry.taskId) {
    return BotIcon;
  }

  return workToneIcon(workEntry.tone);
}

function capitalizePhrase(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return value;
  }
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function toolWorkEntryHeading(workEntry: TimelineWorkEntry): string {
  const rycoTool = rycoToolWorkEntryPresentation(workEntry);
  if (rycoTool) return rycoTool.label;
  if (!workEntry.toolTitle) {
    return capitalizePhrase(normalizeCompactToolLabel(workEntry.label));
  }
  return capitalizePhrase(normalizeCompactToolLabel(workEntry.toolTitle));
}

/**
 * Joins heading and preview with the same middot the rest of a row's clauses
 * use, dropping the preview when it just repeats the heading so a row never
 * reads "Read · Read".
 */
function combineWorkEntryDisplayText(heading: string, preview: string | null): string {
  if (!preview) {
    return heading;
  }
  return normalizeToolTextForComparison(heading) === normalizeToolTextForComparison(preview)
    ? heading
    : `${heading} · ${preview}`;
}

function isFileEditWorkEntry(workEntry: TimelineWorkEntry): boolean {
  return (
    workEntry.requestKind === "file-change" ||
    workEntry.itemType === "file_change" ||
    (workEntry.changedFiles?.length ?? 0) > 0
  );
}

type ChangedFileStatInput = {
  additions?: number | undefined;
  deletions?: number | undefined;
};

function fileStatHasValues(file: ChangedFileStatInput): boolean {
  return typeof file.additions === "number" || typeof file.deletions === "number";
}

function summarizeChangedFileStats(
  files: ReadonlyArray<ChangedFileStatInput> | undefined,
): { additions: number; deletions: number } | null {
  if (!files?.some(fileStatHasValues)) {
    return null;
  }
  return files.reduce<{ additions: number; deletions: number }>(
    (stat, file) => ({
      additions: stat.additions + (file.additions ?? 0),
      deletions: stat.deletions + (file.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );
}

function basenameFromPath(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment) {
      return segment;
    }
  }
  return filePath;
}

function CompactDiffStatLabel(props: { additions: number; deletions: number }) {
  return (
    <>
      <span className="text-success">+{props.additions}</span>
      <span className="ml-1 text-destructive">-{props.deletions}</span>
    </>
  );
}

/**
 * Inner content of a tool-call row: leading glyph, then one truncating line of
 * "Heading · target · Status · 1s elapsed". Both tones brighten together on row
 * hover/focus so the row reads as a single unit rather than a fill highlight.
 * Callers own the interactive wrapper and supply the `group/tool-row` class.
 */
const WorkEntryRowContent = memo(function WorkEntryRowContent(props: {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
}) {
  const { workEntry, workspaceRoot } = props;
  const isErrored = isErroredWorkEntry(workEntry);
  const EntryIcon = workEntryIcon(workEntry);
  const rawCommand = workEntryRawCommand(workEntry);
  // A device or Computer Use call reads as its action ("Tapped @e5", "Clicked
  // \"Senden\""), not as its raw MCP name and arguments.
  const deviceLabel = rycoToolWorkEntryPresentation(workEntry)?.label;
  // A command row always has something to say after the verb, falling back to
  // the humanized target when there is no preview of its own.
  const displayText =
    deviceLabel ??
    combineWorkEntryDisplayText(
      toolWorkEntryHeading(workEntry),
      workEntryPreview(workEntry, workspaceRoot) ??
        (rawCommand ? deriveReadableCommandDisplay(rawCommand).target : null),
    );
  const metaText = workEntryActivityMeta(workEntry);
  const fullText = metaText ? `${displayText} · ${metaText}` : displayText;

  return (
    <>
      <span
        className={cn(
          "flex size-5 items-center justify-center",
          WORK_ROW_TONE_CLASS_NAME,
          isErrored &&
            "text-destructive-foreground group-hover/tool-row:text-destructive-foreground group-focus-visible/tool-row:text-destructive-foreground",
        )}
        data-work-entry-icon="true"
      >
        <EntryIcon className="size-3.5" />
      </span>
      <Tooltip>
        <TooltipTrigger
          className="block min-w-0 w-full text-left"
          aria-label={fullText}
          render={
            <div className="min-w-0 overflow-hidden">
              <p
                className={cn("truncate text-[12px] leading-5", WORK_ROW_TONE_CLASS_NAME)}
                data-work-entry-display-text="true"
              >
                <span>{displayText}</span>
                {metaText ? <span data-work-entry-meta="true"> · {metaText}</span> : null}
              </p>
            </div>
          }
        />
        <TooltipPopup side="top" align="start" className="max-w-[min(56rem,calc(100vw-2rem))]">
          <WorkEntryTooltipContent displayText={fullText} rawCommand={rawCommand} />
        </TooltipPopup>
      </Tooltip>
    </>
  );
});

/**
 * Hover card for a tool row. A command row shows the summary above its full raw
 * call, since the row itself only has space for the humanized form.
 */
function WorkEntryTooltipContent(props: { displayText: string; rawCommand: string | null }) {
  if (!props.rawCommand) {
    return (
      <p className="whitespace-pre-wrap wrap-break-word text-xs leading-5">{props.displayText}</p>
    );
  }
  return (
    <div className="space-y-2 text-xs leading-5">
      <div className="space-y-0.5">
        <div className="text-muted-foreground/70">Summary</div>
        <div className="whitespace-pre-wrap wrap-break-word">{props.displayText}</div>
      </div>
      <div className="space-y-0.5">
        <div className="text-muted-foreground/70">Raw call</div>
        <code className="block whitespace-pre-wrap wrap-break-word font-mono text-[11px] text-foreground/92">
          {props.rawCommand}
        </code>
      </div>
    </div>
  );
}

const FileEditWorkEntryRow = memo(function FileEditWorkEntryRow(props: {
  isEditing: boolean;
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
}) {
  const { isEditing, workEntry, workspaceRoot } = props;
  const changedFiles = workEntry.changedFiles ?? [];
  const statsByPath = new Map(
    (workEntry.changedFileStats ?? []).map((file) => [file.path, file] as const),
  );
  const visibleFiles = changedFiles.slice(0, 3);
  const hiddenCount = Math.max(0, changedFiles.length - visibleFiles.length);
  const firstFile = changedFiles[0];
  const firstDisplayPath = firstFile ? formatWorkspaceRelativePath(firstFile, workspaceRoot) : null;
  const primaryLabel =
    changedFiles.length === 1 && firstDisplayPath
      ? `${workEntry.completed ? "Edited" : "Editing"} ${firstDisplayPath}`
      : `${workEntry.completed ? "Edited" : "Editing"} ${changedFiles.length} files`;
  const firstFileStat = firstFile ? statsByPath.get(firstFile) : undefined;
  const stat = workEntry.completed
    ? changedFiles.length === 1 && firstFile
      ? summarizeChangedFileStats(firstFileStat ? [firstFileStat] : undefined)
      : summarizeChangedFileStats(workEntry.changedFileStats)
    : null;

  return (
    <div
      className={cn(
        COMPACT_WORK_ROW_CLASS_NAME,
        "chat-file-edit-row",
        changedFiles.length > 1 && "items-start py-1.5",
      )}
      data-tool-entry-row="true"
      data-tool-entry-kind="file-edit"
      data-file-edit-work-row="true"
      data-file-edit-work-state={workEntry.completed ? "completed" : "editing"}
    >
      <span
        className={cn(
          "flex size-5 items-center justify-center",
          WORK_ROW_TONE_CLASS_NAME,
          changedFiles.length > 1 && "mt-0.5",
        )}
        data-work-entry-icon="true"
      >
        <PencilIcon className="size-3.5" />
      </span>
      <div className="min-w-0">
        <p
          className={cn(
            "chat-file-edit-text truncate text-[12px] leading-5",
            WORK_ROW_TONE_CLASS_NAME,
            isEditing && "chat-file-edit-text--active",
          )}
          title={primaryLabel}
        >
          {primaryLabel}
        </p>
        {changedFiles.length > 1 && (
          <div className="mt-0.5 flex min-w-0 flex-nowrap gap-1 overflow-hidden">
            {visibleFiles.map((filePath) => {
              const displayPath = formatWorkspaceRelativePath(filePath, workspaceRoot);
              const rawFileStat = statsByPath.get(filePath);
              const fileStat = summarizeChangedFileStats(rawFileStat ? [rawFileStat] : undefined);
              return (
                <span
                  key={`${workEntry.id}:edit-chip:${filePath}`}
                  className="inline-flex min-w-0 max-w-[15rem] items-center gap-1 rounded border border-border/45 px-1.5 py-0.5 font-mono text-[9px] leading-3 text-muted-foreground/70"
                  title={displayPath}
                >
                  <span className="truncate">{basenameFromPath(displayPath)}</span>
                  {fileStat && (
                    <span className="shrink-0">
                      <CompactDiffStatLabel
                        additions={fileStat.additions}
                        deletions={fileStat.deletions}
                      />
                    </span>
                  )}
                </span>
              );
            })}
            {hiddenCount > 0 && (
              <span className="shrink-0 px-1 text-[10px] leading-4 text-muted-foreground/55">
                +{hiddenCount}
              </span>
            )}
          </div>
        )}
      </div>
      {stat ? (
        <span className={cn("shrink-0 font-mono text-[10px]", changedFiles.length > 1 && "mt-1")}>
          <CompactDiffStatLabel additions={stat.additions} deletions={stat.deletions} />
        </span>
      ) : (
        <span className="size-5" aria-hidden />
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Expandable wrapper — the row is a disclosure summary with a trailing chevron;
// the panel below carries the Activity card and the command transcript.
// ---------------------------------------------------------------------------

const ANSI_SGR_RE = new RegExp(String.raw`\u001b\[[0-9;]*m`, "g");

function workEntryExpandPanelId(entryId: string): string {
  return `work-entry-panel:${entryId}`;
}

const ExpandableWorkEntryRow = memo(function ExpandableWorkEntryRow(props: {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
}) {
  const { workEntry, workspaceRoot } = props;
  const { routeThreadKey } = use(TimelineStableCtx);
  const stored = useUiStateStore(
    (store) => store.threadWorkEntryExpandedById[routeThreadKey]?.[workEntry.id],
  );
  const setExpanded = useUiStateStore((store) => store.setThreadWorkEntryExpanded);
  const isOpen = stored ?? false;
  const panelId = workEntryExpandPanelId(workEntry.id);
  const heading = toolWorkEntryHeading(workEntry);
  // The panel animates open/closed via a grid-row transition, so its children
  // must outlive the toggle by the length of the close animation.
  const [keepPanelMounted, setKeepPanelMounted] = useState(isOpen);

  useEffect(() => {
    if (isOpen) {
      setKeepPanelMounted(true);
      return;
    }
    if (!keepPanelMounted) return;
    const cleanup = window.setTimeout(
      () => setKeepPanelMounted(false),
      DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS,
    );
    return () => window.clearTimeout(cleanup);
  }, [isOpen, keepPanelMounted]);

  const toggle = () => {
    setExpanded(routeThreadKey, workEntry.id, !isOpen);
  };

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        }}
        data-tool-entry-row="true"
        data-tool-entry-kind="expandable"
        className={cn(
          COMPACT_WORK_ROW_CLASS_NAME,
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        )}
      >
        <WorkEntryRowContent workEntry={workEntry} workspaceRoot={workspaceRoot} />
        <span className="flex size-5 items-center justify-center">
          <DisclosureChevron open={isOpen} className={cn("size-3", WORK_ROW_TONE_CLASS_NAME)} />
        </span>
      </div>
      <DisclosureRegion open={isOpen} contentClassName="min-w-0 pl-9">
        {keepPanelMounted ? (
          <WorkEntryExpandedPanel workEntry={workEntry} panelId={panelId} headingLabel={heading} />
        ) : null}
      </DisclosureRegion>
    </div>
  );
});

const WorkEntryExpandedPanel = memo(function WorkEntryExpandedPanel(props: {
  workEntry: TimelineWorkEntry;
  panelId: string;
  headingLabel: string;
}) {
  const { workEntry, panelId, headingLabel } = props;
  const { activeThreadEnvironmentId, markdownCwd, routeThreadKey, timestampFormat } =
    use(TimelineStableCtx);
  const inputLine = workEntryRawCommand(workEntry);
  // A window sends large tool payloads as previews; the panel reads the stored one.
  const fullOutput = useActivityPayloadOutput({
    environmentId: activeThreadEnvironmentId,
    threadId: parseScopedThreadKey(routeThreadKey)?.threadId ?? null,
    activityId: workEntry.outputPreviewActivityId ?? null,
    payloadBytes: workEntry.outputPreviewBytes ?? null,
  });
  const output = fullOutput.output ?? workEntry.output;
  const exitCode = fullOutput.status === "loaded" ? (fullOutput.exitCode ?? undefined) : undefined;
  const cleanedOutput = output ? output.replace(ANSI_SGR_RE, "") : "";
  const hasOutput = cleanedOutput.length > 0;
  // The collapsed row truncates its detail behind a hover tooltip, which taps
  // cannot reach; the panel carries the full text so it stays available.
  const detailText = workEntry.detail?.trim() || null;
  // A runtime notice's detail is provider prose (a hook's reason, a slash command's
  // output) with its own line breaks, and a notice has no output to miss.
  const isNotice = classifyChapterStep(workEntry) === "note";

  return (
    <div
      id={panelId}
      role="region"
      aria-label={`${headingLabel} details`}
      className="space-y-3 pt-2 pb-1"
    >
      <WorkEntryActivitySection
        workEntry={workEntry}
        detailText={detailText !== inputLine ? detailText : null}
        preserveDetailLineBreaks={isNotice}
        timestampFormat={timestampFormat}
      />

      {inputLine || hasOutput ? (
        <ChatMarkdown
          text={buildShellTranscriptFence(inputLine, cleanedOutput, exitCode ?? workEntry.exitCode)}
          cwd={markdownCwd}
          environmentId={activeThreadEnvironmentId}
          isStreaming={false}
        />
      ) : fullOutput.status === "loading" || isNotice ? null : (
        <p className="text-[11px] italic text-muted-foreground/45">No output was captured.</p>
      )}
      <WorkEntryOutputStatus fullOutput={fullOutput} />
    </div>
  );
});

/** How complete the panel's output is, when the window only sent a preview of it. */
function WorkEntryOutputStatus(props: { fullOutput: ActivityPayloadOutput }) {
  const { fullOutput } = props;
  if (fullOutput.status === "loading") {
    return (
      <p
        data-work-entry-output-status="loading"
        className="text-[11px] italic text-muted-foreground/45"
      >
        Loading full output…
      </p>
    );
  }
  if (fullOutput.status === "error") {
    return (
      <p
        data-work-entry-output-status="error"
        className="flex items-center gap-2 text-[11px] text-muted-foreground/60"
      >
        <span>Showing a preview. The full output could not be loaded.</span>
        <button
          type="button"
          className="rounded px-1 text-foreground/80 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          onClick={(event) => {
            event.stopPropagation();
            fullOutput.retry();
          }}
        >
          Retry
        </button>
      </p>
    );
  }
  if (fullOutput.status === "loaded" && fullOutput.truncated) {
    return (
      <p
        data-work-entry-output-status="truncated"
        className="text-[11px] italic text-muted-foreground/45"
      >
        This output is too large to show in full.
      </p>
    );
  }
  return null;
}

/**
 * Status/timing card for one tool call. Rows are omitted rather than shown
 * empty: `startedAt` only exists once a start event was correlated, so a lone
 * completion reports what it knows and nothing more.
 */
function WorkEntryActivitySection(props: {
  workEntry: TimelineWorkEntry;
  detailText: string | null;
  /** Keep the detail's own line breaks (multi-line provider text) instead of reflowing it. */
  preserveDetailLineBreaks: boolean;
  timestampFormat: TimestampFormat;
}) {
  const { workEntry, detailText, preserveDetailLineBreaks, timestampFormat } = props;
  const statusLabel = formatWorkEntryStatusLabel(resolveWorkEntryStatus(workEntry));
  const elapsed = formatWorkEntryElapsed(workEntry);
  const lastActivityAt = workEntry.lastActivityAt ?? workEntry.createdAt;

  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-medium text-muted-foreground/56">Activity</h3>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-border/45 bg-background/60 px-3 py-2.5 text-[11px]">
        <dt className="text-muted-foreground/56">Status</dt>
        <dd className="text-foreground/84">{statusLabel}</dd>
        {workEntry.startedAt ? (
          <>
            <dt className="text-muted-foreground/56">Started</dt>
            <dd className="text-foreground/84">
              <time dateTime={workEntry.startedAt} title={workEntry.startedAt}>
                {formatTimestamp(workEntry.startedAt, timestampFormat)}
              </time>
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground/56">Last activity</dt>
        <dd className="text-foreground/84">
          <time dateTime={lastActivityAt} title={lastActivityAt}>
            {formatTimestamp(lastActivityAt, timestampFormat)}
          </time>
        </dd>
        {elapsed ? (
          <>
            <dt className="text-muted-foreground/56">Elapsed</dt>
            <dd className="tabular-nums text-foreground/84">{elapsed}</dd>
          </>
        ) : null}
        {detailText ? (
          <>
            <dt className="text-muted-foreground/56">Detail</dt>
            {/* The collapsed row truncates this and reveals the rest on hover,
                which a touch device cannot do — so the panel carries the full
                text on every tier, not just phone. */}
            <dd
              data-work-entry-detail="true"
              className={cn(
                "wrap-break-word text-foreground/84",
                preserveDetailLineBreaks && "whitespace-pre-wrap",
              )}
            >
              {detailText}
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

/**
 * Renders the command and its output as one `bash` fence so the shared markdown
 * code block handles syntax highlighting, wrapping, and copy — the transcript
 * gets the same treatment as any other code in a reply.
 */
function buildShellTranscriptFence(
  command: string | null,
  output: string,
  exitCode: number | undefined,
): string {
  const lines: string[] = [];
  if (command) {
    const [first, ...rest] = command.split("\n");
    lines.push(`$ ${first ?? ""}`, ...rest);
  }
  if (output) {
    if (lines.length > 0) lines.push("");
    lines.push(output.replace(/\s+$/, ""));
  }
  if (exitCode !== undefined && exitCode !== 0) {
    if (lines.length > 0) lines.push("");
    lines.push(`Exit code ${exitCode}`);
  }
  // A fence long enough to survive any backtick run inside the captured output.
  const fence = "`".repeat(Math.max(3, longestBacktickRun(lines.join("\n")) + 1));
  return `${fence}bash\n${lines.join("\n")}\n${fence}`;
}

function longestBacktickRun(value: string): number {
  let longest = 0;
  let current = 0;
  for (const char of value) {
    if (char === "`") {
      current += 1;
      longest = Math.max(longest, current);
      continue;
    }
    current = 0;
  }
  return longest;
}
