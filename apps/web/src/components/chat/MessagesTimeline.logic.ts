import {
  formatDuration,
  isLiveContextCompaction,
  type ContextCompactionTimelineEntry,
  type ContextHandoffTimelineEntry,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import type { DelegationReplyHandler } from "./InterThreadMessageRow";
import type { PresentationTier } from "../../lib/presentationTier";
import { deriveDisplayedUserMessageForTier } from "../../lib/userMessageDisplay";
import {
  isChatFileAttachment,
  isChatImageAttachment,
  type ChatAttachment,
  type ChatFileAttachment,
  type ChatMessage,
  type ProposedPlan,
  type TurnDiffSummary,
} from "../../types";
import {
  type EnvironmentId,
  type MessageId,
  type OrchestrationLatestTurn,
  type ServerProviderSkill,
  type TurnId,
} from "@ryco/contracts";
import { type TimestampFormat } from "@ryco/contracts/settings";
import { htmlRenderMetadataEqual, type HtmlRenderMetadata } from "@ryco/shared/htmlRenderMetadata";
import { type ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  collectTurnHtmlRenders,
  deriveRevertTurnCountByUserMessageId as deriveRevertTurnCountForMessages,
  deriveTerminalAssistantMessageIds,
  findTimelineMessageRowIndex,
  isBlankSettledReply,
  placeRepliesAfterHtmlRenders,
  type ForkOriginTimelineEntry,
  type ModelSwitchDescription,
  type ModelSwitchTimelineEntry,
  type TimelineRowMessages,
  type UserInputExchangeTimelineEntry,
} from "@ryco/client-runtime/state/session";
import { deriveForkableReplyMessageIds } from "@ryco/client-runtime/state/threads";
import { isHtmlRenderOnlyMessage, readHtmlRenderAttachment } from "./htmlRender.logic";
import type { ThreadMessageSearchOccurrence } from "./ThreadMessageSearch.logic";
import {
  summarizeToolCallGroup,
  type ToolCallGroupSummary,
} from "@ryco/client-runtime/state/session";
import type { StreamRevealLedger } from "./streamReveal";
import {
  classifyChapterStep,
  isImageGenerationEntry,
  isRunningStep,
  startsImage,
} from "./workChapters.logic";

const MIN_COLLAPSIBLE_WORK_LOG_ENTRIES = 2;
export const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "calc(100vh - 18rem)";
export const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;
export const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 12;
export const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
export const TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH = "22rem";
const TIMELINE_MINIMAP_PREVIEW_MAX_LENGTH = 240;
/** How much of a message its preview reads first: almost always enough to fill it. */
const TIMELINE_MINIMAP_PREVIEW_SCAN_LENGTH = 512;

export interface TimelineMinimapItem {
  readonly id: string;
  readonly rowIndex: number;
  readonly userText: string | null;
  readonly assistantText: string | null;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/**
 * The space beside the centered timeline column: `contentWidth` is the column's width, the
 * viewport width capped at the Chat width setting's maximum.
 */
function timelineSideGutter(viewportWidth: number, contentWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0 || !Number.isFinite(contentWidth)) {
    return 0;
  }
  return Math.max(0, (viewportWidth - Math.min(viewportWidth, contentWidth)) / 2);
}

export function resolveTimelineMinimapHasPersistentGutter(
  viewportWidth: number,
  contentWidth: number,
): boolean {
  return timelineSideGutter(viewportWidth, contentWidth) >= TIMELINE_MINIMAP_PERSISTENT_GUTTER;
}

/**
 * The minimap overlays the viewport's left edge while the content column is
 * centered. Cap the collapsed hover strip to the side gutter so it cannot
 * intercept pointer events over message text under zoom or in a narrow pane.
 */
export function resolveTimelineMinimapHitStripWidth(
  viewportWidth: number,
  contentWidth: number,
): number {
  const sideGutter = timelineSideGutter(viewportWidth, contentWidth);
  return Math.max(
    0,
    Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      Math.floor(sideGutter) - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  );
}

/**
 * Fraction of the viewport within which the transcript counts as "at the end".
 * Mirrors LegendList's `maintainScrollAtEndThreshold`, so the scroll-to-bottom
 * pill is hidden exactly while the list still auto-pins to the bottom.
 */
export const TIMELINE_AT_END_THRESHOLD_RATIO = 0.1;

/** Sub-pixel slack when deciding whether the transcript can scroll at all. */
const TIMELINE_SCROLLABLE_EPSILON_PX = 1;

export interface TimelineScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/**
 * Whether the transcript is parked at the bottom — measured from the live
 * scroller rather than LegendList's cached `isAtEnd`, which only refreshes
 * inside its own layout/scroll passes and stays stale for a transcript that
 * never scrolls. A viewport that is unmeasured, or content that fits without
 * overflowing, both count as "at the end": there is no bottom to travel to,
 * so the scroll-to-bottom affordance has nothing to offer.
 */
export function isTimelineScrolledToEnd(metrics: TimelineScrollMetrics): boolean {
  const { scrollTop, scrollHeight, clientHeight } = metrics;
  if (
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight)
  ) {
    return true;
  }
  if (clientHeight <= 0) {
    return true;
  }
  if (scrollHeight - clientHeight <= TIMELINE_SCROLLABLE_EPSILON_PX) {
    return true;
  }
  const distanceFromEnd = scrollHeight - scrollTop - clientHeight;
  return distanceFromEnd < clientHeight * TIMELINE_AT_END_THRESHOLD_RATIO;
}

/** How far short of its end a pinned transcript may rest (sub-pixel offsets). */
const TIMELINE_END_PIN_EPSILON_PX = 1;

/**
 * Corrective passes one end pin may take. Growth that outlasts them is left to
 * the list's own live follow, so a transcript that never stops growing cannot
 * keep a pin looping.
 */
export const TIMELINE_END_PIN_MAX_PASSES = 4;

export interface TimelineEndPinTarget {
  /** Scrolls the list to its end; settles once the list considers the scroll done. */
  readonly scrollToEnd: (options: { readonly animated: boolean }) => Promise<void> | void;
  /** The live scroller's metrics, or null once the list is gone. */
  readonly readScrollMetrics: () => TimelineScrollMetrics | null;
}

/**
 * Scrolls the transcript to its end, then re-checks the live scroller once the
 * list settles and scrolls again until the end is really in view.
 *
 * LegendList can settle short of the end on web. Its scroll is clamped to the
 * content height the browser had laid out when it ran, and growth that lands
 * while the scroll is in flight (rows re-measuring, the composer clearance
 * changing) is not followed: the list drops its own `maintainScrollAtEnd`
 * re-pin while any scroll is in flight, and skips it entirely once the end is
 * further away than its threshold. Each pass reads the scroller afresh, so the
 * loop ends as soon as the end is in view, or once `shouldContinue` reports
 * that the pin no longer applies (the user navigated away, a newer pin took
 * over, the list was replaced).
 */
export async function pinTimelineToEnd(
  target: TimelineEndPinTarget,
  options: { readonly animated: boolean; readonly shouldContinue: () => boolean },
): Promise<void> {
  let animated = options.animated;
  for (let pass = 0; pass < TIMELINE_END_PIN_MAX_PASSES; pass += 1) {
    try {
      await target.scrollToEnd({ animated });
    } catch {
      // The list can disappear mid-scroll. End this pin and let the caller
      // reconcile the pill with whichever position the scroller reached.
      return;
    }
    if (!options.shouldContinue()) return;
    const metrics = target.readScrollMetrics();
    if (metrics === null || isTimelineRestingAtEnd(metrics)) return;
    // A correction jumps: the requested animation already played.
    animated = false;
  }
}

function isTimelineRestingAtEnd(metrics: TimelineScrollMetrics): boolean {
  const { scrollTop, scrollHeight, clientHeight } = metrics;
  if (
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight) ||
    clientHeight <= 0
  ) {
    return true;
  }
  return scrollHeight - clientHeight - scrollTop <= TIMELINE_END_PIN_EPSILON_PX;
}

export function resolveTimelineMinimapInteractiveWidth(
  collapsedWidth: number,
  expanded: boolean,
): number | string {
  return expanded ? TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH : collapsedWidth;
}

// ---------------------------------------------------------------------------
// Timeline row context split — streaming-frequent vs stable fields.
// `MessagesTimeline` provides two separate React contexts so that streaming
// transitions (activeTurnInProgress / isWorking / …) do not invalidate the
// stable context value (theme/cwd/skills/timestampFormat/callbacks) consumed
// by rows that only depend on stable state.
// ---------------------------------------------------------------------------

/** Frequently changing state — updates across a turn's lifecycle. */
export interface TimelineStreamingState {
  activeTurnInProgress: boolean;
  activeTurnId: TurnId | null;
  isWorking: boolean;
  isRevertingCheckpoint: boolean;
  openDiffTurnId: TurnId | null;
}

/**
 * Long-press target payload for the phone message action sheet: which
 * message was pressed and which of the shared message actions apply to it.
 */
export interface TimelineMessageActionsRequest {
  messageId: MessageId;
  role: "user" | "assistant";
  copyText: string | null;
  canRevert: boolean;
}

/** The reply "Fork from here" was pressed on: the fork's inclusive boundary. */
export interface TimelineForkRequest {
  messageId: MessageId;
  turnId: TurnId;
}

/** Infrequently changing state — settings, per-thread context, and callbacks. */
export interface TimelineStableState {
  timestampFormat: TimestampFormat;
  routeThreadKey: string;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  workspaceRoot: string | undefined;
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  activeThreadEnvironmentId: EnvironmentId;
  /**
   * How far each message that arrived in this view has been revealed. Every streaming mode
   * reveals its text word by word; the mode only decides how much lands at a time.
   */
  revealLedger: StreamRevealLedger;
  highlightedMessageId: MessageId | null;
  threadMessageSearchQuery: string;
  threadMessageSearchOccurrencesByMessageId: ReadonlyMap<
    MessageId,
    ReadonlyArray<ThreadMessageSearchOccurrence>
  >;
  activeThreadMessageSearchOccurrence: ThreadMessageSearchOccurrence | null;
  onRevertUserMessage: (messageId: MessageId) => void;
  onUndoTurn: (turnCount: number) => void;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onCloseDiff: () => void;
  onOpenAgents: () => void;
  onOpenAgent: (agentId: string) => void;
  onOpenMessageActions: (request: TimelineMessageActionsRequest) => void;
  onInspectContextHandoff?: (
    marker: ContextHandoffTimelineEntry,
    trigger: HTMLButtonElement,
  ) => void;
  /**
   * Opens the fork dialog for an eligible reply. Absent where forking is not offered (the
   * frozen phone tier, drafts, nodes without the capability); the button is then not rendered.
   */
  onReplyToDelegation?: DelegationReplyHandler;
  onForkFromMessage?: (request: TimelineForkRequest, trigger: HTMLButtonElement) => void;
}

