import { scopedProjectKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isUnarchivedThreadEntry,
  isWorkGroupDone,
  type Project,
  type SidebarThreadOrStub,
  type SidebarWorktreeSummary,
  visibleWorkGroupRows,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import type { DraftId } from "../../composerDraftStore";
import type { SidebarAutoSettleAfterDays } from "@ryco/contracts/settings";
import { collectThreadTags } from "@ryco/shared/threadTags";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useProjectGroupingSettings } from "../../hooks/useProjectGroupingSettings";
import { useIdleLazyComponentReady } from "../../lib/idleLazyComponent";
import { PREFERS_REDUCED_MOTION_QUERY, shouldEnableAutoAnimate } from "../../lib/perf/motion";
import { preloadableLazy, useLazyComponentReady } from "../../lib/preloadableLazy";
import { deriveLogicalProjectKeyFromSettings } from "../../logicalProject";
import { dispatchThreadSettlementBatch } from "../../threadLifecycleCommands";
import { registerNextThreadPlanner } from "../../sidebarNextThread";
import { resolveNextThreadKey, SIDEBAR_AUTO_ANIMATE_VISIBLE_THREAD_LIMIT } from "../Sidebar.logic";
import { handleSidebarListScroll } from "../sidebar/sidebarFold";
import { omnifieldListQuery } from "../sidebar/sidebarOmnifield.logic";
import { Button } from "../ui/button";
import { SessionImportBanner } from "../sessionImport/SessionImportBanner";
import { SidebarContent } from "../ui/sidebar";
import { TooltipCreateHandle } from "../ui/tooltip";
import { InboxDelegatedGroup } from "./InboxDelegatedGroup";
import type { InboxSidebarDraft } from "./inboxDrafts";
import { useInboxFilterStore } from "./inboxFilterStore";
import { InboxHoverLayer } from "./InboxHoverLayer";
import type { InboxPullRequestListPayload } from "./InboxRowHint";
import type { InboxOrderSnapshot } from "./inboxOrderHold";
import type { InboxPreviewPayload } from "./InboxRowPreview";
import type { InboxSettleFinishedProps } from "./InboxSettleFinished";
import { InboxSourceControlPause } from "./InboxSourceControlPause";
import {
  buildInboxSidebarModel,
  createInboxSidebarModelSharing,
  isNextThreadInboxRow,
  type InboxSidebarEnvironment,
  type InboxSidebarRow,
} from "./inboxSidebarModel";
import { countInboxSections, selectNeedsYouRows } from "./inboxWorkGroups";
import { InboxWorkGroupBlock } from "./InboxWorkGroupBlock";
import { PendingInboxSettlement } from "./PendingInboxSettlement";
import { InboxThreadRow, type InboxThreadActions } from "./InboxThreadRow";
import { InboxMotionContext, useInboxListMotion } from "./useInboxListMotion";
import { useInboxOrderHold } from "./useInboxOrderHold";
import { useInboxRowSelection } from "./useInboxRowSelection";

// Settle finished is optional and shown on hover, so its code loads in an idle
// slot after the shell instead of with it.
const LazyInboxSettleFinished = preloadableLazy(() =>
  import("./InboxSettleFinished").then((module) => module.InboxSettleFinished),
);

/** Loads Settle finished's chunk now; once it has, Recent shows it on its first render. */
export const preloadInboxSettleFinished = LazyInboxSettleFinished.preload;

// Nothing waits for the person most of the time: the cards load with the first question.
const LazyInboxNeedsYou = preloadableLazy(() =>
  import("./InboxNeedsYou").then((module) => module.InboxNeedsYou),
);

const settleFinishedThreads = (targets: readonly ScopedThreadRef[]) =>
  dispatchThreadSettlementBatch(targets, true);

function DeferredInboxSettleFinished(props: Omit<InboxSettleFinishedProps, "onSettle">) {
  const ready = useIdleLazyComponentReady(LazyInboxSettleFinished, "Settle finished");
  return ready ? <LazyInboxSettleFinished {...props} onSettle={settleFinishedThreads} /> : null;
}

