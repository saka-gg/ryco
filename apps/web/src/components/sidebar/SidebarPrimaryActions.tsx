import { type EnvironmentId, WS_METHODS } from "@ryco/contracts";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { sidebarMessages } from "@ryco/client-runtime/i18n/messages/sidebar";
import { Link, useLocation } from "@tanstack/react-router";
import {
  CalendarClockIcon,
  CircleDotIcon,
  FoldersIcon,
  Columns3Icon,
  GitPullRequestIcon,
  PlusIcon,
} from "lucide-react";
import { type CSSProperties, memo, type ReactElement, type ReactNode, useEffect } from "react";

import { useCommandPaletteStore } from "../../commandPaletteStore";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTranslation } from "../../i18n";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { cn } from "../../lib/utils";
import { ISSUES_ROUTE_PATH } from "../../issuesRoute";
import { PROJECTS_ROUTE_PATH } from "../../projectsRoute";
import { PULL_REQUESTS_ROUTE_PATH } from "../../pullRequestsRoute";
import { KANBAN_ROUTE_PATH } from "../../kanbanRoute";
import { TASKS_ROUTE_PATH } from "../../tasksRoute";
import { type SidebarMode, useUiStateStore } from "../../uiStateStore";

import {
  openAutomationsDialog,
  preloadAutomationsDialog,
} from "../automations/automationsDialogStore";
import { useWaitingAutomationRuns } from "../automations/useWaitingAutomationRuns";
import type { InboxSidebarEnvironment } from "../inboxSidebar/inboxSidebarModel";
import { KanbanSidebarEntry } from "../tasks/KanbanSidebarEntry";
import { tasksAvailable, useTasksEnvironment } from "../tasks/useTasksEnvironment";
import { useSidebar } from "../ui/sidebar";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SIDEBAR_FOLDED_HEADER_HEIGHT_PX,
  sidebarRestHeaderHeight,
  useSidebarFoldStore,
} from "./sidebarFold";
import { SidebarOmnifield } from "./SidebarOmnifield";
import { preloadDraftRoute } from "./threadNavigationIntent";

export const DESTINATION_CLASS_NAME =
  "sidebar-fold-item sidebar-fold-destination flex cursor-pointer items-center rounded-lg text-left text-xs outline-hidden ring-ring hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2";

export interface SidebarPrimaryActionsProps {
  readonly mode: SidebarMode;
  readonly newThreadShortcutLabel: string | null;
  readonly newThreadDisabled: boolean;
  readonly onNewThread: () => void;
  readonly searchShortcutLabel: string | null;
  readonly environments: ReadonlyArray<InboxSidebarEnvironment>;
  readonly primaryEnvironmentId: EnvironmentId | null;
}

/**
 * Sidebar-level entry points shared by the Projects and Inbox modes, above the
 * mode-specific list.
 *
 * The Omnifield narrows the Inbox list (or, in Projects mode, searches) and
 * hands any text to the command palette as "Search everywhere"; its ⌘K chip
 * opens the palette, the one place for everything else. "+" starts a thread in
 * the project you last worked in. "Automations" opens the schedules dialog,
 * with a badge for runs waiting for approval on any connected device; "Kanban"
 * (with a badge for tasks whose chat needs you), "Issues", "Pull requests" and "Projects"
 * open their pages.
 *
 * While a list is scrolled, all of it folds into one toolbar row
 * (sidebarFold.ts) and the list gets the space back.
 */