/**
 * Normalizes the streaming-frequent context value, copying only the streaming
 * fields. Excess keys (e.g. accidentally-passed stable fields) are dropped so
 * the streaming context never carries stable state that would broaden churn.
 */
export function buildTimelineStreamingState(input: TimelineStreamingState): TimelineStreamingState {
  return {
    activeTurnInProgress: input.activeTurnInProgress,
    activeTurnId: input.activeTurnId,
    isWorking: input.isWorking,
    isRevertingCheckpoint: input.isRevertingCheckpoint,
    openDiffTurnId: input.openDiffTurnId,
  };
}

/**
 * Normalizes the stable context value, copying only the stable fields. Excess
 * keys (e.g. accidentally-passed streaming fields) are dropped so the stable
 * context identity is unaffected by streaming transitions.
 */
export function buildTimelineStableState(input: TimelineStableState): TimelineStableState {
  return {
    timestampFormat: input.timestampFormat,
    routeThreadKey: input.routeThreadKey,
    markdownCwd: input.markdownCwd,
    resolvedTheme: input.resolvedTheme,
    workspaceRoot: input.workspaceRoot,
    skills: input.skills,
    activeThreadEnvironmentId: input.activeThreadEnvironmentId,
    revealLedger: input.revealLedger,
    highlightedMessageId: input.highlightedMessageId,
    threadMessageSearchQuery: input.threadMessageSearchQuery,
    threadMessageSearchOccurrencesByMessageId: input.threadMessageSearchOccurrencesByMessageId,
    activeThreadMessageSearchOccurrence: input.activeThreadMessageSearchOccurrence,
    onRevertUserMessage: input.onRevertUserMessage,
    onUndoTurn: input.onUndoTurn,
    onImageExpand: input.onImageExpand,
    onOpenTurnDiff: input.onOpenTurnDiff,
    onCloseDiff: input.onCloseDiff,
    onOpenAgents: input.onOpenAgents,
    onOpenAgent: input.onOpenAgent,
    onOpenMessageActions: input.onOpenMessageActions,
    ...(input.onInspectContextHandoff
      ? { onInspectContextHandoff: input.onInspectContextHandoff }
      : {}),
    ...(input.onReplyToDelegation ? { onReplyToDelegation: input.onReplyToDelegation } : {}),
    ...(input.onForkFromMessage ? { onForkFromMessage: input.onForkFromMessage } : {}),
  };
}

export function isErroredWorkEntry(entry: WorkLogEntry): boolean {
  if (entry.tone === "error") return true;
  return entry.exitCode !== undefined && entry.exitCode !== 0;
}

export interface TimelineDurationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  createdAt: string;
  completedAt?: string | undefined;
}

/** A page a turn published, listed again under the turn's reply. */
export interface TimelineTurnHtmlRender {
  readonly messageId: MessageId;
  readonly attachment: ChatFileAttachment;
  readonly htmlRender: HtmlRenderMetadata;
  /** Which version of its page this is: the thread's pages of one title, in order, from 1. */
  readonly version: number;
}

/**
 * How a steered message sits in the turn it joined. The turn goes on around the message, so its
 * row says whether the agent has it yet instead of reading as the start of a new turn.
 */
export type SteeredMessageJoin =
  /** The turn works and has shown nothing since: the agent reads the message at its next step. */
  | { readonly state: "waiting" }
  /** The turn went on after it, this long after the turn started (null when that is unknown). */
  | { readonly state: "joined"; readonly afterMs: number | null }
  /** The turn ended without anything after the message. */
  | { readonly state: "stopped" };

/** What one assistant message published, inside a row that shows several. */
export interface TimelineAttachmentSource {
  readonly messageId: MessageId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

/** What a running turn waits for, when no call of its own says so. */
export type ChapterTail =
  /** Images are being made; their tiles are in the row above. */
  | { readonly type: "images"; readonly count: number }
  /** The agents of the row above work. */
  | { readonly type: "agents"; readonly spawn: NonNullable<WorkLogEntry["agentSpawn"]> };

/** What a turn came to besides its calls. */
export interface TurnFoldResults {
  readonly agents: number;
  readonly images: number;
  readonly pages: number;
}

export type MessagesTimelineRow =
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      /** The turn the row folds away with: a finished batch of agents. */
      foldTurnId?: TurnId | undefined;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      durationStart: string;
      showAssistantCopyButton: boolean;
      assistantTurnDiffSummary?: TurnDiffSummary | undefined;
      revertTurnCount?: number | undefined;
      /** Turn count to roll back to when undoing this assistant turn's edits. */
      assistantUndoTurnCount?: number | undefined;
      /**
       * The pages the turn published, on its reply: the reply ends with a
       * card for each, and a page-only turn (no reply) has none.
       */
      turnHtmlRenders?: ReadonlyArray<TimelineTurnHtmlRender> | undefined;
      /**
       * "Fork from here" on the row that ends its turn: the turn's forkable reply (shared rule,
       * `deriveForkableReplyMessageIds`). That is this message, or the text reply before it
       * when this row is an attachment carrier the turn ended on. Only set where forking is
       * offered.
       */
      forkFrom?: TimelineForkRequest | undefined;
      /**
       * Set on a message steered into a turn: how its row ties into that turn. Absent on every
       * other message, and wherever the join is not shown (the frozen phone tier).
       */
      steer?: SteeredMessageJoin | undefined;
    }
  | {
      kind: "turn-fold";
      id: string;
      createdAt: string;
      turnId: TurnId;
      foldId: string;
      status: "running" | "settled";
      durationStart: string | null;
      label: string | null;
      expanded: boolean;
      /** What the settled turn did, for the header's result chips; empty while it runs. */
      entries: ReadonlyArray<WorkLogEntry>;
      /** The turn's changed files as its checkpoint counted them. */
      diffSummary: TurnDiffSummary | undefined;
      /** What else the settled turn came to, counted for the chips. */
      results: TurnFoldResults;
    }
  | {
      kind: "work-toggle";
      id: string;
      createdAt: string;
      groupId: string;
      hiddenCount: number;
      expanded: boolean;
      onlyToolEntries: boolean;
      /** Compact recap of the folded run ("Ran 9 commands, Read 1 file"). */
      summary: ToolCallGroupSummary | null;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      kind: "context-compaction";
      id: string;
      createdAt: string;
      marker: ContextCompactionTimelineEntry;
      /** The chat is being compacted right now: the row is the turn's live line. */
      live: boolean;
      /** The turn the row folds away with. */
      foldTurnId?: TurnId | undefined;
    }
  | {
      /**
       * The images and files an agent published while it worked. Like a page they stay in view
       * when their turn folds; the ones that follow each other share a row.
       */
      kind: "attachments";
      id: string;
      createdAt: string;
      turnId: TurnId;
      sources: ReadonlyArray<TimelineAttachmentSource>;
      /** Images still being made: their tiles are up before they are. */
      pendingImages: number;
    }
  | {
      /** The question the agent waits on, answered right where it was asked. */
      kind: "pending-question";
      id: string;
      createdAt: string | null;
    }
  | {
      /** The provider reached its usage limit: what the reader can do about it. */
      kind: "usage-limit";
      id: string;
      createdAt: string | null;
    }
  | {
      /** The thread waited for its usage limit to reset, and went on by itself. */
      kind: "usage-limit-resumed";
      id: string;
      createdAt: string;
      resetAt: string;
    }
  | {
      kind: "context-handoff";
      id: string;
      createdAt: string;
      marker: ContextHandoffTimelineEntry;
    }
  | {
      /** A fork's divider between its inherited history and its own. */
      kind: "fork-origin";
      id: string;
      createdAt: string;
      marker: ForkOriginTimelineEntry;
    }
  | {
      /** What a connected app or MCP client did to the thread without a message. */
      kind: "integration-action";
      id: string;
      createdAt: string;
      label: string;
      integration: NonNullable<WorkLogEntry["integration"]>;
    }
  | {
      /** A model or effort change within one provider instance, above its user message. */
      kind: "model-switch";
      id: string;
      createdAt: string;
      description: ModelSwitchDescription;
    }
  | {
      /**
       * An agent question and the user's answers. Like a plan card it stays visible when its
       * turn folds into "Worked for".
       */
      kind: "user-input-exchange";
      id: string;
      createdAt: string;
      exchange: UserInputExchangeTimelineEntry;
    }
  | {
      /**
       * One commentary paragraph plus the steps (tool calls, reasoning) that
       * followed it inside an expanded turn: the paragraph in full, its finished
       * steps as one line, and what runs now under the live one.
       */
      kind: "chapter";
      id: string;
      createdAt: string;
      turnId: TurnId;
      /** The paragraph that opened the chapter; null when the agent started working first. */
      message: ChatMessage | null;
      entries: WorkLogEntry[];
      status: "active" | "done";
      /** The line over the chapter's steps is open and lists them. */
      stepsExpanded: boolean;
      /** The turn is over: the chapter then lists what it only thought about, too. */
      turnSettled: boolean;
      /**
       * Set on the running turn's last line when what came before it is no step: what the turn
       * does meanwhile. Null when it simply thinks.
       */
      tail?: ChapterTail | null | undefined;
    }
  | {
      /**
       * One HTML render an agent published, shown in place of its carrier
       * message: never folded into the turn, never the turn's reply.
       */
      kind: "html-render";
      id: string;
      createdAt: string;
      messageId: MessageId;
      attachment: ChatFileAttachment;
      htmlRender: HtmlRenderMetadata;
      /** The turn's changed-files card, when the turn keyed it on this render's message. */
      assistantTurnDiffSummary?: TurnDiffSummary | undefined;
      assistantUndoTurnCount?: number | undefined;
      /**
       * "Fork from here" when the turn ended on its pages: on the last render of a page-only
       * turn (the carrier is the reply), or of a turn whose blank reply this render stands in for.
       */
      forkFrom?: TimelineForkRequest | undefined;
      /**
       * The turn's blank reply this render stands in for: it renders no row of its own, so a
       * link to it (a fork's origin) lands here. Set whether or not forking is offered.
       */
      standsInFor?: MessageId | undefined;
    }
  | { kind: "working"; id: string; createdAt: string | null };