export interface InboxSidebarProps {
  readonly threadActions?: InboxThreadActions | undefined;
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<InboxSidebarEnvironment>;
  readonly deliveryUnknownThreadKeys: ReadonlySet<string>;
  readonly localQueuedThreadKeys: ReadonlySet<string>;
  readonly activeThreadKey: string | null;
  readonly autoSettleAfterDays: SidebarAutoSettleAfterDays;
  readonly pinnedThreadKeys: ReadonlySet<string>;
  /** Rows on other machines are labelled; this one is implicit. */
  readonly primaryEnvironmentId?: EnvironmentId | null | undefined;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
  /** New threads not sent yet whose composer holds content; listed as drafts. */
  readonly drafts?: ReadonlyArray<InboxSidebarDraft> | undefined;
  /** Opens a draft row; without it, draft rows are not listed. */
  readonly onOpenDraft?: ((draftId: DraftId, threadRef: ScopedThreadRef) => void) | undefined;
  /** Deletes a selection of rows after one confirmation; omit to offer no bulk Delete. */
  readonly onDeleteThreads?:
    | ((targets: readonly ScopedThreadRef[]) => Promise<boolean>)
    | undefined;
  /** Offered from the empty state when no project exists yet; omit when adding is unavailable. */
  readonly onAddProject?: (() => void) | undefined;
  /**
   * False while the lists populate at boot: the initial rows need no entrance
   * or reorder motion, and measuring them forces layout. Defaults to true.
   */
  readonly motionReady?: boolean | undefined;
}

