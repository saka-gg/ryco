import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { Columns3Icon, ListTodoIcon, MessagesSquareIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import type { TasksPageView, TasksSearch } from "./tasksSearch";

import { PAGE_BAR_CLASS, PAGE_BAR_TRAILING_WCO_INSET_CLASS } from "~/appChrome";
import { usePageLeadingInsetClass } from "~/hooks/usePageLeadingInsetClass";
import { cn } from "~/lib/utils";

import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";

/**
 * The Tasks page's shell: the 52px page bar (window drag area and the room
 * the collapsed sidebar's controls need, nothing else) over a scrolling
 * column. The checklist stays centred at 680px, the board and groups use the available width.
 */
export function TasksPageLayout(props: {
  readonly view: TasksPageView;
  readonly onSearchChange: (next: TasksSearch) => void;
  readonly children?: ReactNode;
}) {
  const leadingInset = usePageLeadingInsetClass(true, "pl-3");
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header
          data-tasks-page-bar
          className={cn(PAGE_BAR_CLASS, leadingInset, "pr-3", PAGE_BAR_TRAILING_WCO_INSET_CLASS)}
        >
          <TaskViewSwitcher view={props.view} onSearchChange={props.onSearchChange} />
        </header>
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-6 pt-6 pb-24">
            <div className={cn("mx-auto w-full", props.view === "list" && "max-w-[680px]")}>
              {props.children}
            </div>
          </div>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}

export function TaskViewSwitcher(props: {
  readonly view: TasksPageView;
  readonly onSearchChange: (next: TasksSearch) => void;
  readonly projectOnly?: boolean;
}) {
  const t = useTranslation(tasksMessages);
  return (
    <div
      className="no-drag flex min-w-0 items-center gap-1 overflow-x-auto"
      role="group"
      aria-label={t("board.view")}
    >
      {(
        [
          ["list", ListTodoIcon, t("board.list")],
          ["board", Columns3Icon, t("board.tab")],
          ["groups", MessagesSquareIcon, t("board.groups")],
        ] as const
      )
        .filter(([view]) => !props.projectOnly || view !== "groups")
        .map(([view, Icon, label]) => (
          <button
            type="button"
            key={view}
            aria-pressed={props.view === view}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => {
              if (props.view !== view) props.onSearchChange(view === "list" ? {} : { view });
            }}
          >
            <Icon className="size-3.5" aria-hidden />
            {label}
          </button>
        ))}
    </div>
  );
}