/** A turn's changed-files card lists this many files; the rest hide behind "Show N more". */
export const MAX_VISIBLE_CHANGED_FILES = 6;

/**
 * The size class of a timeline row for the virtualized list. Rows of one class
 * share a measured-size average, so tall assistant replies do not inflate the
 * estimate for compact work rows and markers (or the other way round) while
 * rows are still unmeasured.
 */
export function timelineRowItemType(row: MessagesTimelineRow): string {
  return row.kind === "message" ? `message:${row.message.role}` : row.kind;
}

export function chapterStepsExpansionKey(chapterId: string): string {
  return `${chapterId}:steps`;
}

export function deriveTimelineMinimapItems(
  rows: ReadonlyArray<MessagesTimelineRow>,
  presentationTier: PresentationTier = "desktop",
): TimelineMinimapItem[] {
  const items: TimelineMinimapItem[] = [];

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind !== "message" || row.message.role !== "user") {
      continue;
    }

    items.push({
      id: row.id,
      rowIndex: index,
      userText:
        presentationTier === "desktop"
          ? cachedMinimapPreview(row.message, desktopUserMinimapPreview)
          : userMinimapPreview(row.message, presentationTier),
      assistantText: cachedMinimapPreview(
        resolveFinalAssistantMessageForTimelineTurn(rows, index),
        assistantMinimapPreview,
      ),
    });
  }

  return items;
}

/**
 * A stored message never changes in place, so neither does its preview (a user message's as the
 * desktop shows it). Every activity of a running turn derives the items again.
 */
const minimapPreviewByMessage = new WeakMap<ChatMessage, string | null>();

function cachedMinimapPreview(
  message: ChatMessage | null,
  derive: (message: ChatMessage) => string | null,
): string | null {
  if (message === null) return null;
  let preview = minimapPreviewByMessage.get(message);
  if (preview === undefined) {
    preview = derive(message);
    minimapPreviewByMessage.set(message, preview);
  }
  return preview;
}

const userMinimapPreview = (message: ChatMessage, tier: PresentationTier) =>
  compactTimelineMinimapPreview(deriveDisplayedUserMessageForTier(message.text, tier).visibleText);
const desktopUserMinimapPreview = (message: ChatMessage) => userMinimapPreview(message, "desktop");
const assistantMinimapPreview = (message: ChatMessage) =>
  compactTimelineMinimapPreview(message.text);

/** Keeps the previous items while none changed, so the minimap and its scroll handler hold. */
export function stableTimelineMinimapItems(
  previous: TimelineMinimapItem[],
  next: TimelineMinimapItem[],
): TimelineMinimapItem[] {
  return previous.length === next.length &&
    previous.every((item, index) => {
      const other = next[index]!;
      return (
        item.id === other.id &&
        item.rowIndex === other.rowIndex &&
        item.userText === other.userText &&
        item.assistantText === other.assistantText
      );
    })
    ? previous
    : next;
}

function resolveFinalAssistantMessageForTimelineTurn(
  rows: ReadonlyArray<MessagesTimelineRow>,
  userRowIndex: number,
): ChatMessage | null {
  let finalAssistantMessage: ChatMessage | null = null;

  for (let index = userRowIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind === "chapter") {
      if (row.message) {
        finalAssistantMessage = row.message;
      }
      continue;
    }
    if (row?.kind !== "message") {
      continue;
    }
    if (row.message.role === "user") {
      break;
    }
    if (row.message.role === "assistant") {
      finalAssistantMessage = row.message;
    }
  }

  return finalAssistantMessage;
}

function compactTimelineMinimapPreview(text: string | null | undefined): string | null {
  if (!text) return null;
  // The preview shows the text's head: scan only as far as it takes to fill it.
  let compact = "";
  for (let end = TIMELINE_MINIMAP_PREVIEW_SCAN_LENGTH; ; end *= 2) {
    compact = text.slice(0, end).replace(/\s+/g, " ").trim();
    if (compact.length > TIMELINE_MINIMAP_PREVIEW_MAX_LENGTH || end >= text.length) break;
  }
  if (compact.length === 0) {
    return null;
  }
  if (compact.length <= TIMELINE_MINIMAP_PREVIEW_MAX_LENGTH) {
    return compact;
  }
  return `${compact.slice(0, TIMELINE_MINIMAP_PREVIEW_MAX_LENGTH - 1)}…`;
}

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

export function computeMessageDurationStart(
  messages: ReadonlyArray<TimelineDurationMessage>,
): Map<string, string> {
  const result = new Map<string, string>();
  let lastBoundary: string | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      lastBoundary = message.createdAt;
    }
    result.set(message.id, lastBoundary ?? message.createdAt);
    if (message.role === "assistant" && message.completedAt) {
      lastBoundary = message.completedAt;
    }
  }

  return result;
}

export function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const hasText = text !== null && text.trim().length > 0;
  return {
    text: hasText ? text : null,
    visible: showCopyButton && hasText && !streaming,
  };
}

export type TimelineLatestTurn = Pick<
  OrchestrationLatestTurn,
  "turnId" | "state" | "startedAt" | "completedAt"
>;

interface TurnFold {
  turnId: TurnId;
  foldId: string;
  createdAt: string;
  status: "running" | "settled";
  durationStart: string | null;
  label: string | null;
  hiddenEntryIds: ReadonlySet<string>;
  /** The settled turn's hidden work, for its result chips. */
  entries: ReadonlyArray<WorkLogEntry>;
  results: TurnFoldResults;
  expanded: boolean;
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs)) return b;
  if (!Number.isFinite(bMs)) return a;
  return bMs > aMs ? b : a;
}

function deriveUnsettledTurnId(
  latestTurn: TimelineLatestTurn | null,
  runningTurnId: TurnId | null,
): TurnId | null {
  if (runningTurnId !== null) {
    return runningTurnId;
  }
  if (!latestTurn) {
    return null;
  }
  const isSettled = latestTurn.completedAt !== null && latestTurn.state !== "running";
  return isSettled ? null : latestTurn.turnId;
}

function timelineEntryTurnId(entry: TimelineEntry): TurnId | null {
  if (entry.kind === "message" && entry.message.role === "assistant") {
    return entry.message.turnId ?? null;
  }
  if (entry.kind === "work") {
    return entry.entry.turnId ?? null;
  }
  if (entry.kind === "context-compaction") {
    return entry.marker.turnId;
  }
  return null;
}

/** Each refusal with what it refused, kept while that stays the same so its row does not render again. */
const refusalSteps = new WeakMap<WorkLogEntry, WorkLogEntry>();

function refusalStep(resolved: WorkLogEntry, detail: string): WorkLogEntry {
  const known = refusalSteps.get(resolved);
  if (known?.detail === detail) return known;
  const step = { ...resolved, detail };
  refusalSteps.set(resolved, step);
  return step;
}

/**
 * Lets a refusal stand for the call it refused: the refusal names what was asked, and the call,
 * which never ran, is left out. Calls are matched by the provider's id only, since the same
 * command may be refused once and allowed later.
 */
function withRefusedCalls(entries: ReadonlyArray<TimelineEntry>): ReadonlyArray<TimelineEntry> {
  const requests = new Map<string, WorkLogEntry>();
  const refused = new Map<WorkLogEntry, WorkLogEntry>();
  const refusedCallIds = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "work" || !entry.entry.approval) continue;
    const { requestId, decision } = entry.entry.approval;
    if (decision === undefined) {
      requests.set(requestId, entry.entry);
      continue;
    }
    const request = decision === "decline" ? requests.get(requestId) : undefined;
    if (!request) continue;
    refused.set(entry.entry, request);
    if (request.approval?.toolCallId) refusedCallIds.add(request.approval.toolCallId);
  }
  if (refused.size === 0) return entries;
  const askedByCallId = new Map<string, string>();
  const kept = entries.filter((entry) => {
    if (entry.kind !== "work" || entry.entry.approval) return true;
    const { toolCallId, command, changedFiles } = entry.entry;
    if (!toolCallId || !refusedCallIds.has(toolCallId)) return true;
    const asked = command ?? changedFiles?.[0];
    if (asked) askedByCallId.set(toolCallId, asked);
    return false;
  });
  return kept.map((entry) => {
    const request = entry.kind === "work" ? refused.get(entry.entry) : undefined;
    if (entry.kind !== "work" || !request) return entry;
    const callId = request.approval?.toolCallId;
    const asked = (callId ? askedByCallId.get(callId) : undefined) ?? request.detail;
    return asked ? { ...entry, entry: refusalStep(entry.entry, asked) } : entry;
  });
}

/** An assistant message that only carries files: what it published stands without it. */
function isAttachmentCarrier(message: ChatMessage): boolean {
  return message.text.trim() === "" && (message.attachments?.length ?? 0) > 0;
}

function timelineEntryEnd(entry: TimelineEntry): string {
  if (entry.kind === "message") {
    return entry.message.completedAt ?? entry.message.createdAt;
  }
  return entry.createdAt;
}