export const SidebarPrimaryActions = memo(function SidebarPrimaryActions(
  props: SidebarPrimaryActionsProps,
) {
  const t = useTranslation(sidebarMessages);
  const pathname = useLocation({ select: (location) => location.pathname });
  const phone = usePresentationTier() === "phone";
  // hosted-capability: routed node
  const automationsCapability = useHostedRpcCapability(
    AGENT_CONTROL_WS_METHODS.automationCentre,
    null,
  );
  // hosted-capability: routed node
  const pullRequestsCapability = useHostedRpcCapability(
    WS_METHODS.sourceControlListChangeRequests,
    null,
  );
  // The projects list is a read admitted before the session's snapshot; it
  // waits for the snapshot like the other destinations, so they all appear
  // together and the header grows once.
  // hosted-capability: routed node
  const projectsCapability = useHostedRpcCapability(WS_METHODS.projectsList, null, {
    requireSnapshot: true,
  });
  // hosted-capability: routed node
  const issuesCapability = useHostedRpcCapability(WS_METHODS.issuesList, null);
  const tasks = useTasksEnvironment();
  const { open } = useSidebar();
  const folded = useSidebarFoldStore((store) => store.folded) && open;
  const tooltipSide = !open ? "right" : folded ? "bottom" : null;
  const setFoldEnabled = useSidebarFoldStore((store) => store.setEnabled);
  const setFoldGain = useSidebarFoldStore((store) => store.setFoldGain);
  const resetFold = useSidebarFoldStore((store) => store.reset);

  const showAutomations = automationsCapability.allowed && !phone;
  // The frozen phone tier has no Tasks page (AGENTS.md).
  const showTasks = tasksAvailable(tasks) && !phone;
  // Issues start and link chats through Tasks, so they show together (and not on phone either).
  const showIssues = showTasks && issuesCapability.allowed;
  // Destinations stack (or, folded, line up) in this order; each takes the next slot.
  const showKanban = projectsCapability.allowed && !phone;
  const kanbanIndex = Number(showAutomations);
  const issuesIndex = kanbanIndex + Number(showKanban);
  const pullRequestsIndex = issuesIndex + Number(showIssues);
  const projectsIndex = pullRequestsIndex + Number(pullRequestsCapability.allowed);
  const destinationCount = projectsIndex + Number(projectsCapability.allowed);
  // Keep the global task command available alongside project Kanban.
  useEffect(() => {
    useCommandPaletteStore.setState({ tasksAvailable: showTasks });
    return () => useCommandPaletteStore.setState({ tasksAvailable: false });
  }, [showTasks]);
  // The frozen phone tier keeps a still header (AGENTS.md).
  useEffect(() => setFoldEnabled(!phone), [phone, setFoldEnabled]);
  useEffect(
    () => setFoldGain(sidebarRestHeaderHeight(destinationCount) - SIDEBAR_FOLDED_HEADER_HEIGHT_PX),
    [destinationCount, setFoldGain],
  );
  // Each mode has its own list; the other one's scroll says nothing about this one.
  useEffect(
    () =>
      useUiStateStore.subscribe((state, previous) => {
        if (state.sidebarMode !== previous.sidebarMode) resetFold();
      }),
    [resetFold],
  );

  return (
    <div
      className="sidebar-fold"
      data-folded={folded}
      data-testid="sidebar-primary-actions"
      style={{ "--sidebar-fold-rows": destinationCount } as CSSProperties}
    >
      <SidebarOmnifield
        mode={props.mode}
        compact={!open}
        folded={folded}
        environments={props.environments}
        primaryEnvironmentId={props.primaryEnvironmentId}
        paletteShortcutLabel={props.searchShortcutLabel}
      />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t("newThread.label")}
              disabled={props.newThreadDisabled}
              onClick={props.onNewThread}
              onPointerEnter={preloadDraftRoute}
              onFocus={preloadDraftRoute}
              data-testid="sidebar-new-thread-button"
              className="sidebar-fold-item sidebar-fold-new grid cursor-pointer place-items-center rounded-full bg-primary text-primary-foreground outline-hidden ring-ring hover:shadow-[0_0_0_4px_color-mix(in_srgb,var(--primary)_10%,transparent)] focus-visible:ring-2 active:scale-90 disabled:pointer-events-none disabled:opacity-50"
            />
          }
        >
          <PlusIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side={open ? "bottom" : "right"} className="flex items-center gap-1.5">
          {t(props.newThreadDisabled ? "newThread.needsProject" : "newThread.label")}
          {!props.newThreadDisabled && props.newThreadShortcutLabel ? (
            <Kbd className="h-4 min-w-0 rounded-sm px-1 text-[10px]">
              {props.newThreadShortcutLabel}
            </Kbd>
          ) : null}
        </TooltipPopup>
      </Tooltip>
      {showAutomations ? <AutomationsEntry tooltipSide={tooltipSide} index={0} /> : null}
      {showKanban ? (
        <KanbanSidebarEntry
          tooltipSide={tooltipSide}
          index={kanbanIndex}
          current={pathname === KANBAN_ROUTE_PATH || pathname === TASKS_ROUTE_PATH}
        />
      ) : null}
      {showIssues ? (
        <FoldedTooltip tooltipSide={tooltipSide} destination="issues">
          <Link
            to={ISSUES_ROUTE_PATH}
            aria-current={pathname === ISSUES_ROUTE_PATH ? "page" : undefined}
            data-testid="sidebar-issues-link"
            style={destinationStyle(issuesIndex)}
            className={cn(
              DESTINATION_CLASS_NAME,
              pathname === ISSUES_ROUTE_PATH
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-muted-foreground/70",
            )}
          />
        </FoldedTooltip>
      ) : null}
      {pullRequestsCapability.allowed ? (
        <FoldedTooltip tooltipSide={tooltipSide} destination="pull-requests">
          <Link
            to={PULL_REQUESTS_ROUTE_PATH}
            aria-current={pathname === PULL_REQUESTS_ROUTE_PATH ? "page" : undefined}
            data-testid="sidebar-pull-requests-link"
            style={destinationStyle(pullRequestsIndex)}
            className={cn(
              DESTINATION_CLASS_NAME,
              pathname === PULL_REQUESTS_ROUTE_PATH
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-muted-foreground/70",
            )}
          />
        </FoldedTooltip>
      ) : null}
      {projectsCapability.allowed ? (
        <FoldedTooltip tooltipSide={tooltipSide} destination="projects">
          <Link
            to={PROJECTS_ROUTE_PATH}
            aria-current={pathname === PROJECTS_ROUTE_PATH ? "page" : undefined}
            data-testid="sidebar-projects-link"
            style={destinationStyle(projectsIndex)}
            className={cn(
              DESTINATION_CLASS_NAME,
              pathname === PROJECTS_ROUTE_PATH
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-muted-foreground/70",
            )}
          />
        </FoldedTooltip>
      ) : null}
    </div>
  );
});

