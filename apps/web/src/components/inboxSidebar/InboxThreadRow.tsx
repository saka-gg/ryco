import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { isThreadWokeUnseen, resolveSnoozePresets } from "@ryco/shared/threadSnooze";
import {
  ArrowLeftRightIcon,
  CheckIcon,
  ClockIcon,
  GitBranchIcon,
  GitForkIcon,
  LoaderCircleIcon,
  MoreHorizontalIcon,
  ShieldAlertIcon,
  Undo2Icon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { memo, useCallback, useMemo, useRef, useState } from "react";

import { endPaneDrag, startPaneDrag } from "../../chatPanesStore";
import { retainWorkspaceInteraction } from "../../environments/retainWorkspaceInteraction";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useSettings } from "../../hooks/useSettings";
import { useGitStatus } from "../../lib/gitStatusState";
import { openExternalLink } from "../../lib/openExternalLink";
import { buildPullRequestLocation } from "../../pullRequestsRoute";
import { cn } from "../../lib/utils";
import { resolveSourceControlRefreshDelay } from "../../rpc/sourceControlRefreshPolicy";
import { useSourceControlChangeRequestDetail } from "../../rpc/useSourceControl";
import {
  getSourceControlPresentation,
  resolveChangeRequestPresentation,
} from "../../sourceControlPresentation";
import { dispatchThreadSettlement, dispatchThreadSnooze } from "../../threadLifecycleCommands";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { formatElapsedClockLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { DeviceIcon } from "../DeviceIcon";
import { isCompletionUnseen } from "../Sidebar.logic";
import { TemporaryRowHint, TemporaryRowMark } from "../temporaryChat/TemporaryChatSlots";
import { ThreadTagChips } from "../ThreadTagChips";
import { ThreadTerminalIndicator, useThreadTerminalStatus } from "../ThreadTerminalStatus";
import { FollowUpQueueMark } from "../sidebar/FollowUpQueueMark";
import type { useThreadMenuActions } from "../sidebar/hooks/useThreadMenuActions";
import {
  SOURCE_CONTROL_VISIBILITY_HYSTERESIS,
  useIsIntersectingViewport,
} from "../sidebar/hooks/useHasIntersectedViewport";
import {
  isNavigationPress,
  noteThreadHoverEnd,
  noteThreadHoverIntent,
  noteThreadPressIntent,
  preloadDraftRoute,
} from "../sidebar/threadNavigationIntent";
import {
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  Menu,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { InboxPullRequestBadges } from "./InboxPullRequestBadges";
import { InboxPullRequestTally } from "./InboxPullRequestTally";
import { resolveInboxRowPullRequests } from "./inboxPullRequestTally.logic";
import {
  resolveInboxChangeStats,
  resolveInboxPullRequest,
  resolveInboxPullRequests,
} from "./inboxPullRequests";
import type { InboxPreviewHandle } from "./InboxHoverLayer";
import { InboxHint } from "./InboxRowHint";
import { InboxProjectIcon } from "./InboxProjectIcon";
import type { InboxRowPreviewPayload } from "./InboxRowPreview";
import {
  formatInboxAge,
  formatInboxDayTime,
  inboxGlyphHint,
  inboxGlyphLabel,
  inboxTimeHint,
  type InboxStateLine,
  resolveInboxGlyph,
  resolveInboxStateLine,
} from "./inboxRowPresentation";
import type { InboxSidebarRow } from "./inboxSidebarModel";
import { InboxStatusGlyph } from "./InboxStatusGlyph";
import { InboxSelectionMenuItems, InboxThreadMenuItems } from "./InboxThreadMenu";
import { useInboxRowPreviewIntent } from "./useInboxRowPreviewIntent";
import type { InboxMenuSelection, InboxRowSelection } from "./useInboxRowSelection";
import {
  INBOX_ROW_LEAVING_EVENT,
  readInboxMotionDurationMs,
  useInboxClock,
  useInboxEnterAnimation,
} from "./useInboxListMotion";

export type InboxThreadActions = Pick<
  ReturnType<typeof useThreadMenuActions>,
  "listThreadMenuActions" | "performThreadMenuAction"
>;

const LINE_TONE: Record<InboxStateLine["kind"], string> = {
  attention: "font-medium text-warning-foreground",
  woke: "font-medium text-warning-foreground",
  error: "text-destructive-foreground",
  status: "text-muted-foreground",
  workspace: "text-muted-foreground",
};

const LINE_IN: Keyframe[] = [
  { opacity: 0, transform: "translateY(6px)" },
  { opacity: 1, transform: "none" },
];
const LINE_IN_OPTIONS: KeyframeAnimationOptions = {
  duration: 360,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
};

/** Keyed by its content kind, so a state change rolls the new line in. */
function StateLine(props: { readonly line: InboxStateLine; readonly row: InboxSidebarRow }) {
  const ref = useInboxEnterAnimation<HTMLSpanElement>(LINE_IN, LINE_IN_OPTIONS);
  if (props.line.kind !== "workspace") {
    return (
      <span ref={ref} className={cn("min-w-0 flex-1 truncate", LINE_TONE[props.line.kind])}>
        {props.line.text}
      </span>
    );
  }
  const WorkspaceIcon = props.row.isWorktree ? GitForkIcon : GitBranchIcon;
  const workspace = props.row.branchLabel ?? props.row.workspaceLabel;
  return (
    <span
      ref={ref}
      aria-label={`${props.row.isWorktree ? "Worktree" : "Original directory"}: ${workspace}`}
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <WorkspaceIcon aria-hidden className="size-[11px] shrink-0 opacity-70" />
      <span className="truncate">{workspace}</span>
    </span>
  );
}

function RunningClock(props: { readonly since: string }) {
  const now = useInboxClock();
  return <>{formatElapsedClockLabel(props.since, now)}</>;
}

/**
 * Glyph row. Line 1: status glyph · title. Line 2: the project icon sits under
 * the glyph, then the state line, the change request and the time. Settled and
 * snoozed rows collapse to one line led by the project icon.
 *
 * Memoized: the list passes the same props to a row that did not change, so
 * every callback it receives takes the row and must be stable.
 */
export const InboxThreadRow = memo(function InboxThreadRow(props: {
  readonly threadActions?: InboxThreadActions | undefined;
  readonly row: InboxSidebarRow;
  readonly active: boolean;
  readonly motionEnabled: boolean;
  readonly connectingForSettlement: boolean;
  readonly onConnectForSettlement: (row: InboxSidebarRow) => void;
  readonly previewHandle: InboxPreviewHandle;
  readonly onOpenRow: (row: InboxSidebarRow) => void;
  /**
   * The row is a thread of an open work group: one line, whatever its state. The group says
   * where the work lives; the row adds its machine when the group spans several.
   */
  readonly groupMember?: "own-machine" | "names-machine" | undefined;
  /** It exchanges messages with a thread other than the ones it started or was started by. */
  readonly messagesOthers?: boolean | undefined;
  /** Absent where rows cannot be selected (the frozen phone tier). */
  readonly selection?: InboxRowSelection | undefined;
}) {
  const { row } = props;
  // A new thread not sent yet: it opens its draft and is never settled, snoozed or dragged.
  const isDraft = row.draftId !== undefined;
  const isPhone = usePresentationTier() === "phone";
  const navigate = useNavigate();
  const rowProject = row.project;
  const openPullRequestInApp = useCallback(
    (pr: { readonly number: number }) => {
      if (!rowProject) return;
      void navigate(
        buildPullRequestLocation({
          environmentId: rowProject.environmentId,
          projectId: rowProject.id,
          number: pr.number,
        }),
      );
    },
    [navigate, rowProject],
  );
  const threadRef = useMemo(
    () => scopeThreadRef(row.environmentId, row.threadId),
    [row.environmentId, row.threadId],
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const inSelection = useThreadSelectionStore((state) => state.selectedThreadKeys.has(row.key));
  const selected = inSelection && props.selection !== undefined;
  // Taken when a menu opens: clicks in the menu never read a selection that changed since.
  const [menuSelection, setMenuSelection] = useState<InboxMenuSelection | null>(null);
  const [sending, setSending] = useState(false);
  const pending = sending || props.connectingForSettlement;
  const [settling, setSettling] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const [setVisibilityNode, isIntersecting] = useIsIntersectingViewport(
    undefined,
    SOURCE_CONTROL_VISIBILITY_HYSTERESIS,
  );
  const sourceControlEnabled = row.sourceControlEnabled && (props.active || isIntersecting);
  const gitStatusTarget = useMemo(
    () => ({ environmentId: row.environmentId, cwd: row.branchLabel ? row.gitCwd : null }),
    [row.environmentId, row.branchLabel, row.gitCwd],
  );
  // The row shows the branch's change request and provider: the summary view
  // (no git status, diffs or fetch per visible folder).
  const gitStatus = useGitStatus(gitStatusTarget, {
    enabled: sourceControlEnabled,
    view: "summary",
  });
  // Working-tree numbers appear only on the hover card, so full status is
  // read only while the pointer or focus is on this row (and briefly after,
  // while the card can still be read).
  const workingTreeWanted = useInboxRowPreviewIntent();
  const workingTreeStatus = useGitStatus(gitStatusTarget, {
    enabled: sourceControlEnabled && workingTreeWanted.active,
  });
  const currentPr = resolveInboxPullRequest(row, gitStatus.data);
  const refreshMode = useSettings((settings) => settings.sourceControlRefreshMode);
  const detail = useSourceControlChangeRequestDetail(
    {
      environmentId: row.environmentId,
      cwd: row.gitCwd,
      reference: currentPr ? String(currentPr.number) : null,
      // Every visible row polls its change request: other rows read it as a
      // row glyph, queued behind the focused thread's surfaces. The active
      // row is one of those surfaces and shares their key.
      ...(props.active ? {} : { view: "row" as const }),
      enabled: sourceControlEnabled,
    },
    (data) =>
      resolveSourceControlRefreshDelay({
        mode: refreshMode,
        phase:
          data?.state === "open" || data?.stack?.entries.some((entry) => entry.state === "open")
            ? "active"
            : "settled",
      }),
  );
  const pullRequests = resolveInboxPullRequests(currentPr, detail.data);
  // Several change requests show as counts; the frozen phone tier keeps naming one.
  const rowPullRequests = resolveInboxRowPullRequests({
    own: currentPr,
    others: isPhone ? [] : row.otherPullRequests,
    loaded: pullRequests.requests,
  });
  // The detail-enriched entry carries the title and link the menu needs.
  const ownPullRequest =
    pullRequests.requests.find((pr) => pr.number === currentPr?.number) ?? currentPr;
  const changeStats = resolveInboxChangeStats({
    current: currentPr,
    detail: detail.data,
    status: workingTreeWanted.active ? (workingTreeStatus.data ?? null) : null,
    branchLabel: row.branchLabel,
  });
  const sourceControlProvider = gitStatus.data?.sourceControlProvider;
  const changeRequestShortName = resolveChangeRequestPresentation(sourceControlProvider).shortName;
  const sourceControlName = getSourceControlPresentation(sourceControlProvider).providerName;
  const lastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[row.key]);
  const resting = row.settled || row.snoozedUntil !== null;
  const inGroup = props.groupMember !== undefined;
  const oneLine = resting || inGroup;
  const unseen =
    row.state === "idle" &&
    !resting &&
    !props.active &&
    isCompletionUnseen(row.latestTurnCompletedAt, lastVisitedAt);
  // The model sets `wokeAt` only on awake, unsettled rows.
  const woke =
    row.state === "idle" &&
    !props.active &&
    isThreadWokeUnseen({ wokeAt: row.wokeAt, lastVisitedAt });
  const glyph = settling ? "completed" : resolveInboxGlyph(row, unseen, woke);
  const glyphLabel = inboxGlyphLabel(row, unseen, woke);
  // A group's finished thread keeps a check mark, so its count can be read off the rows.
  const groupDone = inGroup && (row.settled || glyph === "idle");
  const line = resolveInboxStateLine(row, woke);
  const terminalStatus = useThreadTerminalStatus(threadRef);
  const terminalIndicator = terminalStatus ? (
    <InboxHint className="flex shrink-0" label={terminalStatus.label}>
      <ThreadTerminalIndicator status={terminalStatus} />
    </InboxHint>
  ) : null;
  const timestamp = row.settled
    ? (row.effectiveSettlementTimestamp ?? row.updatedAt)
    : row.updatedAt;
  const previewPayload = useMemo<InboxRowPreviewPayload>(
    () => ({
      row,
      unseen,
      woke,
      timestamp,
      pullRequests,
      changeRequestShortName,
      sourceControlName,
      changeStats,
    }),
    [
      row,
      unseen,
      woke,
      timestamp,
      pullRequests,
      changeRequestShortName,
      sourceControlName,
      changeStats,
    ],
  );

  const canConnect = !isPhone && row.connectForSettlement === true;
  const actionLabel = canConnect
    ? row.settled
      ? "Connect and move to Active"
      : "Connect and settle"
    : row.settled
      ? "Move to Active"
      : row.settleWhenDone
        ? "Settle when done"
        : "Settle";
  const actionEnabled = (row.settlementActionEnabled || canConnect) && !pending;
  const actionTitle = actionEnabled
    ? actionLabel
    : (row.settlementDisabledReason ?? "Settlement is temporarily unavailable.");
  const handleSettlement = async () => {
    if (!actionEnabled) return;
    if (canConnect) {
      props.onConnectForSettlement(row);
      return;
    }
    const shell = shellRef.current;
    const duration = props.motionEnabled && !row.settled ? readInboxMotionDurationMs() : 0;
    // Pinned threads stay in Pinned once settled; only leaving rows collapse.
    const leaves = !row.pinned;
    let collapse: Animation | null = null;
    setSending(true);
    if (shell && duration > 0) {
      setSettling(true);
      shell.dispatchEvent(new Event(INBOX_ROW_LEAVING_EVENT, { bubbles: true }));
      if (leaves) {
        shell.style.overflow = "hidden";
        collapse = shell.animate(
          [
            { height: `${shell.offsetHeight}px`, opacity: 1, transform: "none" },
            { height: "0px", opacity: 0, transform: "translateX(-10px)" },
          ],
          {
            duration: duration * 1.3,
            delay: duration * 1.2,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "forwards",
          },
        );
      }
    }
    const restore = () => {
      collapse?.cancel();
      if (shell) shell.style.overflow = "";
      setSettling(false);
    };
    // Promise `.finally` instead of try/finally keeps the row compilable by
    // the React Compiler (it cannot lower try without catch).
    // This may be a background connection that the planner could drop when
    // the row leaves the list. Hold it until the server answers.
    const release = retainWorkspaceInteraction(row.environmentId);
    const ok = await dispatchThreadSettlement(threadRef, !row.settled).finally(() => {
      release();
      setSending(false);
    });
    if (!ok) restore();
    // A thread the server keeps in place must not stay collapsed.
    else if (collapse) window.setTimeout(() => shell?.isConnected && restore(), 5_000);
    else setSettling(false);
  };
  const snoozePresets = useMemo(
    () => (menuOpen ? resolveSnoozePresets(new Date()) : []),
    [menuOpen],
  );
  const handleSnooze = async (snoozedUntil: string | null) => {
    if (pending || !(snoozedUntil ? row.canSnooze : row.canUnsnooze)) return;
    setSending(true);
    await dispatchThreadSnooze(threadRef, snoozedUntil).finally(() => setSending(false));
  };
  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (!open) return;
    props.previewHandle.close();
    setMenuSelection(props.selection?.menuSelection(row) ?? null);
  };
  const menuLabel = menuSelection ? `${menuSelection.rows.length} selected threads` : undefined;
  const menuItems = menuSelection ? (
    <InboxSelectionMenuItems
      selection={menuSelection}
      snoozePresets={snoozePresets}
      onRun={(request) => props.selection?.run(menuSelection, request)}
    />
  ) : (
    <InboxThreadMenuItems
      changeRequestShortName={changeRequestShortName}
      pending={pending}
      providerName={sourceControlName}
      pullRequest={ownPullRequest}
      row={row}
      settleEnabled={actionEnabled}
      settleLabel={actionLabel}
      showFilters={!isPhone}
      offerHide={!isPhone}
      snoozePresets={snoozePresets}
      threadActions={props.threadActions}
      onOpenPullRequest={(url) => openExternalLink(url, "Unable to open pull request link")}
      onReviewPullRequest={
        ownPullRequest && rowProject && !isPhone
          ? () => openPullRequestInApp(ownPullRequest)
          : undefined
      }
      onSettle={() => void handleSettlement()}
      onSnooze={(snoozedUntil) => void handleSnooze(snoozedUntil)}
    />
  );

  const trustWarning = row.trustLabel === "Not verified" || row.trustLabel === "Identity conflict";
  // As in the project sidebar; the frozen phone tier gains nothing new.
  const queueMark =
    row.followUpQueue && !isPhone ? (
      <FollowUpQueueMark badge={row.followUpQueue} className="shrink-0" />
    ) : null;
  const temporaryMark = row.temporary ? (
    <InboxHint
      className="flex shrink-0 items-center gap-1 tabular-nums"
      label={<TemporaryRowHint threadRef={threadRef} />}
    >
      <TemporaryRowMark threadRef={threadRef} />
    </InboxHint>
  ) : null;
  const navigationButton = (
    <button
      ref={setVisibilityNode}
      type="button"
      aria-current={props.active ? "page" : undefined}
      aria-description={selected ? "Selected" : undefined}
      className={cn(
        "relative grid w-full min-w-0 grid-cols-[1.375rem_minmax(0,1fr)_auto] rounded-lg px-2 text-left outline-hidden ring-ring focus-visible:ring-2",
        oneLine ? "items-center py-1" : "py-1.5",
        // Shift-click selects rows, not text (the phone tier selects no rows).
        props.selection && "select-none",
        // The project sidebar's selection tints, its open-and-selected one included.
        selected
          ? props.active
            ? "bg-primary/22 dark:bg-primary/30"
            : "bg-primary/15 dark:bg-primary/22"
          : "aria-[current=page]:bg-sidebar-accent",
      )}
      data-selected={selected ? "" : undefined}
      data-testid="inbox-thread-row"
      draggable={!isPhone && !isDraft}
      onClick={(event) => {
        if (!props.selection?.click(row, event)) props.onOpenRow(row);
      }}
      onPointerEnter={() => {
        workingTreeWanted.start();
        // The row navigates imperatively: warm the route and the thread's
        // detail on intent so the history request overlaps the navigation.
        // A draft has no history: only its route is warmed.
        if (props.active) return;
        if (isDraft) preloadDraftRoute();
        else noteThreadHoverIntent(threadRef);
      }}
      onPointerLeave={() => {
        workingTreeWanted.end();
        if (!isDraft) noteThreadHoverEnd(threadRef);
      }}
      onPointerDown={(event) => {
        if (isNavigationPress(event) && !props.active && !isDraft) noteThreadPressIntent(threadRef);
      }}
      onFocus={workingTreeWanted.start}
      onBlur={workingTreeWanted.end}
      onDragStart={(event) => {
        props.previewHandle.close();
        startPaneDrag(event.dataTransfer, threadRef, "copyMove");
      }}
      onDragEnd={endPaneDrag}
    >
      <span className="flex h-[18px] items-center">
        {groupDone ? (
          <InboxHint
            className="flex size-3.5 items-center justify-center"
            label={row.settled ? "Finished · settled" : "Finished"}
          >
            <CheckIcon aria-label="Finished" className="size-3 text-muted-foreground/60" />
          </InboxHint>
        ) : resting ? (
          <InboxHint className="flex" label={row.projectLabel}>
            <InboxProjectIcon row={row} />
          </InboxHint>
        ) : (
          <InboxHint className="flex" label={inboxGlyphHint(row, unseen, woke)}>
            <InboxStatusGlyph key={glyph} kind={glyph} label={glyphLabel} />
          </InboxHint>
        )}
      </span>
      <span
        className={cn(
          "inbox-row-title relative min-w-0 truncate font-medium transition-[padding-right,color] duration-(--app-motion-duration-pop) ease-(--app-motion-spring-gentle) motion-reduce:transition-none",
          // Size before leading: tailwind-merge drops a leading that precedes a size.
          resting
            ? "text-xs leading-[18px] text-muted-foreground group-hover/inbox-row:pr-3 group-focus-within/inbox-row:pr-3"
            : inGroup
              ? "text-xs leading-[18px] group-hover/inbox-row:pr-3 group-focus-within/inbox-row:pr-3"
              : isDraft
                ? // Only the actions menu shows on a draft.
                  "text-[13px] leading-[18px] group-hover/inbox-row:pr-6 group-focus-within/inbox-row:pr-6"
                : "text-[13px] leading-[18px] group-hover/inbox-row:pr-11 group-focus-within/inbox-row:pr-11",
          !resting &&
            (unseen || woke
              ? "font-semibold text-sidebar-foreground"
              : settling
                ? "text-muted-foreground"
                : props.active
                  ? "text-sidebar-foreground"
                  : "text-sidebar-foreground/85 group-hover/inbox-row:text-sidebar-foreground"),
        )}
      >
        {row.title}
      </span>
      {oneLine ? (
        <span className="flex min-w-0 items-center gap-1 pl-2 text-[11px] tabular-nums text-muted-foreground/70 transition-opacity duration-(--app-motion-duration-chip) motion-reduce:transition-none group-hover/inbox-row:opacity-0 group-focus-within/inbox-row:opacity-0">
          {props.messagesOthers ? (
            <InboxHint className="flex" label={`Messages ${row.origin?.messagesWith.join(", ")}`}>
              <ArrowLeftRightIcon aria-label="Exchanges messages" className="size-3" />
            </InboxHint>
          ) : null}
          {props.groupMember === "names-machine" ? (
            <InboxHint className="flex" label={`On ${row.machineLabel}`}>
              <DeviceIcon
                environmentId={row.environmentId}
                label={row.machineLabel}
                className="size-3"
              />
            </InboxHint>
          ) : null}
          {row.showProject && !inGroup ? (
            <span className="max-w-20 truncate text-muted-foreground/60">{row.projectLabel}</span>
          ) : null}
          {temporaryMark}
          {queueMark}
          {terminalIndicator}
          <InboxHint className="flex items-center gap-1" label={inboxTimeHint(row, timestamp)}>
            {row.snoozedUntil ? (
              <>
                <ClockIcon aria-label="Snoozed until" className="size-3" />
                {formatInboxDayTime(row.snoozedUntil)}
              </>
            ) : row.runningSince ? (
              <RunningClock since={row.runningSince} />
            ) : (
              formatInboxAge(timestamp)
            )}
          </InboxHint>
        </span>
      ) : (
        <span className="col-span-3 grid min-w-0 grid-cols-[1.375rem_minmax(0,1fr)] items-center pt-px text-[11.5px] leading-4 text-muted-foreground">
          <InboxHint className="flex items-center" label={row.projectLabel}>
            <InboxProjectIcon row={row} />
          </InboxHint>
          <span className="flex min-w-0 items-center gap-1.5">
            {row.showProject ? (
              <span className="max-w-[45%] shrink-0 truncate font-medium text-sidebar-foreground/70">
                {row.projectLabel}
              </span>
            ) : null}
            {row.showMachine ? (
              <InboxHint className="flex shrink-0" label={`On ${row.machineLabel}`}>
                <DeviceIcon
                  environmentId={row.environmentId}
                  label={row.machineLabel}
                  className="size-3 text-muted-foreground/70"
                />
              </InboxHint>
            ) : null}
            {trustWarning ? (
              <InboxHint className="flex shrink-0" label={row.trustLabel}>
                <ShieldAlertIcon
                  aria-label={row.trustLabel ?? undefined}
                  className={cn(
                    "size-3",
                    row.trustLabel === "Identity conflict"
                      ? "text-destructive-foreground"
                      : "text-warning-foreground",
                  )}
                />
              </InboxHint>
            ) : null}
            {row.origin?.startedBy?.outsideGroup && row.origin.startedBy.otherMachine ? (
              <InboxHint
                className="max-w-[45%] shrink-0 truncate"
                label={`Started by ${row.origin.startedBy.title ?? "a thread"} on ${row.origin.startedBy.machineLabel}`}
              >
                {`from ${row.origin.startedBy.machineLabel}`}
              </InboxHint>
            ) : null}
            <StateLine
              key={line.kind === "workspace" ? "workspace" : `${line.kind}:${line.text}`}
              line={line}
              row={row}
            />
            {/* The frozen phone tier gains nothing new (AGENTS.md). */}
            {isPhone ? null : <ThreadTagChips tags={row.tags} />}
            {rowPullRequests.length > 1 ? (
              <InboxPullRequestTally
                onOpenInApp={rowProject ? openPullRequestInApp : undefined}
                providerName={sourceControlName}
                requests={rowPullRequests}
                shortName={changeRequestShortName}
              />
            ) : (
              <InboxPullRequestBadges
                {...pullRequests}
                onOpenInApp={rowProject && !isPhone ? openPullRequestInApp : undefined}
                currentChecks={changeStats?.checks ?? null}
                currentNumber={currentPr?.number ?? null}
                providerName={sourceControlName}
                shortName={changeRequestShortName}
                variant="inline"
              />
            )}
            {temporaryMark}
            {queueMark}
            {terminalIndicator}
            <InboxHint
              className="shrink-0 tabular-nums text-muted-foreground/70"
              label={inboxTimeHint(row, timestamp)}
            >
              {row.runningSince ? (
                <RunningClock since={row.runningSince} />
              ) : (
                formatInboxAge(timestamp)
              )}
            </InboxHint>
          </span>
        </span>
      )}
    </button>
  );

  const revealAction =
    "opacity-0 translate-x-1.5 scale-90 transition-[opacity,translate,scale,background-color,color] duration-(--app-motion-duration-pop) ease-(--app-motion-spring-snappy) motion-reduce:transition-none group-hover/inbox-row:translate-x-0 group-hover/inbox-row:scale-100 group-hover/inbox-row:opacity-100 group-focus-within/inbox-row:translate-x-0 group-focus-within/inbox-row:scale-100 group-focus-within/inbox-row:opacity-100 focus-visible:opacity-100 motion-reduce:translate-x-0 motion-reduce:scale-100";
  return (
    <ContextMenu onOpenChange={handleMenuOpenChange}>
      <ContextMenuTrigger
        ref={shellRef}
        render={<div />}
        className={cn(
          "group/inbox-row relative [content-visibility:auto]",
          oneLine
            ? "[contain-intrinsic-block-size:auto_1.75rem]"
            : "[contain-intrinsic-block-size:auto_3.25rem]",
        )}
        data-testid="inbox-thread-row-shell"
        // Clicks here and in its menus keep the selection: the sidebar clears it on other clicks.
        data-thread-selection-safe
        // INBOX_ROW_KEY_ATTRIBUTE: the list motion hook tracks rows by this key.
        data-inbox-row-key={row.key}
        data-settling={settling ? "" : undefined}
      >
        <TooltipTrigger
          handle={props.previewHandle}
          payload={previewPayload}
          // Long enough to cross the row's actions and the gap into the card.
          closeDelay={280}
          delay={300}
          render={navigationButton}
        />
        <div className="absolute right-1.5 top-1 z-10 flex items-center">
          {isDraft ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    aria-disabled={!actionEnabled}
                    aria-label={`${actionLabel} ${row.title}`}
                    className={cn(
                      "inbox-settle-action flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground/40 aria-disabled:hover:bg-transparent",
                      revealAction,
                    )}
                    onClick={() => void handleSettlement()}
                    type="button"
                  />
                }
              >
                {pending ? (
                  <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
                ) : row.settled ? (
                  <Undo2Icon aria-hidden className="size-3.5" />
                ) : (
                  <CheckIcon aria-hidden className="size-3.5" />
                )}
              </TooltipTrigger>
              <TooltipPopup side="top">{actionTitle}</TooltipPopup>
            </Tooltip>
          )}
          <Menu onOpenChange={handleMenuOpenChange}>
            <MenuTrigger
              aria-label={`Thread actions for ${row.title}`}
              className={cn(
                "flex size-6 items-center justify-center rounded-md text-muted-foreground delay-40 hover:bg-sidebar-accent hover:text-sidebar-foreground data-popup-open:translate-x-0 data-popup-open:scale-100 data-popup-open:opacity-100",
                revealAction,
              )}
            >
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup
              align="end"
              aria-label={menuLabel}
              // A selection menu is named by its count, not by this row's trigger.
              {...(menuLabel ? { "aria-labelledby": undefined } : {})}
              className="min-w-56"
              data-thread-selection-safe
            >
              {menuItems}
            </MenuPopup>
          </Menu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuPopup aria-label={menuLabel} className="min-w-56" data-thread-selection-safe>
        {menuItems}
      </ContextMenuPopup>
    </ContextMenu>
  );
});