function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  latestTurn: TimelineLatestTurn | null;
  /** See `deriveMessagesTimelineRows`' `latestTurnEndedBySession`. */
  latestTurnEndedBySession: boolean;
  unsettledTurnId: TurnId | null;
  activeTurnStartedAt: string | null;
  /** See `deriveMessagesTimelineRows`' `launchTurnDurationStart`. */
  launchTurnDurationStart: string | null;
  turnFoldExpandedById: Readonly<Record<string, boolean>>;
  keptOpenTurnIds: ReadonlySet<TurnId>;
  revealedMessageIds: ReadonlySet<string>;
  /** See `deriveMessagesTimelineRows`' `finishedSpawnEntryIds`. */
  finishedSpawnEntryIds: ReadonlySet<string>;
  /** Whether a compaction folds away with its turn; the frozen phone tier keeps its line out. */
  foldCompactions: boolean;
}): ReadonlyMap<string, TurnFold> {
  interface TurnGroup {
    entries: TimelineEntry[];
    terminalEntry: Extract<TimelineEntry, { kind: "message" }> | null;
    /** The turn's last text, which stays with a turn that ended on files. */
    lastTextEntryId: string | null;
    hasStreamingMessage: boolean;
    startBoundary: string | null;
  }

  const groupsByTurnId = new Map<TurnId, TurnGroup>();
  let pendingUserBoundary: string | null = null;

  for (const entry of input.timelineEntries) {
    if (entry.kind === "message" && entry.message.role === "user") {
      pendingUserBoundary = entry.message.createdAt;
      continue;
    }
    if (entry.kind === "context-compaction" && !input.foldCompactions) continue;
    const turnId = timelineEntryTurnId(entry);
    if (!turnId) continue;

    let group = groupsByTurnId.get(turnId);
    if (!group) {
      group = {
        entries: [],
        terminalEntry: null,
        lastTextEntryId: null,
        hasStreamingMessage: false,
        startBoundary: pendingUserBoundary,
      };
      pendingUserBoundary = null;
      groupsByTurnId.set(turnId, group);
    }
    group.entries.push(entry);
    if (entry.kind === "message") {
      if (input.terminalAssistantMessageIds.has(entry.message.id)) {
        group.terminalEntry = entry;
      }
      if (entry.message.text.trim() !== "") group.lastTextEntryId = entry.id;
      group.hasStreamingMessage ||= entry.message.streaming;
    }
  }

  const foldsByAnchorEntryId = new Map<string, TurnFold>();
  const firstTurnId = groupsByTurnId.keys().next().value ?? null;
  for (const [turnId, group] of groupsByTurnId) {
    const isRunning = turnId === input.unsettledTurnId;
    if (!isRunning && group.hasStreamingMessage) continue;

    const hiddenEntryIds = new Set<string>();
    const workEntries: WorkLogEntry[] = [];
    const agentIds = new Set<string>();
    let imageCount = 0;
    let pageCount = 0;
    let hidesRevealedMessage = false;
    let hidesWork = false;
    const keptReplyId =
      group.terminalEntry && isAttachmentCarrier(group.terminalEntry.message)
        ? group.lastTextEntryId
        : null;
    for (const entry of group.entries) {
      if (entry.kind === "work" && entry.entry.agentSpawn !== undefined) {
        const { agentTaskIds, workflowId } = entry.entry.agentSpawn;
        for (const taskId of agentTaskIds) if (taskId !== workflowId) agentIds.add(taskId);
        // Agents outlive the turn that started them (dynamic spawns, background work): their row
        // folds only once all of them finished, or a fleet at work would be out of sight.
        if (!input.finishedSpawnEntryIds.has(entry.id)) continue;
      }
      // A published page is part of the answer: a settled turn reads
      // [fold, page, reply], and a live one shows it between its chapters.
      if (entry.kind === "message" && isHtmlRenderOnlyMessage(entry.message)) {
        pageCount += entry.message.attachments?.length ?? 0;
        continue;
      }
      if (entry.kind === "message") {
        imageCount += (entry.message.attachments ?? []).filter(isChatImageAttachment).length;
      }
      if (isRunning || (entry.id !== group.terminalEntry?.id && entry.id !== keptReplyId)) {
        hidesWork ||=
          entry.kind !== "context-compaction" &&
          !(entry.kind === "message" && isAttachmentCarrier(entry.message));
        hiddenEntryIds.add(entry.id);
        if (entry.kind === "work") {
          if (
            !isRunning &&
            entry.entry.approvalLifecycle !== true &&
            entry.entry.agentSpawn === undefined &&
            !startsImage(entry.entry)
          ) {
            workEntries.push(entry.entry);
          }
        } else if (entry.kind === "message") {
          hidesRevealedMessage ||= input.revealedMessageIds.has(entry.message.id);
        }
      }
    }
    // A turn that settled with nothing to fold away stands without a header. Neither files nor a
    // compacted chat are work of their own: both stay where they are.
    if (!isRunning && !hidesWork) continue;

    const firstEntry = group.entries[0];
    const lastEntry = group.entries.at(-1);
    if (!firstEntry || !lastEntry) continue;

    const status = isRunning ? "running" : "settled";
    const foldId = `turn-fold:${status}:${turnId}`;
    const authoritativeStart =
      input.latestTurn?.turnId === turnId ? input.latestTurn.startedAt : null;
    const durationStart =
      (turnId === firstTurnId ? input.launchTurnDurationStart : null) ??
      authoritativeStart ??
      (isRunning ? input.activeTurnStartedAt : null) ??
      group.startBoundary ??
      firstEntry.createdAt;

    let label: string | null = null;
    if (!isRunning) {
      const authoritativeEnd =
        input.latestTurn?.turnId === turnId ? input.latestTurn.completedAt : null;
      const fallbackEnd =
        maxIsoTimestamp(
          group.terminalEntry ? timelineEntryEnd(group.terminalEntry) : null,
          timelineEntryEnd(lastEntry),
        ) ?? timelineEntryEnd(lastEntry);
      // A turn cannot end before its last visible output. Older projections
      // stamped completion at the first finished assistant message, which made
      // a long turn with an early progress update read "Worked 4s".
      const effectiveEnd = maxIsoTimestamp(authoritativeEnd, fallbackEnd) ?? fallbackEnd;
      const elapsedMs = computeElapsedMs(durationStart, effectiveEnd);
      const duration = elapsedMs === null ? null : formatTurnDuration(elapsedMs);
      const interrupted =
        input.latestTurn?.turnId === turnId && input.latestTurn.state === "interrupted";
      label = !interrupted
        ? duration
          ? `Worked ${duration}`
          : "Worked"
        : input.latestTurnEndedBySession
          ? duration
            ? `Interrupted after ${duration}`
            : "Interrupted"
          : duration
            ? `You stopped after ${duration}`
            : "You stopped this response";
    }

    foldsByAnchorEntryId.set(firstEntry.id, {
      turnId,
      foldId,
      createdAt: firstEntry.createdAt,
      status,
      durationStart,
      label,
      hiddenEntryIds,
      entries: workEntries,
      results: { agents: agentIds.size, images: imageCount, pages: pageCount },
      // A running turn always lists its work. A settled one is folded down to its
      // answer unless the user opened it, was reading in it when it settled, or a
      // search hit or deep link sits inside.
      expanded:
        isRunning ||
        (input.turnFoldExpandedById[foldId] ??
          (input.keptOpenTurnIds.has(turnId) || hidesRevealedMessage)),
    });
  }
  return foldsByAnchorEntryId;
}

export function deriveRevertTurnCountByUserMessageId(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  turnDiffSummaryByAssistantMessageId: ReadonlyMap<MessageId, TurnDiffSummary>;
  inferredCheckpointTurnCountByTurnId: Readonly<Partial<Record<TurnDiffSummary["turnId"], number>>>;
  checkpointFloor?: number | null | undefined;
}): Map<MessageId, number> {
  return deriveRevertTurnCountForMessages({
    messages: input.timelineEntries.flatMap((entry) =>
      entry.kind === "message" ? [entry.message] : [],
    ),
    turnDiffSummaryByAssistantMessageId: input.turnDiffSummaryByAssistantMessageId,
    inferredCheckpointTurnCountByTurnId: input.inferredCheckpointTurnCountByTurnId,
    checkpointFloor: input.checkpointFloor,
  });
}

const EMPTY_TURN_ID_SET: ReadonlySet<TurnId> = new Set();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

type ChapterRow = Extract<MessagesTimelineRow, { kind: "chapter" }>;

interface OpenChapter {
  fold: TurnFold;
  message: ChatMessage | null;
  entries: WorkLogEntry[];
  createdAt: string;
}

/** Thinking and runtime notices lead into the paragraph that follows them. */
function isPreludeEntry(entry: WorkLogEntry): boolean {
  const kind = classifyChapterStep(entry);
  return kind === "think" || kind === "note";
}

/**
 * Builds chapter rows while the main loop walks the timeline. Every assistant
 * paragraph inside an expanded fold opens a chapter; work entries join the
 * open one. Reasoning that immediately precedes a paragraph moves into that
 * paragraph's chapter — it is the thinking the paragraph reports on.
 */
class ChapterAccumulator {
  private open: OpenChapter | null = null;
  private lastRunning: ChapterRow | null = null;

  constructor(
    private readonly options: {
      workGroupExpandedById: Readonly<Record<string, boolean>>;
      rows: MessagesTimelineRow[];
    },
  ) {}

  addEntry(fold: TurnFold, entry: WorkLogEntry) {
    if (!this.open || this.open.fold !== fold) {
      this.close();
      this.open = { fold, message: null, entries: [], createdAt: entry.createdAt };
    }
    this.open.entries.push(entry);
  }

  openWithMessage(fold: TurnFold, message: ChatMessage) {
    let carried: WorkLogEntry[] = [];
    if (this.open && this.open.fold === fold) {
      let cut = this.open.entries.length;
      while (cut > 0 && isPreludeEntry(this.open.entries[cut - 1]!)) {
        cut -= 1;
      }
      carried = this.open.entries.slice(cut);
      this.open.entries = this.open.entries.slice(0, cut);
      if (!this.open.message && this.open.entries.length === 0) {
        // Only thinking/notices so far: they belong to this paragraph, not a chapter of their own.
        this.open = null;
      }
    }
    this.close();
    this.open = {
      fold,
      message,
      entries: carried,
      createdAt: carried[0]?.createdAt ?? message.createdAt,
    };
  }

  close() {
    const open = this.open;
    if (!open) return;
    this.open = null;
    const anchorId = open.message?.id ?? open.entries[0]?.id;
    if (!anchorId) return;
    const id = `chapter:${anchorId}`;
    const row: ChapterRow = {
      kind: "chapter",
      id,
      createdAt: open.createdAt,
      turnId: open.fold.turnId,
      message: open.message,
      entries: open.entries,
      status: "done",
      stepsExpanded: this.options.workGroupExpandedById[chapterStepsExpansionKey(id)] ?? false,
      turnSettled: open.fold.status === "settled",
    };
    this.options.rows.push(row);
    if (open.fold.status === "running") this.lastRunning = row;
  }

  /**
   * The running turn's last chapter is the live one. When something else came after it (a page, a
   * steered message), the turn's live line moves under that: it is always the last thing.
   */
  finalize(
    running: { readonly fold: TurnFold; readonly tail: ChapterTail | null } | null,
    compacting: boolean,
  ) {
    const { rows } = this.options;
    const last = this.lastRunning;
    // The compaction is the live line.
    if (compacting) return;
    if (last && (running === null || rows.at(-1) === last || last.message?.streaming)) {
      last.status = "active";
      return;
    }
    if (running === null) return;
    const live = last?.entries.filter(isRunningStep) ?? [];
    if (last && live.length > 0) {
      last.entries = last.entries.filter((entry) => !live.includes(entry));
      if (last.entries.length === 0 && last.message === null) rows.splice(rows.indexOf(last), 1);
    }
    const id = `chapter:tail:${running.fold.turnId}`;
    rows.push({
      kind: "chapter",
      id,
      createdAt: running.fold.createdAt,
      turnId: running.fold.turnId,
      message: null,
      entries: live,
      status: "active",
      stepsExpanded: false,
      turnSettled: false,
      tail: running.tail,
    });
  }
}

