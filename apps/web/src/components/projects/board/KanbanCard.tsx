import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { useRouter } from "@tanstack/react-router";
import { useMemo, type KeyboardEvent } from "react";
import { CalendarIcon, CheckCircle2Icon, MessageSquareIcon, PaperclipIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { openExternalLink } from "~/lib/openExternalLink";
import { cn } from "~/lib/utils";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { chatStatus } from "../../tasks/TaskActivity";
import { TaskLinkIcon } from "../../tasks/TaskLinkIcon";
import { cardLink, type Card } from "./kanbanModel";
import { kanbanLinkLocation, type CardLink } from "./kanbanLink";
import { labelColor } from "./kanbanColors";
import { PriorityIcon } from "./PriorityIcon";

export function LinkedItem({
  checkout,
  link,
}: {
  checkout: ProjectCheckoutOption;
  link: CardLink;
}) {
  const router = useRouter({ warn: false });
  const destination = router && kanbanLinkLocation(checkout, link);
  return (
    <a
      href={link.url}
      draggable={false}
      title={destination ? "Open in Ryco · Ctrl/⌘-click to open externally" : link.url}
      target="_blank"
      rel="noopener noreferrer"
      className="relative inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        if (destination) void router.navigate(destination);
        else openExternalLink(link.url, "Unable to open card link");
      }}
    >
      <TaskLinkIcon kind={link.kind} className="size-3.5" />
      {link.kind === "pr" ? "PR " : link.kind === "issue" ? "Issue " : ""}
      {link.label}
    </a>
  );
}

function TaskSignals({ card }: { card: Card }) {
  const t = useTranslation(tasksMessages);
  const chat = card.source?.source;
  const chats = card.source?.chats.length ?? 0;
  const files = card.task?.files.length ?? 0;
  return (
    <>
      {card.task?.state === "done" ? (
        <CheckCircle2Icon aria-label="Completed" className="size-3.5 text-success" />
      ) : null}
      {chats ? (
        <span
          className={cn(
            "inline-flex items-center gap-1",
            chat?.status === "needs-you" && "text-warning",
            chat?.status === "failed" && "text-destructive",
          )}
        >
          <MessageSquareIcon className="size-3.5" />
          {chats} {chat ? chatStatus(t, chat.status) : null}
        </span>
      ) : null}
      {files ? (
        <span className="inline-flex items-center gap-1" aria-label={files + " attached files"}>
          <PaperclipIcon className="size-3.5" />
          {files}
        </span>
      ) : null}
    </>
  );
}

export function KanbanCard({
  card,
  open,
  checkout,
  compact = false,
  listeners,
  onKeyDown,
}: {
  card: Card;
  checkout: ProjectCheckoutOption;
  open: () => void;
  compact?: boolean;
  listeners?: DraggableSyntheticListeners;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  const links = useMemo(
    () => card.links?.flatMap((url) => cardLink(url) ?? []) ?? [],
    [card.links],
  );
  const assignees = card.assignees ?? [];
  const metadata =
    card.priority ||
    card.due ||
    assignees.length ||
    card.source?.chats.length ||
    card.task?.files.length ||
    card.task?.state === "done";
  return (
    <div
      className={cn(
        "relative flex text-left text-sm wrap-anywhere transition-[border-color,box-shadow] duration-(--app-motion-duration-chip) focus-within:ring-2 focus-within:ring-ring",
        compact
          ? "flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 hover:bg-muted/50 focus-within:ring-inset"
          : "flex-col gap-2 rounded-lg border border-border/75 bg-background p-3 shadow-xs hover:border-primary/40 hover:shadow-md",
      )}
    >
      <button
        type="button"
        className={cn(
          "block text-left font-medium outline-none after:absolute after:inset-0",
          compact
            ? "min-w-36 flex-1 cursor-pointer truncate"
            : "cursor-grab after:rounded-lg active:cursor-grabbing",
        )}
        {...listeners}
        aria-keyshortcuts={
          compact ? undefined : "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
        }
        title={[
          assignees.length ? "Assigned to " + assignees.join(", ") : "",
          compact ? card.title : "Drag or use Alt + arrow keys to move",
        ]
          .filter(Boolean)
          .join(" · ")}
        onKeyDown={onKeyDown}
        onClick={open}
      >
        {card.title}
      </button>
      {card.tags?.length ? (
        <div className={cn("flex flex-wrap gap-1", compact ? "max-w-52" : "-order-1")}>
          {card.tags.map((tag) => (
            <span
              key={tag}
              className={
                "max-w-full truncate rounded px-1.5 py-0.5 text-[11px] font-medium " +
                labelColor(tag)
              }
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}
      {!compact && card.notes ? (
        <p className="line-clamp-2 text-xs whitespace-pre-line text-muted-foreground">
          {card.notes}
        </p>
      ) : null}
      {links.length ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {links.map((link) => (
            <LinkedItem key={link.url} link={link} checkout={checkout} />
          ))}
        </div>
      ) : null}
      {metadata ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 text-xs text-muted-foreground",
            compact && "justify-end",
          )}
        >
          <TaskSignals card={card} />
          {card.priority ? (
            <span className="inline-flex items-center gap-1">
              <PriorityIcon priority={card.priority} />
              {card.priority}
            </span>
          ) : null}
          {card.due ? (
            <time className="inline-flex items-center gap-1 tabular-nums" dateTime={card.due}>
              <CalendarIcon className="size-3.5" />
              {card.due}
            </time>
          ) : null}
          {assignees.length ? (
            <span
              className="pointer-events-none relative ml-auto inline-flex -space-x-1.5"
              aria-label={"Assigned to " + assignees.join(", ")}
            >
              {assignees.slice(0, 3).map((name) => (
                <span
                  key={name}
                  className={
                    "flex size-5 items-center justify-center rounded-full text-[10px] font-semibold ring-2 ring-background " +
                    labelColor(name)
                  }
                >
                  {name.slice(0, 1).toUpperCase()}
                </span>
              ))}
              {assignees.length > 3 ? <span className="pl-2">+{assignees.length - 3}</span> : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