export function destinationStyle(index: number): CSSProperties {
  return { "--sidebar-fold-index": index } as CSSProperties;
}

const DESTINATIONS = {
  issues: { icon: CircleDotIcon, labelKey: "destination.issues" },
  "pull-requests": { icon: GitPullRequestIcon, labelKey: "destination.pullRequests" },
  kanban: { icon: Columns3Icon, labelKey: "destination.kanban" },
  projects: { icon: FoldersIcon, labelKey: "destination.projects" },
} as const;

export type DestinationTooltipSide = "bottom" | "right" | null;

/** An icon in a folded toolbar or page rail shows its name off the navigation axis. */
export function FoldedTooltip(props: {
  readonly tooltipSide: DestinationTooltipSide;
  readonly destination: keyof typeof DESTINATIONS;
  /** Shown after the label (and, folded, on the icon), like the Automations badge. */
  readonly badge?: ReactNode;
  readonly children: ReactElement;
}) {
  const t = useTranslation(sidebarMessages);
  const { icon: Icon, labelKey } = DESTINATIONS[props.destination];
  const label = t(labelKey);
  return (
    <Tooltip disabled={!props.tooltipSide}>
      <TooltipTrigger render={props.children}>
        <Icon className="size-3.5 shrink-0" />
        <span className="sidebar-fold-label min-w-0 flex-1">{label}</span>
        {props.badge}
      </TooltipTrigger>
      <TooltipPopup side={props.tooltipSide ?? "bottom"}>{label}</TooltipPopup>
    </Tooltip>
  );
}

/** The Automations dialog's entry, with the waiting-run badge. */
function AutomationsEntry(props: {
  readonly tooltipSide: DestinationTooltipSide;
  readonly index: number;
}) {
  const t = useTranslation(sidebarMessages);
  const waiting = useWaitingAutomationRuns();
  const label = t("destination.automations");
  return (
    <Tooltip disabled={!props.tooltipSide}>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-testid="sidebar-automations-button"
            aria-label={waiting ? t("destination.automationsWaiting", { count: waiting }) : label}
            onClick={(event) => openAutomationsDialog({ origin: event.currentTarget })}
            onPointerEnter={preloadAutomationsDialog}
            onFocus={preloadAutomationsDialog}
            style={destinationStyle(props.index)}
            className={cn(DESTINATION_CLASS_NAME, "text-muted-foreground/70")}
          />
        }
      >
        <CalendarClockIcon className="size-3.5 shrink-0" />
        <span className="sidebar-fold-label min-w-0 flex-1">{label}</span>
        {waiting ? <WaitingBadge>{waiting}</WaitingBadge> : null}
      </TooltipTrigger>
      <TooltipPopup side={props.tooltipSide ?? "bottom"}>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function WaitingBadge(props: { readonly children: ReactNode }) {
  return (
    <span className="sidebar-fold-badge inline-grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-foreground/8 px-[5px] text-[10px] font-semibold text-foreground tabular-nums">
      {props.children}
    </span>
  );
}