/**
 * Each turn's forkable reply (shared `deriveForkableReplyMessageIds`: the reply the turn ended
 * on, settled), by turn, so the row that ends the turn can offer it whatever kind of row it is.
 */
function deriveForkReplyByTurn(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  latestTurn: TimelineLatestTurn | null,
  unsettledTurnId: TurnId | null,
): ReadonlyMap<TurnId, MessageId> {
  const messages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const forkable = deriveForkableReplyMessageIds({
    messages,
    latestTurn,
    // A turn this view still treats as running is the session's active turn.
    session: { activeTurnId: unsettledTurnId ?? undefined },
  });
  const byTurn = new Map<TurnId, MessageId>();
  if (forkable.size === 0) return byTurn;
  for (const message of messages) {
    if (message.turnId && forkable.has(message.id)) byTurn.set(message.turnId, message.id);
  }
  return byTurn;
}

/**
 * Each answered question back as the request and resolution work rows its exchange stands in
 * for, in the exchange's place.
 */
function withBareUserInputRows(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  if (!entries.some((entry) => entry.kind === "user-input-exchange")) return entries;
  return entries.flatMap((entry): TimelineEntry[] =>
    entry.kind === "user-input-exchange"
      ? entry.workEntries.map((workEntry) => ({
          id: workEntry.id,
          kind: "work",
          createdAt: workEntry.createdAt,
          entry: workEntry,
        }))
      : [entry],
  );
}

