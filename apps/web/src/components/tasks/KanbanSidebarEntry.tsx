import { Link } from "@tanstack/react-router";
import { memo } from "react";
import { sidebarMessages } from "@ryco/client-runtime/i18n/messages/sidebar";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { KANBAN_ROUTE_PATH } from "~/kanbanRoute";

import {
  DESTINATION_CLASS_NAME,
  type DestinationTooltipSide,
  FoldedTooltip,
  WaitingBadge,
  destinationStyle,
} from "../sidebar/SidebarPrimaryActions";
import { useTasksNeedingUserCount } from "./useTasksNeedingUserCount";

/**
 * The sidebar's Kanban destination, with a badge for open tasks whose chat
 * waits on the user. The count lives here, not in the sidebar, so a change
 * re-renders only this row. It never imports page code: the sidebar is part
 * of the boot graph.
 */
export const KanbanSidebarEntry = memo(function KanbanSidebarEntry(props: {
  readonly tooltipSide: DestinationTooltipSide;
  readonly index: number;
  /** The Kanban page is open. */
  readonly current: boolean;
}) {
  const t = useTranslation(sidebarMessages);
  const needingYou = useTasksNeedingUserCount();
  return (
    <FoldedTooltip
      tooltipSide={props.tooltipSide}
      destination="kanban"
      badge={needingYou > 0 ? <WaitingBadge>{needingYou}</WaitingBadge> : null}
    >
      <Link
        to={KANBAN_ROUTE_PATH}
        aria-current={props.current ? "page" : undefined}
        aria-label={
          needingYou > 0
            ? t("destination.kanbanNeedingYou", { count: needingYou })
            : t("destination.kanban")
        }
        data-testid="sidebar-kanban-link"
        style={destinationStyle(props.index)}
        className={cn(
          DESTINATION_CLASS_NAME,
          props.current
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-muted-foreground/70",
        )}
      />
    </FoldedTooltip>
  );
});