export function InboxSidebar(props: InboxSidebarProps) {
  // Edited by the sidebar header's Omnifield; a token still being typed narrows nothing.
  const draft = useInboxFilterStore((store) => store.draft);
  const environmentId = useInboxFilterStore((store) => store.environmentId);
  const project = useInboxFilterStore((store) => store.project);
  const status = useInboxFilterStore((store) => store.status);
  const tag = useInboxFilterStore((store) => store.tag);
  const publishCounts = useInboxFilterStore((store) => store.publishCounts);
  const publishAvailableTags = useInboxFilterStore((store) => store.publishAvailableTags);
  const query = useMemo(() => omnifieldListQuery(draft), [draft]);
  const projectGroupingSettings = useProjectGroupingSettings();
  // The filter names a logical project: its members on every machine match.
  const projectKeys = useMemo(
    () =>
      project
        ? props.projects
            .filter(
              (candidate) =>
                deriveLogicalProjectKeyFromSettings(candidate, projectGroupingSettings) ===
                project.logicalKey,
            )
            .map((candidate) =>
              scopedProjectKey({ environmentId: candidate.environmentId, projectId: candidate.id }),
            )
        : null,
    [project, projectGroupingSettings, props.projects],
  );
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [settlementNowMs, setSettlementNowMs] = useState(() => Date.now());
  // The web phone tier is frozen (AGENTS.md): no delegated folding, row selection
  // or Settle finished there.
  const isPhone = usePresentationTier() === "phone";
  const nestDelegated = !isPhone;
  // A search or a status filter lists threads, not the groups they work in.
  const showsWorkGroups = !isPhone && status === "all" && query.trim() === "";
  const [expandedHostKeys, setExpandedHostKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleHost = useCallback((hostKey: string) => {
    setExpandedHostKeys((previous) => {
      const next = new Set(previous);
      if (next.has(hostKey)) next.delete(hostKey);
      else next.add(hostKey);
      return next;
    });
  }, []);
  // A group is open while it has work left. The person's own choice stands until that changes.
  const [groupChoices, setGroupChoices] = useState<
    ReadonlyMap<string, { readonly open: boolean; readonly done: boolean }>
  >(() => new Map());
  const [uncappedGroupKeys, setUncappedGroupKeys] = useState<ReadonlySet<string>>(() => new Set());
  // Keeps rows that did not change identical across model runs, so memoized
  // rows skip rendering when only a few threads moved.
  const [modelSharing] = useState(() => createInboxSidebarModelSharing());
  // Every section: the status filter applies after the order hold, so a row
  // that leaves the filtered section keeps its place too.
  const drafts = props.onOpenDraft ? props.drafts : undefined;
  const liveModel = useMemo(
    () =>
      modelSharing.share(
        buildInboxSidebarModel({
          projects: props.projects,
          worktrees: props.worktrees,
          threads: props.threads,
          environments: props.environments,
          filters: { query, environmentId, projectKeys, tag, status: "all" },
          deliveryUnknownThreadKeys: props.deliveryUnknownThreadKeys,
          localQueuedThreadKeys: props.localQueuedThreadKeys,
          activeThreadKey: props.activeThreadKey,
          autoSettleAfterDays: props.autoSettleAfterDays,
          pinnedThreadKeys: props.pinnedThreadKeys,
          primaryEnvironmentId: props.primaryEnvironmentId ?? null,
          nestDelegated,
          workGroups: showsWorkGroups,
          ...(drafts ? { drafts } : {}),
          nowMs: Math.max(settlementNowMs, Date.now()),
        }),
      ),
    [
      drafts,
      environmentId,
      modelSharing,
      nestDelegated,
      projectKeys,
      props.primaryEnvironmentId,
      props.activeThreadKey,
      props.autoSettleAfterDays,
      props.deliveryUnknownThreadKeys,
      props.environments,
      props.localQueuedThreadKeys,
      props.pinnedThreadKeys,
      props.projects,
      props.threads,
      props.worktrees,
      query,
      settlementNowMs,
      showsWorkGroups,
      tag,
    ],
  );
  // The field's `tag:` suggestions: what the threads the Inbox can list carry.
  const availableTags = useMemo(
    () => collectThreadTags(props.threads.filter(isUnarchivedThreadEntry)),
    [props.threads],
  );
  useEffect(() => {
    publishAvailableTags(availableTags);
  }, [availableTags, publishAvailableTags]);
  // While the user aims at the list, rows keep their places and show live
  // data; once the pointer leaves, they glide to their live order. Changing
  // what the list shows starts a new hold.
  const [holdElement, setHoldElement] = useState<HTMLElement | null>(null);
  const [previewHandle] = useState(() => TooltipCreateHandle<InboxPreviewPayload>());
  const [hintHandle] = useState(() => TooltipCreateHandle<ReactNode>());
  const [pullRequestsHandle] = useState(() => TooltipCreateHandle<InboxPullRequestListPayload>());
  // Rows that move as a hold ends drop the card's pending close, so the card
  // would stay open after the pointer left. The user stopped aiming: close it.
  const orderHold = useInboxOrderHold(holdElement, () => {
    previewHandle.close();
    hintHandle.close();
    pullRequestsHandle.close();
  });
  const holdLogic = orderHold.hold;
  const holdKey = JSON.stringify([
    query,
    environmentId,
    project?.logicalKey ?? null,
    tag,
    nestDelegated,
    showsWorkGroups,
  ]);
  const [heldOrder, setHeldOrder] = useState<InboxOrderSnapshot | null>(null);
  if (holdLogic ? heldOrder?.holdKey !== holdKey : heldOrder !== null) {
    setHeldOrder(holdLogic ? holdLogic.captureInboxOrder(liveModel, holdKey) : null);
  }
  const model = useMemo(
    () =>
      heldOrder && holdLogic
        ? holdLogic.applyInboxOrderHold(liveModel, heldOrder, status)
        : liveModel,
    [heldOrder, holdLogic, liveModel, status],
  );
  const sections = useMemo(
    () =>
      status === "all"
        ? model.sections
        : model.sections.filter((section) => section.key === status),
    [model.sections, status],
  );
  useEffect(() => {
    if (liveModel.nextSettlementEvaluationAtMs === null) return;
    const maxTimeoutMs = 2_147_483_647;
    const delayMs = Math.min(
      maxTimeoutMs,
      Math.max(1, liveModel.nextSettlementEvaluationAtMs - Date.now() + 1),
    );
    const timer = window.setTimeout(() => setSettlementNowMs(Date.now()), delayMs);
    return () => window.clearTimeout(timer);
  }, [liveModel.nextSettlementEvaluationAtMs]);
  useEffect(() => {
    const refresh = () => setSettlementNowMs(Date.now());
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  useEffect(() => {
    const total = sections.reduce((count, section) => count + section.rows.length, 0);
    publishCounts(
      total,
      status === "all" ? (liveModel.statusFilterCounts ?? countInboxSections(sections)) : null,
    );
  }, [liveModel.statusFilterCounts, publishCounts, sections, status]);
  const hasFilters =
    query.trim().length > 0 ||
    environmentId !== null ||
    project !== null ||
    tag !== null ||
    status !== "all";
  const hasNoProjects = props.projects.length === 0;
  const isExpanded = (key: string) =>
    (key !== "settled" && key !== "snoozed" && key !== "hidden") ||
    (key === "snoozed" ? snoozedOpen : key === "hidden" ? hiddenOpen : settledOpen) ||
    status === key ||
    query.trim().length > 0;
  // A host stays open while one of its folded children is the open thread or
  // needs input: the host only says that it waits, the child row is where to act.
  const isHostExpanded = (row: InboxSidebarRow) =>
    expandedHostKeys.has(row.key) ||
    row.delegatedChildren.some(
      (child) => child.key === props.activeThreadKey || child.state === "needs-input",
    );
  const isGroupDone = (row: InboxSidebarRow) =>
    row.workGroup !== undefined && isWorkGroupDone(row.workGroup);
  const isGroupExpanded = (row: InboxSidebarRow) => {
    const done = isGroupDone(row);
    const choice = groupChoices.get(row.key);
    if (choice?.done === done) return choice.open;
    return (
      !done ||
      [row, ...row.delegatedChildren].some((member) => member.key === props.activeThreadKey)
    );
  };
  const toggleGroup = (row: InboxSidebarRow) => {
    const choice = { open: !isGroupExpanded(row), done: isGroupDone(row) };
    setGroupChoices((previous) => new Map(previous).set(row.key, choice));
  };
  const toggleGroupCap = (key: string) =>
    setUncappedGroupKeys((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const groupRows = (row: InboxSidebarRow) =>
    visibleWorkGroupRows([row, ...row.delegatedChildren], {
      unfinishedKeys: row.workGroup?.unfinishedKeys ?? [],
      showAll: uncappedGroupKeys.has(row.key),
      activeThreadKey: props.activeThreadKey,
    });
  const visibleRows = (row: InboxSidebarRow): ReadonlyArray<InboxSidebarRow> =>
    row.workGroup
      ? isGroupExpanded(row)
        ? groupRows(row)
        : []
      : isHostExpanded(row) && row.delegatedChildren.length > 0
        ? [row, ...row.delegatedChildren]
        : [row];
  const visibleRowKeys = (row: InboxSidebarRow) => [
    ...(row.workGroup ? [`group:${row.key}`] : []),
    ...visibleRows(row).map((visible) => visible.key),
  ];
  const displayedRows = sections.flatMap((section) =>
    isExpanded(section.key) ? section.rows.flatMap(visibleRows) : [],
  );
  // A fresh shell can move the same row between sections, remounting it.
  // Keep the user's press here and check the new row before dispatch.
  const [connecting, setConnecting] = useState<readonly InboxSidebarRow[]>([]);
  const connectForSettlement = useCallback((row: InboxSidebarRow) => {
    setConnecting((requests) =>
      requests.some((request) => request.key === row.key) ? requests : [...requests, row],
    );
  }, []);
  const selection = useInboxRowSelection({
    displayedRows,
    onDeleteThreads: props.onDeleteThreads,
  });
  const orderSignature = sections
    .map((section) =>
      isExpanded(section.key)
        ? `${section.key}:${section.rows.flatMap(visibleRowKeys).join(",")}`
        : section.key,
    )
    .join("|");
  const rowCount = sections.reduce(
    (total, section) => total + section.rows.flatMap(visibleRowKeys).length,
    0,
  );
  const prefersReducedMotion = useMediaQuery(PREFERS_REDUCED_MOTION_QUERY);
  const motionEnabled =
    (props.motionReady ?? true) &&
    shouldEnableAutoAnimate({
      prefersReducedMotion,
      withinThreshold: rowCount <= SIDEBAR_AUTO_ANIMATE_VISIBLE_THREAD_LIMIT,
    });
  const { listRef, highlightRef, gateRef, onPointerMove, onPointerLeave } = useInboxListMotion({
    enabled: motionEnabled,
    orderSignature,
  });
  const { onOpenThread, onOpenDraft } = props;
  // One callback for every row: a per-row closure would defeat the row's memo.
  const openRow = useCallback(
    (row: InboxSidebarRow) => {
      const threadRef = scopeThreadRef(row.environmentId, row.threadId);
      if (row.draftId !== undefined) onOpenDraft?.(row.draftId, threadRef);
      else onOpenThread(threadRef);
    },
    [onOpenDraft, onOpenThread],
  );
  // Send and go to the next thread while the inbox is on screen: the next row it shows, in its
  // order, sections it folds included, skipping drafts and the rows at rest.
  const planNextThread = useEffectEvent((threadKey: string) => {
    const rows = sections.flatMap((section) =>
      section.rows.flatMap((row) =>
        row.workGroup ? [row, ...row.delegatedChildren] : visibleRows(row),
      ),
    );
    const nextKey = resolveNextThreadKey({
      rows,
      currentKey: threadKey,
      keyOf: (row) => row.key,
      isCandidate: isNextThreadInboxRow,
    });
    const next = nextKey === null ? undefined : rows.find((row) => row.key === nextKey);
    if (!next) return null;
    return () => onOpenThread(scopeThreadRef(next.environmentId, next.threadId));
  });
  useEffect(() => registerNextThreadPlanner((threadKey) => planNextThread(threadKey)), []);
  const needsYouRows = useMemo(
    () => (showsWorkGroups ? selectNeedsYouRows(liveModel.sections) : []),
    [liveModel.sections, showsWorkGroups],
  );
  const needsYouReady = useLazyComponentReady(LazyInboxNeedsYou, needsYouRows.length > 0, {
    // The rows below still say which threads wait.
    onLoadError: (error) => console.warn("Inbox questions failed to load.", error),
  });
  const renderRow = (row: InboxSidebarRow, host?: InboxSidebarRow) => (
    <InboxThreadRow
      threadActions={props.threadActions}
      active={props.activeThreadKey === row.key}
      motionEnabled={motionEnabled}
      previewHandle={previewHandle}
      onOpenRow={openRow}
      connectingForSettlement={connecting.some((request) => request.key === row.key)}
      onConnectForSettlement={connectForSettlement}
      row={row}
      groupMember={
        host?.workGroup &&
        (row.showMachine || host.workGroup.machines.length > 1 ? "names-machine" : "own-machine")
      }
      messagesOthers={host?.workGroup?.members[row.key]?.linked}
      selection={isPhone ? undefined : selection}
    />
  );
  const renderWorkGroup = (
    host: InboxSidebarRow,
    group: NonNullable<InboxSidebarRow["workGroup"]>,
  ) => {
    const rows = groupRows(host);
    return (
      <InboxWorkGroupBlock
        host={host}
        group={group}
        expanded={isGroupExpanded(host)}
        foldedCount={group.total - rows.length}
        showsAll={uncappedGroupKeys.has(host.key)}
        previewHandle={previewHandle}
        onToggle={() => toggleGroup(host)}
        onToggleAll={() => toggleGroupCap(host.key)}
        onSettle={(targets) => void settleFinishedThreads(targets)}
      >
        {rows.map((row) => (
          // Deeper levels stay flat: a narrow sidebar has room for one step.
          <div key={row.key} className={group.members[row.key]?.depth ? "pl-3" : undefined}>
            {renderRow(row, host)}
          </div>
        ))}
      </InboxWorkGroupBlock>
    );
  };

  return (
    <InboxMotionContext value={gateRef}>
      {connecting.map((request) => (
        <PendingInboxSettlement
          key={request.key}
          initial={request}
          row={
            isPhone ? undefined : displayedRows.find((candidate) => candidate.key === request.key)
          }
          onFinish={() => setConnecting((requests) => requests.filter((item) => item !== request))}
        />
      ))}
      <SidebarContent
        ref={setHoldElement}
        className="gap-0 px-2 pt-1 pb-2"
        data-testid="inbox-sidebar"
        onPointerOverCapture={orderHold.onPointerOverCapture}
        onViewportScroll={handleSidebarListScroll}
      >
        {isPhone ? null : <InboxSourceControlPause />}
        <InboxHoverLayer
          hintHandle={hintHandle}
          previewHandle={previewHandle}
          pullRequestsHandle={pullRequestsHandle}
        >
          {needsYouReady && needsYouRows.length > 0 ? (
            <LazyInboxNeedsYou rows={needsYouRows} onOpenRow={openRow} />
          ) : null}
          {sections.length === 0 ? (
            <div className="flex min-h-36 flex-col items-center justify-center gap-2 px-4 text-center">
              <p className="text-xs font-medium text-sidebar-foreground">
                {hasFilters
                  ? "No matching tasks"
                  : hasNoProjects
                    ? "No projects yet"
                    : "No tasks yet"}
              </p>
              <p className="text-[11px] leading-4 text-muted-foreground">
                {hasFilters
                  ? "Change or clear a filter to see more tasks."
                  : hasNoProjects
                    ? "Add a folder or clone a repository to start your first task."
                    : "Open a project and start a task to see it here."}
              </p>
              {!hasFilters && hasNoProjects && props.onAddProject ? (
                <Button
                  className="mt-1"
                  data-testid="inbox-add-project-button"
                  onClick={props.onAddProject}
                  size="xs"
                  variant="outline"
                >
                  Add project
                </Button>
              ) : null}
              {!hasFilters && hasNoProjects && !isPhone ? (
                <SessionImportBanner className="mt-2 w-full" />
              ) : null}
            </div>
          ) : (
            <div
              ref={listRef}
              className="relative"
              onPointerLeave={onPointerLeave}
              onPointerMove={onPointerMove}
            >
              <div
                ref={highlightRef}
                aria-hidden
                className="pointer-events-none absolute top-0 left-0 w-full rounded-lg bg-sidebar-accent opacity-0 scale-[0.985] transition-[transform,width,height,opacity,scale] duration-(--app-motion-duration-stack) ease-(--app-motion-spring-gentle) motion-reduce:transition-none data-[visible=true]:scale-100 data-[visible=true]:opacity-100"
                data-visible="false"
              />
              {sections.map((section) => {
                const collapsible =
                  section.key === "settled" ||
                  section.key === "snoozed" ||
                  section.key === "hidden";
                const expanded = isExpanded(section.key);
                return (
                  <section
                    key={section.key}
                    aria-labelledby={`inbox-section-${section.key}`}
                    className="pb-2"
                  >
                    {collapsible ? (
                      <button
                        aria-expanded={expanded}
                        className="flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() =>
                          section.key === "snoozed"
                            ? setSnoozedOpen((open) => !open)
                            : section.key === "hidden"
                              ? setHiddenOpen((open) => !open)
                              : setSettledOpen((open) => !open)
                        }
                        type="button"
                      >
                        {expanded ? (
                          <ChevronDownIcon
                            aria-hidden
                            className="size-3 text-muted-foreground/55"
                          />
                        ) : (
                          <ChevronRightIcon
                            aria-hidden
                            className="size-3 text-muted-foreground/55"
                          />
                        )}
                        <h2
                          id={`inbox-section-${section.key}`}
                          className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/65"
                        >
                          {section.title}
                        </h2>
                        <span className="ml-auto text-[10px] tabular-nums text-muted-foreground/45">
                          {section.rows.length}
                        </span>
                      </button>
                    ) : (
                      <div className="group/inbox-section flex items-center gap-2 px-2.5 py-1.5">
                        <h2
                          id={`inbox-section-${section.key}`}
                          className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/65"
                        >
                          {section.title}
                        </h2>
                        <span className="text-[10px] tabular-nums text-muted-foreground/45">
                          {section.rows.length}
                        </span>
                        {(section.key === "recent" || section.key === "groups") && !isPhone ? (
                          <DeferredInboxSettleFinished
                            activeThreadKey={props.activeThreadKey}
                            rows={section.rows}
                          />
                        ) : null}
                      </div>
                    )}
                    {expanded ? (
                      <div className="space-y-px">
                        {section.rows.map((row) => (
                          <Fragment key={row.key}>
                            {row.workGroup ? renderWorkGroup(row, row.workGroup) : renderRow(row)}
                            {row.delegatedChildren.length > 0 && !row.workGroup ? (
                              <InboxDelegatedGroup
                                count={row.delegatedChildren.length}
                                expanded={isHostExpanded(row)}
                                hostTitle={row.title}
                                onToggle={() => toggleHost(row.key)}
                              >
                                {row.delegatedChildren.map((child) => (
                                  <Fragment key={child.key}>{renderRow(child)}</Fragment>
                                ))}
                              </InboxDelegatedGroup>
                            ) : null}
                          </Fragment>
                        ))}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </InboxHoverLayer>
      </SidebarContent>
    </InboxMotionContext>
  );
}