export function deriveMessagesTimelineRows(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  latestTurn?: TimelineLatestTurn | null;
  /**
   * The thread's session ended in an error (a restart released it, or its runtime was lost), so
   * an interrupted latest turn was not the person's Stop: it reads "Interrupted", not "You stopped".
   */
  latestTurnEndedBySession?: boolean | undefined;
  runningTurnId?: TurnId | null;
  turnFoldExpandedById?: Readonly<Record<string, boolean>>;
  workGroupExpandedById?: Readonly<Record<string, boolean>>;
  isWorking: boolean;
  /**
   * Keeps the working row up although nothing works: a first send's worktree
   * setup failed, and the row reports it with the message it kept.
   */
  showSetupRow?: boolean | undefined;
  activeTurnStartedAt: string | null;
  /**
   * Counts the thread's first turn from this instant instead of its start: a
   * first send that set up a worktree, so the turn reads as one wait from the
   * moment the message was sent.
   */
  launchTurnDurationStart?: string | null | undefined;
  turnDiffSummaryByAssistantMessageId: ReadonlyMap<MessageId, TurnDiffSummary>;
  revertTurnCountByUserMessageId: ReadonlyMap<MessageId, number>;
  /** Per-turn rollback target for the changed-files card's Undo action. */
  undoTurnCountByTurnId?: ReadonlyMap<TurnId, number> | undefined;
  /** Settled turns that stay open: the user was reading in them when they settled. */
  keptOpenTurnIds?: ReadonlySet<TurnId> | undefined;
  /** Settled turns whose rows still render while their fold closes over them. */
  foldingTurnIds?: ReadonlySet<TurnId> | undefined;
  /** Messages a search or deep link points at: the turn they are folded into opens. */
  revealedMessageIds?: ReadonlySet<string> | undefined;
  /** Offers "Fork from here" (`forkFrom`) on the row that ends each forkable turn. */
  offerFork?: boolean | undefined;
  /** Renders a fork's origin divider; the frozen phone tier shows nothing new. */
  showForkOrigin?: boolean | undefined;
  /**
   * Words for a model or effort change (`describeModelSwitch` with the environment's provider
   * catalog); null hides an invisible change. Absent, no change shows: the frozen phone tier
   * shows nothing new.
   */
  describeModelSwitch?:
    | ((marker: ModelSwitchTimelineEntry) => ModelSwitchDescription | null)
    | undefined;
  /**
   * Renders answered agent questions; the frozen phone tier shows nothing new and keeps their
   * bare "User input" rows.
   */
  showUserInputExchanges?: boolean | undefined;
  /**
   * Ties each steered message into the turn it joined (`SteeredMessageJoin`); the frozen phone
   * tier keeps it a plain message.
   */
  showSteerJoins?: boolean | undefined;
  /**
   * Shows what happened to a turn besides its steps: a compaction that runs or failed, a refused
   * call, a usage limit's reset. The frozen phone tier shows nothing new.
   */
  showTurnEvents?: boolean | undefined;
  /**
   * Agent batches (their timeline entries) with nobody at work: they fold away with their turn.
   * Absent, no batch does: the frozen phone tier keeps them all in view.
   */
  finishedSpawnEntryIds?: ReadonlySet<string> | undefined;
  /** The request the agent waits on, when the transcript is where it is answered. */
  pendingQuestion?: { readonly requestId: string; readonly createdAt: string } | null | undefined;
  /** The thread stopped at its usage limit, and the transcript says so. */
  showUsageLimit?: boolean | undefined;
}): MessagesTimelineRow[] {
  const nextRows: MessagesTimelineRow[] = [];
  const askedEntries = input.showUserInputExchanges
    ? input.timelineEntries
    : withBareUserInputRows(input.timelineEntries);
  const sourceEntries = input.showTurnEvents ? withRefusedCalls(askedEntries) : askedEntries;
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(sourceEntries);
  const unsettledTurnId = deriveUnsettledTurnId(
    input.latestTurn ?? null,
    input.runningTurnId ?? null,
  );
  const forkReplyByTurn = input.offerFork
    ? deriveForkReplyByTurn(sourceEntries, input.latestTurn ?? null, unsettledTurnId)
    : null;
  const forkFromTurn = (turnId: TurnId | null | undefined): TimelineForkRequest | undefined => {
    const messageId = turnId ? forkReplyByTurn?.get(turnId) : undefined;
    return turnId && messageId ? { messageId, turnId } : undefined;
  };
  const timelineEntries = placeRepliesAfterHtmlRenders(sourceEntries, terminalAssistantMessageIds, {
    runningTurnId: unsettledTurnId,
  });
  // A render's completion is not a response boundary: the reply after it still
  // counts from the turn's start.
  const durationStartByMessageId = computeMessageDurationStart(
    timelineEntries.flatMap((entry) =>
      entry.kind === "message" && !isHtmlRenderOnlyMessage(entry.message) ? [entry.message] : [],
    ),
  );
  // The last render row of each turn, which takes over a blank reply's place.
  const lastRenderRowIndexByTurn = new Map<TurnId, number>();
  // Each turn's pages, which its reply lists again as cards.
  const htmlRendersByTurn = collectTurnHtmlRenders(timelineEntries);
  const foldsByAnchorEntryId = deriveTurnFolds({
    timelineEntries,
    terminalAssistantMessageIds,
    latestTurn: input.latestTurn ?? null,
    latestTurnEndedBySession: input.latestTurnEndedBySession ?? false,
    unsettledTurnId,
    activeTurnStartedAt: input.activeTurnStartedAt,
    launchTurnDurationStart: input.launchTurnDurationStart ?? null,
    turnFoldExpandedById: input.turnFoldExpandedById ?? {},
    keptOpenTurnIds: input.keptOpenTurnIds ?? EMPTY_TURN_ID_SET,
    revealedMessageIds: input.revealedMessageIds ?? EMPTY_STRING_SET,
    finishedSpawnEntryIds: input.finishedSpawnEntryIds ?? EMPTY_STRING_SET,
    foldCompactions: input.showTurnEvents === true,
  });
  const pageVersions = numberPageVersions(htmlRendersByTurn);
  const diffSummaryByTurnId = new Map<TurnId, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaryByAssistantMessageId.values()) {
    diffSummaryByTurnId.set(summary.turnId, summary);
  }
  const collapsedEntryIds = new Set<string>();
  // Members of an expanded fold render as chapters instead of loose rows.
  const chapterFoldByEntryId = new Map<string, TurnFold>();
  for (const fold of foldsByAnchorEntryId.values()) {
    const listsChapters = fold.expanded || input.foldingTurnIds?.has(fold.turnId) === true;
    for (const entryId of fold.hiddenEntryIds) {
      if (listsChapters) {
        chapterFoldByEntryId.set(entryId, fold);
      } else {
        collapsedEntryIds.add(entryId);
      }
    }
  }
  let runningFold: TurnFold | null = null;
  const chapters = new ChapterAccumulator({
    workGroupExpandedById: input.workGroupExpandedById ?? {},
    rows: nextRows,
  });
  const attachments = new AttachmentRows(nextRows);
  const foldByTurnId = new Map<TurnId, TurnFold>();
  /** Puts what a folded message published in a row of its own, which stays when the turn folds. */
  const addAttachments = (fold: TurnFold, message: ChatMessage) => {
    if (!message.attachments || message.attachments.length === 0) return;
    chapters.close();
    attachments.add(fold.turnId, message.createdAt, {
      messageId: message.id,
      attachments: message.attachments,
    });
  };

  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) {
      continue;
    }

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id);
    if (turnFold) {
      chapters.close();
      if (turnFold.status === "running") runningFold = turnFold;
      nextRows.push({
        kind: "turn-fold",
        id: turnFold.foldId,
        createdAt: turnFold.createdAt,
        turnId: turnFold.turnId,
        foldId: turnFold.foldId,
        status: turnFold.status,
        durationStart: turnFold.durationStart,
        label: turnFold.label,
        expanded: turnFold.expanded,
        entries: turnFold.entries,
        diffSummary:
          turnFold.status === "settled" ? diffSummaryByTurnId.get(turnFold.turnId) : undefined,
        results: turnFold.results,
      });
      foldByTurnId.set(turnFold.turnId, turnFold);
    }

    if (collapsedEntryIds.has(timelineEntry.id)) {
      const fold = foldByTurnId.get(timelineEntryTurnId(timelineEntry)!);
      if (fold && timelineEntry.kind === "message") addAttachments(fold, timelineEntry.message);
      if (fold && timelineEntry.kind === "work" && startsImage(timelineEntry.entry)) {
        attachments.expect(fold.turnId, timelineEntry.entry);
      }
      continue;
    }

    // Someone outside acted on the chat: its own line, never one of the agent's tool calls.
    if (timelineEntry.kind === "work" && timelineEntry.entry.integration !== undefined) {
      chapters.close();
      nextRows.push({
        kind: "integration-action",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        label: timelineEntry.entry.label,
        integration: timelineEntry.entry.integration,
      });
      continue;
    }

    // The limit's reset came and the thread went on by itself.
    if (
      input.showTurnEvents &&
      timelineEntry.kind === "work" &&
      timelineEntry.entry.resumedAfterLimitAt !== undefined
    ) {
      chapters.close();
      nextRows.push({
        kind: "usage-limit-resumed",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        resetAt: timelineEntry.entry.resumedAfterLimitAt,
      });
      continue;
    }

    const chapterFold = chapterFoldByEntryId.get(timelineEntry.id);
    if (chapterFold) {
      if (timelineEntry.kind === "work" && timelineEntry.entry.agentSpawn === undefined) {
        const { entry } = timelineEntry;
        if (entry.approvalLifecycle === true) {
          // Approvals are answered from the composer's pending card; inside a chapter they would
          // read as phantom running commands. Only a refusal is news (`withRefusedCalls`).
          if (input.showTurnEvents && entry.approval?.decision === "decline" && entry.detail) {
            chapters.addEntry(chapterFold, entry);
          }
        } else if (startsImage(entry)) {
          // The image's tile stands for the call that makes it.
          chapters.close();
          attachments.expect(chapterFold.turnId, entry);
        } else {
          chapters.addEntry(chapterFold, entry);
        }
        continue;
      }
      if (timelineEntry.kind === "message" && timelineEntry.message.role === "assistant") {
        if (!isAttachmentCarrier(timelineEntry.message)) {
          chapters.openWithMessage(chapterFold, timelineEntry.message);
        }
        addAttachments(chapterFold, timelineEntry.message);
        continue;
      }
    }
    chapters.close();

    if (timelineEntry.kind === "work") {
      const groupedEntries = [timelineEntry.entry];
      let cursor = index + 1;
      while (cursor < timelineEntries.length) {
        const nextEntry = timelineEntries[cursor];
        if (
          !nextEntry ||
          nextEntry.kind !== "work" ||
          nextEntry.entry.integration !== undefined ||
          collapsedEntryIds.has(nextEntry.id) ||
          (nextEntry.entry.agentSpawn === undefined && chapterFoldByEntryId.has(nextEntry.id)) ||
          foldsByAnchorEntryId.has(nextEntry.id)
        ) {
          break;
        }
        groupedEntries.push(nextEntry.entry);
        cursor += 1;
      }
      mergeDirectSpawnEntries(groupedEntries);
      // Agents of an open turn whose batch finished fold away with it.
      const foldTurnId = chapterFold?.turnId;
      if (groupedEntries.length < MIN_COLLAPSIBLE_WORK_LOG_ENTRIES) {
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          groupedEntries,
          ...(foldTurnId ? { foldTurnId } : {}),
        });
      } else {
        const groupId = `work-group:${timelineEntry.id}`;
        const expanded = input.workGroupExpandedById?.[groupId] ?? false;
        // Keep agent navigation available, but fold the entire tool run into
        // one summary instead of leaving the latest tool beneath it.
        const hiddenEntries = groupedEntries.filter((entry) => entry.agentSpawn === undefined);
        if (hiddenEntries.length === 0) {
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries,
            ...(foldTurnId ? { foldTurnId } : {}),
          });
          index = cursor - 1;
          continue;
        }
        const hiddenIds = new Set(hiddenEntries.map((entry) => entry.id));
        const visibleEntries = groupedEntries.filter(
          (entry) => entry.agentSpawn !== undefined || !hiddenIds.has(entry.id),
        );
        const renderedEntries = expanded ? groupedEntries : visibleEntries;

        // The recap leads the group: it reads as the heading of the run it
        // folds, and expanding it reveals the rows directly beneath. Every
        // field on the toggle describes the HIDDEN set — a visible spawn
        // row must not flip its wording.
        nextRows.push({
          kind: "work-toggle",
          id: `work-toggle:${timelineEntry.id}`,
          createdAt: timelineEntry.createdAt,
          groupId,
          hiddenCount: hiddenEntries.length,
          expanded,
          onlyToolEntries: hiddenEntries.every((entry) => entry.tone === "tool"),
          summary: summarizeToolCallGroup(hiddenEntries),
        });
        for (const workEntry of renderedEntries) {
          nextRows.push({
            kind: "work",
            id: workEntry.id,
            createdAt: workEntry.createdAt,
            groupedEntries: [workEntry],
          });
        }
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "context-compaction") {
      const { marker } = timelineEntry;
      const live = input.isWorking && isLiveContextCompaction(marker, unsettledTurnId);
      if (!input.showTurnEvents && marker.state !== "compacted") continue;
      // A session that died in the middle never said how it ended.
      if (marker.state === "compacting" && !live) continue;
      nextRows.push({
        kind: "context-compaction",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        marker,
        live,
        ...(chapterFold ? { foldTurnId: chapterFold.turnId } : {}),
      });
      continue;
    }

    if (timelineEntry.kind === "context-handoff") {
      nextRows.push({
        kind: "context-handoff",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        marker: timelineEntry.marker,
      });
      continue;
    }

    if (timelineEntry.kind === "model-switch") {
      const description = input.describeModelSwitch?.(timelineEntry.marker) ?? null;
      if (description !== null) {
        nextRows.push({
          kind: "model-switch",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          description,
        });
      }
      continue;
    }

    if (timelineEntry.kind === "fork-origin") {
      if (input.showForkOrigin) {
        nextRows.push({
          kind: "fork-origin",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          marker: timelineEntry.marker,
        });
      }
      continue;
    }

    // Only where they are shown: elsewhere `withBareUserInputRows` took them out.
    if (timelineEntry.kind === "user-input-exchange") {
      nextRows.push({
        kind: "user-input-exchange",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        exchange: timelineEntry.exchange,
      });
      continue;
    }

    // Resolved once: the summary supplies both the changed-files card and the
    // turn identity its Undo action rolls back to.
    const assistantTurnDiffSummary =
      timelineEntry.message.role === "assistant"
        ? input.turnDiffSummaryByAssistantMessageId.get(timelineEntry.message.id)
        : undefined;
    const assistantUndoTurnCount = assistantTurnDiffSummary
      ? input.undoTurnCountByTurnId?.get(assistantTurnDiffSummary.turnId)
      : undefined;

    if (isHtmlRenderOnlyMessage(timelineEntry.message)) {
      const { message } = timelineEntry;
      const renders = (message.attachments ?? []).flatMap((attachment) => {
        const render = readHtmlRenderAttachment(attachment);
        return render === undefined ? [] : [render];
      });
      // A page-only turn ends on its latest carrier, which is then its reply.
      const pageForkFrom = forkFromTurn(message.turnId);
      const forkFrom = pageForkFrom?.messageId === message.id ? pageForkFrom : undefined;
      renders.forEach(({ attachment, htmlRender }, renderIndex) => {
        const last = renderIndex === renders.length - 1;
        if (last && message.turnId) lastRenderRowIndexByTurn.set(message.turnId, nextRows.length);
        nextRows.push({
          kind: "html-render",
          id: `html-render:${message.id}:${attachment.id}`,
          createdAt: timelineEntry.createdAt,
          messageId: message.id,
          attachment,
          htmlRender,
          // A turn whose last message is a render keys its changed files on it.
          assistantTurnDiffSummary: last ? assistantTurnDiffSummary : undefined,
          assistantUndoTurnCount: last ? assistantUndoTurnCount : undefined,
          ...(last && forkFrom ? { forkFrom } : {}),
        });
      });
      continue;
    }

    const renderRowIndex = timelineEntry.message.turnId
      ? lastRenderRowIndexByTurn.get(timelineEntry.message.turnId)
      : undefined;
    if (
      renderRowIndex !== undefined &&
      terminalAssistantMessageIds.has(timelineEntry.message.id) &&
      isBlankSettledReply(timelineEntry.message)
    ) {
      // The turn answered with its page alone: no "(empty response)" under it.
      const renderRow = nextRows[renderRowIndex];
      // The page stands in for the blank reply, so it offers the fork from that reply.
      const blankForkFrom = forkFromTurn(timelineEntry.message.turnId);
      const forkFrom =
        blankForkFrom?.messageId === timelineEntry.message.id ? blankForkFrom : undefined;
      if (renderRow?.kind === "html-render") {
        const takesSummary = renderRow.assistantTurnDiffSummary === undefined;
        nextRows[renderRowIndex] = {
          ...renderRow,
          ...(takesSummary ? { assistantTurnDiffSummary, assistantUndoTurnCount } : {}),
          ...(forkFrom ? { forkFrom } : {}),
          standsInFor: timelineEntry.message.id,
        };
      }
      continue;
    }

    // The changed-files card closes the turn: a reply below the turn's render
    // takes it over when the server keyed it on the render's message.
    let replyTurnDiffSummary = assistantTurnDiffSummary;
    let replyUndoTurnCount = assistantUndoTurnCount;
    const renderRow = renderRowIndex === undefined ? undefined : nextRows[renderRowIndex];
    if (
      renderRowIndex !== undefined &&
      renderRow?.kind === "html-render" &&
      renderRow.assistantTurnDiffSummary !== undefined &&
      replyTurnDiffSummary === undefined &&
      terminalAssistantMessageIds.has(timelineEntry.message.id)
    ) {
      replyTurnDiffSummary = renderRow.assistantTurnDiffSummary;
      replyUndoTurnCount = renderRow.assistantUndoTurnCount;
      nextRows[renderRowIndex] = {
        ...renderRow,
        assistantTurnDiffSummary: undefined,
        assistantUndoTurnCount: undefined,
      };
    }

    const isReply =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id);
    const turnHtmlRenders =
      isReply && timelineEntry.message.turnId
        ? htmlRendersByTurn.get(timelineEntry.message.turnId)
        : undefined;
    // The turn's last row offers its fork, also when that row is a file the
    // turn published after its text reply (the fork still ends with the turn).
    const replyForkFrom = isReply ? forkFromTurn(timelineEntry.message.turnId) : undefined;
    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message: timelineEntry.message,
      durationStart:
        durationStartByMessageId.get(timelineEntry.message.id) ?? timelineEntry.message.createdAt,
      showAssistantCopyButton: isReply,
      assistantTurnDiffSummary: replyTurnDiffSummary,
      revertTurnCount:
        timelineEntry.message.role === "user"
          ? input.revertTurnCountByUserMessageId.get(timelineEntry.message.id)
          : undefined,
      assistantUndoTurnCount: replyUndoTurnCount,
      turnHtmlRenders: turnHtmlRenders?.map((render) => ({
        // The carrier's own id, widened by the shared helper.
        messageId: render.messageId as MessageId,
        attachment: render.attachment,
        htmlRender: render.htmlRender,
        version: pageVersions.get(render.attachment.id) ?? 1,
      })),
      ...(replyForkFrom ? { forkFrom: replyForkFrom } : {}),
    });
  }

  chapters.close();
  attachments.finish(input.isWorking ? unsettledTurnId : null);
  if (input.pendingQuestion) {
    nextRows.push({
      kind: "pending-question",
      id: `pending-question:${input.pendingQuestion.requestId}`,
      createdAt: input.pendingQuestion.createdAt,
    });
  }
  const last = nextRows.at(-1);
  const compacting = last?.kind === "context-compaction" && last.live;
  chapters.finalize(
    runningFold && !compacting ? { fold: runningFold, tail: tailAfter(nextRows) } : null,
    compacting,
  );
  if (input.showSteerJoins) {
    joinSteeredMessages(nextRows, {
      timelineEntries,
      workingTurnId: input.isWorking ? unsettledTurnId : null,
      foldByTurnId,
    });
  }

  if ((input.isWorking || input.showSetupRow) && runningFold === null && !compacting) {
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      createdAt: input.activeTurnStartedAt,
    });
  }
  if (input.showUsageLimit) {
    nextRows.push({ kind: "usage-limit", id: "usage-limit-row", createdAt: null });
  }

  return nextRows;
}

