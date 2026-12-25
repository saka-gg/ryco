import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { ScopedThreadRef } from "@ryco/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { cn } from "../../lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { environmentSupportsWorkGroups, openWorkGroupRename } from "../../workGroupTitle";
import { isCompletionUnseen } from "../Sidebar.logic";
import {
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { TooltipTrigger } from "../ui/tooltip";
import type { InboxPreviewHandle } from "./InboxHoverLayer";
import { formatInboxAge, resolveInboxGlyph } from "./inboxRowPresentation";
import type { InboxSidebarRow } from "./inboxSidebarModel";
import { InboxStatusGlyph } from "./InboxStatusGlyph";
import type { InboxWorkGroup } from "./inboxWorkGroups";
import { useInboxClock } from "./useInboxListMotion";

/** The group's glyph and what it stands for; finished work nobody opened yet reads Completed. */
function workGroupStatus(group: InboxWorkGroup, unseen: boolean) {
  return {
    glyph: resolveInboxGlyph(group, unseen),
    label:
      group.state === "idle" && group.finished < group.total
        ? "Waiting"
        : STATUS_LABEL[group.state],
  };
}

const STATUS_LABEL: Readonly<Record<InboxWorkGroup["state"], string>> = {
  "needs-input": "Needs input",
  "delivery-unknown": "Check delivery",
  working: "Working",
  connecting: "Connecting",
  limited: "Limited",
  error: "Error",
  reconnecting: "Reconnecting",
  offline: "Offline",
  idle: "Finished",
};

/** "2 projects · 3 machines"; one of either is named, the machine only where it says something. */
function groupPlaces(host: InboxSidebarRow, group: InboxWorkGroup): string {
  const [project] = group.projects;
  const [machine] = group.machines;
  return [
    group.projects.length > 1 ? `${group.projects.length} projects` : project,
    group.machines.length > 1
      ? `${group.machines.length} machines`
      : host.showMachine
        ? machine?.label
        : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

function RunningAge(props: { readonly since: string }) {
  // Minutes at most change here, but the clock is shared and this renders one text.
  useInboxClock();
  return <>{formatInboxAge(props.since)}</>;
}

/**
 * A work group: one title line, one line of facts, and its threads as one-line rows while open.
 * The rows are the caller's, already capped.
 */
export function InboxWorkGroupBlock(props: {
  readonly host: InboxSidebarRow;
  readonly group: InboxWorkGroup;
  readonly expanded: boolean;
  /** Threads the open group leaves out; 0 when it shows all. */
  readonly foldedCount: number;
  readonly showsAll: boolean;
  readonly previewHandle: InboxPreviewHandle;
  readonly onToggle: () => void;
  readonly onToggleAll: () => void;
  readonly onSettle: (targets: readonly ScopedThreadRef[]) => void;
  readonly children: ReactNode;
}) {
  const { group, host } = props;
  const unseen = useUiStateStore((state) =>
    [host, ...host.delegatedChildren].some(
      (row) =>
        row.state === "idle" &&
        !row.settled &&
        isCompletionUnseen(row.latestTurnCompletedAt, state.threadLastVisitedAtById[row.key]),
    ),
  );
  const status = workGroupStatus(group, unseen);
  const payload = useMemo(() => ({ group, host }), [group, host]);
  const Chevron = props.expanded ? ChevronDownIcon : ChevronRightIcon;
  const settleable = [host, ...host.delegatedChildren].filter(
    (row) => !row.settled && row.settlementActionEnabled && !group.unfinishedKeys.includes(row.key),
  );
  const titledRows = group.customTitleKeys.flatMap(
    (key) => [host, ...host.delegatedChildren].find((row) => row.key === key) ?? [],
  );
  // The thread whose title shows keeps the new one too, even when an older thread now leads.
  const titleRow = titledRows[0] ?? host;
  const refOf = (row: InboxSidebarRow) => scopeThreadRef(row.environmentId, row.threadId);
  const menuItems = () => (
    <>
      <MenuItem
        disabled={
          !titleRow.mutationEnabled || !environmentSupportsWorkGroups(titleRow.environmentId)
        }
        onClick={() =>
          openWorkGroupRename({
            target: refOf(titleRow),
            titled: titledRows.map(refOf),
            currentTitle: group.title,
          })
        }
      >
        <PencilIcon aria-hidden />
        Rename group…
      </MenuItem>
      <MenuItem
        disabled={settleable.length === 0}
        onClick={() => props.onSettle(settleable.map(refOf))}
      >
        <CheckIcon aria-hidden />
        {settleable.length > 0
          ? `Settle finished threads (${settleable.length})`
          : "Settle finished threads"}
      </MenuItem>
    </>
  );
  const closePreview = (open: boolean) => {
    if (open) props.previewHandle.close();
  };
  return (
    <div data-testid="inbox-work-group">
      <ContextMenu onOpenChange={closePreview}>
        <ContextMenuTrigger
          render={<div />}
          className="group/inbox-group relative"
          data-inbox-row-key={`group:${host.key}`}
        >
          <TooltipTrigger
            handle={props.previewHandle}
            payload={payload}
            closeDelay={280}
            delay={300}
            render={
              <button
                type="button"
                aria-expanded={props.expanded}
                aria-label={`${group.title}, ${status.label}, ${group.finished} of ${group.total} finished`}
                className="grid w-full min-w-0 grid-cols-[1.375rem_minmax(0,1fr)_auto] rounded-lg px-2 py-1.5 text-left outline-hidden ring-ring focus-visible:ring-2"
                data-testid="inbox-work-group-header"
                onClick={props.onToggle}
              />
            }
          >
            <span className="flex h-[18px] items-center">
              <InboxStatusGlyph key={status.glyph} kind={status.glyph} />
            </span>
            <span
              className={cn(
                "min-w-0 truncate text-[13px] leading-[18px] font-semibold",
                group.finished === group.total && !unseen
                  ? "text-sidebar-foreground/70"
                  : "text-sidebar-foreground",
              )}
              data-testid="inbox-work-group-title"
            >
              {group.title}
            </span>
            <span className="flex h-[18px] items-center gap-1 pl-2 text-[11px] tabular-nums text-muted-foreground">
              {`${group.finished} / ${group.total}`}
              <Chevron aria-hidden className="size-3 text-muted-foreground/55" />
            </span>
            <span className="col-start-2 flex min-w-0 items-center gap-1 pt-px text-[11.5px] leading-4 text-muted-foreground">
              <span className="truncate">{groupPlaces(host, group)}</span>
              <span aria-hidden>·</span>
              <span className="shrink-0 tabular-nums">
                {group.runningSince ? (
                  <RunningAge since={group.runningSince} />
                ) : (
                  formatInboxAge(group.updatedAt)
                )}
              </span>
            </span>
          </TooltipTrigger>
          <Menu onOpenChange={closePreview}>
            <MenuTrigger
              aria-label={`Group actions for ${group.title}`}
              className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-(--app-motion-duration-chip) group-hover/inbox-group:opacity-100 group-focus-within/inbox-group:opacity-100 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:opacity-100 motion-reduce:transition-none"
            >
              <MoreHorizontalIcon aria-hidden className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" className="min-w-52">
              {menuItems()}
            </MenuPopup>
          </Menu>
        </ContextMenuTrigger>
        <ContextMenuPopup className="min-w-52">{menuItems()}</ContextMenuPopup>
      </ContextMenu>
      {props.expanded ? (
        <div className="ml-3 space-y-px border-l border-sidebar-border/60 pl-1">
          {props.children}
          {props.foldedCount > 0 || props.showsAll ? (
            <button
              type="button"
              className="flex h-6 w-full items-center rounded-md px-2 text-left text-[11px] text-muted-foreground outline-hidden hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={props.onToggleAll}
            >
              {props.showsAll ? "Show fewer" : `Show ${props.foldedCount} more`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
