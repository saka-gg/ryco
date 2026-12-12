import { scopedProjectKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isUnarchivedThreadEntry,
  type Project,
  type SidebarThreadOrStub,
  type SidebarWorktreeSummary,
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
import { preloadableLazy } from "../../lib/preloadableLazy";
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
import type { InboxOrderSnapshot } from "./inboxOrderHold";
import type { InboxRowPreviewPayload } from "./InboxRowPreview";
import type { InboxSettleFinishedProps } from "./InboxSettleFinished";
import { InboxSourceControlPause } from "./InboxSourceControlPause";
import {
  buildInboxSidebarModel,
  createInboxSidebarModelSharing,
  isNextThreadInboxRow,
  type InboxSidebarEnvironment,
  type InboxSidebarRow,
  type InboxSidebarSectionKey,
} from "./inboxSidebarModel";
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
  const [expandedHostKeys, setExpandedHostKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleHost = useCallback((hostKey: string) => {
    setExpandedHostKeys((previous) => {
      const next = new Set(previous);
      if (next.has(hostKey)) next.delete(hostKey);
      else next.add(hostKey);
      return next;
    });
  }, []);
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
  const [previewHandle] = useState(() => TooltipCreateHandle<InboxRowPreviewPayload>());
  const [hintHandle] = useState(() => TooltipCreateHandle<ReactNode>());
  // Rows that move as a hold ends drop the card's pending close, so the card
  // would stay open after the pointer left. The user stopped aiming: close it.
  const orderHold = useInboxOrderHold(holdElement, () => {
    previewHandle.close();
    hintHandle.close();
  });
  const holdLogic = orderHold.hold;
  const holdKey = JSON.stringify([
    query,
    environmentId,
    project?.logicalKey ?? null,
    tag,
    nestDelegated,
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
    const counts: Partial<Record<InboxSidebarSectionKey, number>> = {};
    let total = 0;
    for (const section of sections) {
      counts[section.key] = section.rows.length;
      total += section.rows.length;
    }
    publishCounts(total, status === "all" ? counts : null);
  }, [publishCounts, sections, status]);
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
  const visibleRows = (row: InboxSidebarRow) =>
    isHostExpanded(row) && row.delegatedChildren.length > 0
      ? [row, ...row.delegatedChildren]
      : [row];
  const visibleRowKeys = (row: InboxSidebarRow) => visibleRows(row).map((visible) => visible.key);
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
    const rows = sections.flatMap((section) => section.rows.flatMap(visibleRows));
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
  const renderRow = (row: InboxSidebarRow) => (
    <InboxThreadRow
      threadActions={props.threadActions}
      active={props.activeThreadKey === row.key}
      motionEnabled={motionEnabled}
      previewHandle={previewHandle}
      onOpenRow={openRow}
      connectingForSettlement={connecting.some((request) => request.key === row.key)}
      onConnectForSettlement={connectForSettlement}
      row={row}
      selection={isPhone ? undefined : selection}
    />
  );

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
        <InboxHoverLayer hintHandle={hintHandle} previewHandle={previewHandle}>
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
                        {section.key === "recent" && !isPhone ? (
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
                            {renderRow(row)}
                            {row.delegatedChildren.length > 0 ? (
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