/** Builds the rows of what the agents published, and holds the places of images on their way. */
class AttachmentRows {
  private open: { readonly index: number; readonly turnId: TurnId; expected: number } | null = null;

  constructor(private readonly rows: MessagesTimelineRow[]) {}

  add(turnId: TurnId, createdAt: string, source: TimelineAttachmentSource) {
    const row = this.rowFor(turnId, `attachments:${source.messageId}`, createdAt);
    this.replace({ ...row, sources: [...row.sources, source] });
  }

  /** An image is being made, or was: its file follows in a message of its own. */
  expect(turnId: TurnId, entry: WorkLogEntry) {
    const row = this.rowFor(turnId, `attachments:${entry.id}`, entry.createdAt);
    this.open!.expected += 1;
    this.replace(row);
  }

  /** What was expected and is not here yet is on its way while its turn works, else it never came. */
  finish(workingTurnId: TurnId | null) {
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      const row = this.rows[index]!;
      if (row.kind !== "attachments") continue;
      const pendingImages = row.turnId === workingTurnId ? row.pendingImages : 0;
      if (row.sources.length === 0 && pendingImages === 0) this.rows.splice(index, 1);
      else if (pendingImages !== row.pendingImages) this.rows[index] = { ...row, pendingImages };
    }
  }

  private rowFor(turnId: TurnId, id: string, createdAt: string): AttachmentsRow {
    const lastIndex = this.rows.length - 1;
    const last = this.rows[lastIndex];
    // The thought before an image, or between two of them, does not break them up.
    if (last?.kind === "attachments" && last.turnId === turnId && this.open?.index === lastIndex) {
      return last;
    }
    const row: AttachmentsRow = {
      kind: "attachments",
      id,
      createdAt,
      turnId,
      sources: [],
      pendingImages: 0,
    };
    this.open = { index: this.rows.length, turnId, expected: 0 };
    this.rows.push(row);
    return row;
  }

  private replace(row: AttachmentsRow) {
    const open = this.open!;
    const images = row.sources.reduce(
      (count, source) => count + source.attachments.filter(isChatImageAttachment).length,
      0,
    );
    this.rows[open.index] = { ...row, pendingImages: Math.max(0, open.expected - images) };
  }
}

type AttachmentsRow = Extract<MessagesTimelineRow, { kind: "attachments" }>;

/** What the running turn does under a row that is no step of it. */
function tailAfter(rows: ReadonlyArray<MessagesTimelineRow>): ChapterTail | null {
  const last = rows.at(-1);
  if (last?.kind === "attachments" && last.pendingImages > 0) {
    return { type: "images", count: last.pendingImages };
  }
  const spawn = last?.kind === "work" ? last.groupedEntries.at(-1)?.agentSpawn : undefined;
  return spawn ? { type: "agents", spawn } : null;
}

/** Each page's place among the thread's pages of the same title, by attachment, from 1. */
function numberPageVersions(
  rendersByTurn: ReturnType<typeof collectTurnHtmlRenders>,
): ReadonlyMap<string, number> {
  const versions = new Map<string, number>();
  const countByTitle = new Map<string, number>();
  for (const renders of rendersByTurn.values()) {
    for (const { attachment, htmlRender } of renders) {
      const version = (countByTitle.get(htmlRender.title) ?? 0) + 1;
      countByTitle.set(htmlRender.title, version);
      versions.set(attachment.id, version);
    }
  }
  return versions;
}

/** How long a turn took, in the whole seconds its header counted while it worked. */
export function formatTurnDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.round(durationMs / 1_000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1_000);
}

/** Whether a work row is only its agents' line, which stands among the turn's steps. */
export function isAgentSpawnWorkRow(row: Extract<MessagesTimelineRow, { kind: "work" }>): boolean {
  return row.groupedEntries.every((entry) => entry.agentSpawn !== undefined);
}

/** Marks each steered message with whether, and when, its turn went on after it. */
function joinSteeredMessages(
  rows: MessagesTimelineRow[],
  input: {
    readonly timelineEntries: ReadonlyArray<TimelineEntry>;
    readonly workingTurnId: TurnId | null;
    readonly foldByTurnId: ReadonlyMap<TurnId, TurnFold>;
  },
): void {
  const { timelineEntries, workingTurnId, foldByTurnId } = input;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind !== "message" || row.message.role !== "user") continue;
    const turnId = row.message.turnId;
    if (row.message.dispatchMode !== "steer" || !turnId) continue;
    const entryIndex = timelineEntries.findIndex((entry) => entry.id === row.id);
    const next = timelineEntries.find(
      (entry, candidate) => candidate > entryIndex && timelineEntryTurnId(entry) === turnId,
    );
    const start = foldByTurnId.get(turnId)?.durationStart;
    const steer: SteeredMessageJoin = next
      ? {
          state: "joined",
          afterMs: start ? computeElapsedMs(start, next.createdAt) : null,
        }
      : { state: turnId === workingTurnId ? "waiting" : "stopped" };
    rows[index] = { ...row, steer };
  }
}

/**
 * The messages a row shows, for scrolling to and highlighting one (a fork's origin, a search hit,
 * a deep link). A render row also stands in for the blank reply its turn ended on.
 */
export function messagesOfTimelineRow(row: MessagesTimelineRow): TimelineRowMessages {
  switch (row.kind) {
    case "message":
      return { messageId: row.message.id };
    case "chapter":
      return { messageId: row.message?.id ?? null };
    case "html-render":
      return { messageId: row.messageId, standsInFor: row.standsInFor ?? null };
    case "attachments":
      return { messageId: row.sources[0]?.messageId ?? null };
    default:
      return { messageId: null };
  }
}

/** The row a link to `messageId` lands on (the shared rule), or -1 while it is not loaded. */
export function findMessagesTimelineRowIndex(
  rows: ReadonlyArray<MessagesTimelineRow>,
  messageId: MessageId,
): number {
  return findTimelineMessageRowIndex(rows, messageId, messagesOfTimelineRow);
}

/** The turn a row belongs to, or null for a row outside any turn (a user message, a marker). */
export function timelineRowTurnId(row: MessagesTimelineRow): TurnId | null {
  switch (row.kind) {
    case "message":
      return row.message.turnId ?? null;
    case "work":
      return row.groupedEntries[0]?.turnId ?? null;
    case "turn-fold":
    case "chapter":
    case "attachments":
      return row.turnId;
    case "context-compaction":
      return row.foldTurnId ?? null;
    default:
      return null;
  }
}

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

/** Shallow field comparison per row variant — avoids deep equality cost. */
function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false;

  switch (a.kind) {
    case "working":
      return a.createdAt === (b as typeof a).createdAt;

    case "turn-fold": {
      const bf = b as typeof a;
      return (
        a.createdAt === bf.createdAt &&
        a.foldId === bf.foldId &&
        a.status === bf.status &&
        a.durationStart === bf.durationStart &&
        a.label === bf.label &&
        a.expanded === bf.expanded &&
        a.results.agents === bf.results.agents &&
        a.results.images === bf.results.images &&
        a.results.pages === bf.results.pages &&
        a.diffSummary === bf.diffSummary &&
        areWorkEntriesUnchanged(a.entries, bf.entries)
      );
    }

    case "work-toggle": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        a.expanded === bw.expanded &&
        a.onlyToolEntries === bw.onlyToolEntries &&
        // The label is derived from the folded run's composition, so it changes
        // exactly when the recap would render differently.
        a.summary?.label === bw.summary?.label
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "work":
      return areWorkRowsUnchanged(a, b as typeof a);

    case "context-compaction": {
      const bc = b as typeof a;
      return a.marker === bc.marker && a.live === bc.live && a.foldTurnId === bc.foldTurnId;
    }

    case "pending-question":
    case "usage-limit":
      return true;

    case "usage-limit-resumed":
      return a.resetAt === (b as typeof a).resetAt;

    case "attachments": {
      const ba = b as typeof a;
      return (
        a.pendingImages === ba.pendingImages &&
        a.sources.length === ba.sources.length &&
        a.sources.every((source, index) => {
          const other = ba.sources[index]!;
          return (
            source.messageId === other.messageId &&
            areChatAttachmentsUnchanged(source.attachments, other.attachments)
          );
        })
      );
    }

    case "chapter": {
      const bc = b as typeof a;
      if (
        a.createdAt !== bc.createdAt ||
        a.status !== bc.status ||
        a.stepsExpanded !== bc.stepsExpanded ||
        a.turnSettled !== bc.turnSettled ||
        !areChapterTailsUnchanged(a.tail ?? null, bc.tail ?? null)
      ) {
        return false;
      }
      if (
        a.message !== bc.message &&
        (!a.message || !bc.message || !areMessagesUnchanged(a.message, bc.message))
      ) {
        return false;
      }
      return areWorkEntriesUnchanged(a.entries, bc.entries);
    }

    case "context-handoff":
      return a.marker === (b as typeof a).marker;

    case "fork-origin":
      // The shared decoder caches one marker per activity record.
      return a.marker === (b as typeof a).marker;

    case "integration-action":
      // One activity is one action: neither its words nor its integration change.
      return a.label === (b as typeof a).label;

    case "model-switch":
      return a.description.label === (b as typeof a).description.label;

    case "user-input-exchange":
      // The shared derivation caches one exchange per answered request.
      return a.exchange === (b as typeof a).exchange;

    case "html-render": {
      // Rows rebuild on every thread update; an equal page must keep its
      // mounted frame, or the page would reload.
      const bh = b as typeof a;
      return (
        a.createdAt === bh.createdAt &&
        a.messageId === bh.messageId &&
        areChatAttachmentUnchanged(a.attachment, bh.attachment) &&
        htmlRenderMetadataEqual(a.htmlRender, bh.htmlRender) &&
        a.assistantTurnDiffSummary === bh.assistantTurnDiffSummary &&
        a.assistantUndoTurnCount === bh.assistantUndoTurnCount &&
        a.forkFrom?.messageId === bh.forkFrom?.messageId &&
        a.standsInFor === bh.standsInFor
      );
    }

    case "message": {
      const bm = b as typeof a;
      return (
        areMessagesUnchanged(a.message, bm.message) &&
        a.durationStart === bm.durationStart &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantTurnDiffSummary === bm.assistantTurnDiffSummary &&
        a.revertTurnCount === bm.revertTurnCount &&
        a.assistantUndoTurnCount === bm.assistantUndoTurnCount &&
        a.forkFrom?.messageId === bm.forkFrom?.messageId &&
        areSteerJoinsUnchanged(a.steer, bm.steer) &&
        areTurnHtmlRendersUnchanged(a.turnHtmlRenders, bm.turnHtmlRenders)
      );
    }
  }
}

function areChapterTailsUnchanged(previous: ChapterTail | null, next: ChapterTail | null): boolean {
  if (previous === null || next === null) return previous === next;
  return previous.type === "images"
    ? next.type === "images" && previous.count === next.count
    : next.type === "agents" && areAgentSpawnsUnchanged(previous.spawn, next.spawn);
}

function areSteerJoinsUnchanged(
  previous: SteeredMessageJoin | undefined,
  next: SteeredMessageJoin | undefined,
): boolean {
  return (
    previous?.state === next?.state &&
    (previous?.state !== "joined" ||
      previous.afterMs === (next as Extract<SteeredMessageJoin, { state: "joined" }>).afterMs)
  );
}

function areTurnHtmlRendersUnchanged(
  previous: ReadonlyArray<TimelineTurnHtmlRender> | undefined,
  next: ReadonlyArray<TimelineTurnHtmlRender> | undefined,
): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined || previous.length !== next.length) {
    return false;
  }
  return previous.every((render, index) => {
    const other = next[index]!;
    return (
      render.messageId === other.messageId &&
      render.version === other.version &&
      areChatAttachmentUnchanged(render.attachment, other.attachment) &&
      htmlRenderMetadataEqual(render.htmlRender, other.htmlRender)
    );
  });
}

/**
 * At most one direct-spawn CTA per work block. Agents spawned across turns
 * (or reported without a turn) land as separate batches; side by side they
 * read as a wall of "Kicked off 1 subagent". The first row anchors the merged
 * batch; the Agents panel and composer chip carry the per-agent detail.
 * Workflow CTAs stay separate: each names its own run.
 */
function mergeDirectSpawnEntries(entries: WorkLogEntry[]): void {
  let anchorIndex = -1;
  let agentTaskIds: string[] | null = null;
  let writeIndex = 0;
  for (const entry of entries) {
    if (entry.agentSpawn && entry.agentSpawn.workflowId === null) {
      if (anchorIndex === -1) {
        anchorIndex = writeIndex;
      } else {
        agentTaskIds ??= [...entries[anchorIndex]!.agentSpawn!.agentTaskIds];
        for (const taskId of entry.agentSpawn.agentTaskIds) {
          if (!agentTaskIds.includes(taskId)) agentTaskIds.push(taskId);
        }
        continue;
      }
    }
    entries[writeIndex] = entry;
    writeIndex += 1;
  }
  entries.length = writeIndex;
  if (agentTaskIds) {
    const anchor = entries[anchorIndex]!;
    entries[anchorIndex] = { ...anchor, agentSpawn: { workflowId: null, agentTaskIds } };
  }
}

function areWorkRowsUnchanged(
  previous: Extract<MessagesTimelineRow, { kind: "work" }>,
  next: Extract<MessagesTimelineRow, { kind: "work" }>,
): boolean {
  if (previous.createdAt !== next.createdAt || previous.foldTurnId !== next.foldTurnId) {
    return false;
  }
  return areWorkEntriesUnchanged(previous.groupedEntries, next.groupedEntries);
}

function areWorkEntriesUnchanged(
  previous: ReadonlyArray<WorkLogEntry>,
  next: ReadonlyArray<WorkLogEntry>,
): boolean {
  return (
    previous.length === next.length &&
    previous.every((entry, index) => areWorkLogEntriesUnchanged(entry, next[index]!))
  );
}

function areMessagesUnchanged(previous: ChatMessage, next: ChatMessage): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.role === next.role &&
      previous.text === next.text &&
      previous.textPreview?.fullLength === next.textPreview?.fullLength &&
      areChatAttachmentsUnchanged(previous.attachments, next.attachments) &&
      previous.turnId === next.turnId &&
      previous.createdAt === next.createdAt &&
      previous.completedAt === next.completedAt &&
      previous.streaming === next.streaming &&
      previous.dispatchMode === next.dispatchMode)
  );
}

function areWorkLogEntriesUnchanged(previous: WorkLogEntry, next: WorkLogEntry): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.createdAt === next.createdAt &&
      previous.label === next.label &&
      previous.detail === next.detail &&
      previous.command === next.command &&
      previous.rawCommand === next.rawCommand &&
      areStringArraysUnchanged(previous.changedFiles, next.changedFiles) &&
      areChangedFileStatsUnchanged(previous.changedFileStats, next.changedFileStats) &&
      previous.completed === next.completed &&
      previous.tone === next.tone &&
      previous.toolTitle === next.toolTitle &&
      previous.itemType === next.itemType &&
      previous.requestKind === next.requestKind &&
      previous.turnId === next.turnId &&
      previous.output === next.output &&
      previous.outputPreviewActivityId === next.outputPreviewActivityId &&
      previous.outputPreviewBytes === next.outputPreviewBytes &&
      previous.exitCode === next.exitCode &&
      previous.startedAt === next.startedAt &&
      previous.lastActivityAt === next.lastActivityAt &&
      areDeviceToolsUnchanged(previous.deviceTool, next.deviceTool) &&
      areAgentSpawnsUnchanged(previous.agentSpawn, next.agentSpawn))
  );
}

// Arguments come straight from the activity payload, so their identity tracks the activity's.
function areDeviceToolsUnchanged(
  previous: WorkLogEntry["deviceTool"],
  next: WorkLogEntry["deviceTool"],
): boolean {
  return (
    previous === next ||
    (previous?.name === next?.name &&
      previous?.server === next?.server &&
      previous?.input === next?.input)
  );
}

function areAgentSpawnsUnchanged(
  previous: WorkLogEntry["agentSpawn"],
  next: WorkLogEntry["agentSpawn"],
): boolean {
  return (
    previous === next ||
    (previous !== undefined &&
      next !== undefined &&
      previous.workflowId === next.workflowId &&
      areStringArraysUnchanged(previous.agentTaskIds, next.agentTaskIds))
  );
}

function areChangedFileStatsUnchanged(
  previous: WorkLogEntry["changedFileStats"],
  next: WorkLogEntry["changedFileStats"],
): boolean {
  if (previous === next) {
    return true;
  }
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) {
    return false;
  }
  for (let index = 0; index < previousLength; index += 1) {
    const previousStat = previous?.[index];
    const nextStat = next?.[index];
    if (
      !previousStat ||
      !nextStat ||
      previousStat.path !== nextStat.path ||
      previousStat.kind !== nextStat.kind ||
      previousStat.additions !== nextStat.additions ||
      previousStat.deletions !== nextStat.deletions
    ) {
      return false;
    }
  }
  return true;
}

function areStringArraysUnchanged(
  previous: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string> | undefined,
): boolean {
  if (previous === next) {
    return true;
  }
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) {
    return false;
  }
  for (let index = 0; index < previousLength; index += 1) {
    if (previous?.[index] !== next?.[index]) {
      return false;
    }
  }
  return true;
}

function areChatAttachmentsUnchanged(
  previous: ReadonlyArray<ChatAttachment> | undefined,
  next: ReadonlyArray<ChatAttachment> | undefined,
): boolean {
  if (previous === next) {
    return true;
  }
  const previousLength = previous?.length ?? 0;
  const nextLength = next?.length ?? 0;
  if (previousLength !== nextLength) {
    return false;
  }
  for (let index = 0; index < previousLength; index += 1) {
    const previousAttachment = previous?.[index];
    const nextAttachment = next?.[index];
    if (
      !previousAttachment ||
      !nextAttachment ||
      !areChatAttachmentUnchanged(previousAttachment, nextAttachment)
    ) {
      return false;
    }
  }
  return true;
}

function areChatAttachmentUnchanged(previous: ChatAttachment, next: ChatAttachment): boolean {
  if (previous === next) return true;
  if (
    previous.type !== next.type ||
    previous.id !== next.id ||
    previous.name !== next.name ||
    previous.mimeType !== next.mimeType ||
    previous.sizeBytes !== next.sizeBytes
  ) {
    return false;
  }
  if (isChatFileAttachment(previous) && isChatFileAttachment(next)) {
    // Whether (and at what size) a file shows as an inline render.
    const previousRender = readHtmlRenderAttachment(previous)?.htmlRender;
    const nextRender = readHtmlRenderAttachment(next)?.htmlRender;
    return previousRender === undefined || nextRender === undefined
      ? previousRender === nextRender
      : htmlRenderMetadataEqual(previousRender, nextRender);
  }
  if (!isChatImageAttachment(previous) || !isChatImageAttachment(next)) {
    return true;
  }
  return previous.previewUrl === next.previewUrl;
}
