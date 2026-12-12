import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { refreshLocalTasks, taskLinkKey, taskLinkLabel } from "@ryco/client-runtime/state/tasks";
import { useRouter } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleDotIcon,
  CirclePauseIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareCheckIcon,
} from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";

import { usePrimaryEnvironmentId } from "~/environments/primary";
import { useTranslation, type Translator } from "~/i18n";
import { useLocaleFormatters } from "~/i18n/formatters";
import { cn } from "~/lib/utils";
import { buildPullRequestLocation } from "~/pullRequestsRoute";
import { buildTaskCardLocation } from "~/tasksRoute";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  BoardBatchEditor,
  BoardCardEditor,
  editableCard,
  pinBoardCard,
  SELECTION_LIMIT,
  type BoardSelection,
} from "./TaskBoardEdits";
import { TaskLinkIcon } from "./TaskLinkIcon";
import type { TasksSearch } from "./tasksSearch";
import {
  ALL_BOARD_FILTERS,
  BOARD_COLUMNS,
  boardColumns,
  boardCoverage,
  type BoardCard,
  type BoardChat,
  type BoardColumn,
  type BoardFilters,
  type BoardReview,
  type BoardSource,
} from "./taskBoard.logic";
import { TaskBoardReader, useTaskBoard } from "./useTaskBoard";

const COLUMN_ICONS = {
  todo: CircleDashedIcon,
  attention: CirclePauseIcon,
  running: CircleDotIcon,
  review: SquareCheckIcon,
  done: CheckCircle2Icon,
};
const COLUMN_COLORS = {
  todo: "text-muted-foreground",
  attention: "text-warning",
  running: "text-info",
  review: "text-primary",
  done: "text-success",
};
const PAGE_SIZE = 24;
const SELECT = "max-w-56 min-w-0 h-8 rounded-md border border-border bg-background px-2 text-xs";
const LINK =
  "flex min-w-0 items-center gap-1.5 break-words text-left hover:underline disabled:no-underline disabled:text-muted-foreground";
type TaskTranslator = Translator<typeof tasksMessages.source>;

function chatStatus(t: TaskTranslator, status: BoardChat["status"]) {
  if (status === "unavailable") return t("board.unknown");
  if (status === "failed") return t("board.failed");
  return t(`chatStatus.${status}`);
}

interface BoardNavigation {
  readonly search: TasksSearch;
  readonly onSearchChange: (next: TasksSearch) => void;
}

export function TaskBoard(props: BoardNavigation) {
  const { sources, cards } = useTaskBoard();
  return (
    <>
      {sources.map(({ machine }) => (
        <TaskBoardReader key={machine.environmentId} machine={machine} />
      ))}
      <TaskBoardView sources={sources} cards={cards} {...props} />
    </>
  );
}

export function TaskBoardView({
  sources,
  cards,
  search,
  onSearchChange,
}: BoardNavigation & {
  readonly sources: readonly BoardSource[];
  readonly cards: readonly BoardCard[];
}) {
  const t = useTranslation(tasksMessages);
  const [filters, setFilters] = useState(ALL_BOARD_FILTERS);
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const deferred = useDeferredValue(filters);
  const assignees = useMemo(
    () =>
      [...new Set(cards.flatMap(({ task }) => (task.assignee ? [task.assignee] : [])))].toSorted(
        (a, b) => a.localeCompare(b),
      ),
    [cards],
  );
  const toggle = (card: BoardCard) => {
    setSelection((selected) => {
      if (!selected) return selected;
      const next = new Map(selected);
      if (!next.delete(card.key) && editableCard(card) && next.size < SELECTION_LIMIT)
        next.set(card.key, pinBoardCard(card));
      return next;
    });
  };
  const columns = useMemo(() => boardColumns(cards, deferred), [cards, deferred]);
  const selectedCard =
    search.task && search.env
      ? cards.find(
          (card) => card.machine.environmentId === search.env && card.task.taskId === search.task,
        )
      : null;
  const projects = useMemo(() => {
    const ordered = new Map<string, string>();
    for (const card of cards) {
      if (
        !card.projectKey ||
        !card.project ||
        (filters.machine && filters.machine !== card.machine.environmentId)
      )
        continue;
      ordered.set(card.projectKey, `${card.project} · ${card.machine.label}`);
    }
    return [...ordered].toSorted(([, a], [, b]) => a.localeCompare(b));
  }, [cards, filters.machine]);
  const update = (patch: Partial<BoardFilters>) =>
    setFilters((current) => ({ ...current, ...patch }));
  // Use all authorized cards, independent of filters. A removed row must
  // never join a later batch simply because its key reappears.
  const retained = useMemo(() => {
    if (!selection?.size) return selection;
    const missing = new Set(selection.keys());
    for (const card of cards) {
      missing.delete(card.key);
      if (!missing.size) return selection;
    }
    const remaining = new Map(selection);
    for (const key of missing) remaining.delete(key);
    return remaining.size ? remaining : null;
  }, [selection, cards]);
  if (retained !== selection) {
    setSelection(retained);
    if (!retained) setReviewing(false);
  }
  // Live updates can remove an option. Never leave a hidden filter active.
  if (filters.machine && !sources.some(({ machine }) => machine.environmentId === filters.machine))
    update({ machine: "", project: "" });
  else if (filters.project && !projects.some(([id]) => id === filters.project))
    update({ project: "" });
  else if (filters.assignee && !assignees.includes(filters.assignee)) update({ assignee: null });
  const connected = sources.filter(({ machine }) => machine.connected).length;
  const incomplete = sources.some((source) => boardCoverage(source) !== "live");
  const visible = BOARD_COLUMNS.filter(
    (key) => deferred.column === "all" || deferred.column === key,
  );
  const narrowed =
    filters.assignee !== null ||
    filters.query ||
    filters.machine ||
    filters.project ||
    filters.column !== "all" ||
    filters.review !== "all";
  return (
    <section className="space-y-4 text-[13px]" data-testid="task-board">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold tracking-tight">{t("board.title")}</h1>
        <span className="text-muted-foreground text-xs">
          {t("board.connected", { live: connected, total: sources.length })}
        </span>
        {incomplete ? <span className="text-xs text-warning">{t("board.partial")}</span> : null}
        <p className="w-full text-xs text-muted-foreground">{t("board.subtitle")}</p>
      </header>
      {sources.length === 0 ? (
        <p className="text-muted-foreground">{t("board.noAccess")}</p>
      ) : (
        <>
          <ul className="flex flex-wrap gap-2">
            {sources.map((source) => (
              <MachineItem key={source.machine.environmentId} source={source} />
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <label className="flex h-8 min-w-48 flex-1 items-center gap-2 rounded-md border border-border px-2">
              <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <input
                type="search"
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                value={filters.query}
                onChange={(event) => update({ query: event.target.value })}
                aria-label={t("board.search")}
                placeholder={t("board.search")}
              />
            </label>
            <select
              className={SELECT}
              aria-label={t("board.allMachines")}
              value={filters.machine}
              onChange={(event) => update({ machine: event.target.value, project: "" })}
            >
              <option value="">{t("board.allMachines")}</option>
              {sources.map(({ machine }) => (
                <option key={machine.environmentId} value={machine.environmentId}>
                  {machine.label}
                </option>
              ))}
            </select>
            <select
              className={SELECT}
              aria-label={t("board.allProjects")}
              value={filters.project}
              onChange={(event) => update({ project: event.target.value })}
            >
              <option value="">{t("board.allProjects")}</option>
              {projects.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              className={SELECT}
              aria-label={t("board.allStatuses")}
              value={filters.column}
              onChange={(event) => update({ column: event.target.value as BoardFilters["column"] })}
            >
              <option value="all">{t("board.allStatuses")}</option>
              {BOARD_COLUMNS.map((key) => (
                <option key={key} value={key}>
                  {t(`board.column.${key}`)}
                </option>
              ))}
            </select>
            <select
              className={SELECT}
              aria-label={t("board.allPrs")}
              value={filters.review}
              onChange={(event) => update({ review: event.target.value as BoardFilters["review"] })}
            >
              <option value="all">{t("board.allPrs")}</option>
              {(["linked", "open", "merged", "closed", "failing"] as const).map((key) => (
                <option key={key} value={key}>
                  {t(`board.pr.${key}`)}
                </option>
              ))}
            </select>
            <select
              className={SELECT}
              aria-label={t("board.allAssignees")}
              value={filters.assignee === null ? "" : "name:" + filters.assignee}
              onChange={(event) =>
                update({ assignee: event.target.value ? event.target.value.slice(5) : null })
              }
            >
              <option value="">{t("board.allAssignees")}</option>
              <option value="name:">{t("board.unassigned")}</option>
              {assignees.map((name) => (
                <option key={name} value={"name:" + name}>
                  {name}
                </option>
              ))}
            </select>
            {selection ? (
              <>
                <Button variant="outline" size="sm" onClick={() => setSelection(null)}>
                  {t("board.cancel")}
                </Button>
                <Button
                  size="sm"
                  disabled={selection.size === 0}
                  onClick={() => setReviewing(true)}
                >
                  {t("board.reviewChanges", { count: selection.size })}
                </Button>
                {selection.size >= SELECTION_LIMIT ? (
                  <p role="status">{t("board.capacity")}</p>
                ) : null}
              </>
            ) : cards.some(editableCard) ? (
              <Button variant="outline" size="sm" onClick={() => setSelection(new Map())}>
                {t("board.select")}
              </Button>
            ) : null}
            {narrowed ? (
              <Button variant="ghost" size="sm" onClick={() => setFilters(ALL_BOARD_FILTERS)}>
                {t("board.reset")}
              </Button>
            ) : null}
          </div>
          {narrowed && visible.every((key) => columns[key].length === 0) ? (
            <p role="status" className="text-muted-foreground">
              {t("board.empty")}
            </p>
          ) : null}
          <div
            className={cn(
              "grid items-start gap-3 overflow-x-auto pb-2",
              visible.length === 1
                ? "max-w-lg grid-cols-1"
                : "grid-cols-[repeat(5,minmax(210px,1fr))]",
            )}
          >
            {visible.map((column) => (
              <TaskColumn
                key={column}
                column={column}
                cards={columns[column]}
                selection={selection}
                onOpen={(card) =>
                  selection
                    ? toggle(card)
                    : onSearchChange(
                        buildTaskCardLocation(card.machine.environmentId, card.task.taskId).search,
                      )
                }
              />
            ))}
          </div>
          {reviewing && selection ? (
            <BoardBatchEditor
              selection={selection}
              cards={cards}
              onClose={() => {
                setReviewing(false);
                setSelection(null);
              }}
            />
          ) : selectedCard ? (
            <CardDetails
              key={selectedCard.key}
              card={selectedCard}
              onClose={() => onSearchChange({ view: "board" })}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

function MachineItem({ source }: { readonly source: BoardSource }) {
  const { machine, tasks } = source;
  const t = useTranslation(tasksMessages);
  const fmt = useLocaleFormatters();
  const status = boardCoverage(source);
  return (
    <li className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border/70 px-2 py-1 text-xs">
      <span
        className={cn(
          "size-1.5 rounded-full",
          status === "live"
            ? "bg-success"
            : status === "failed"
              ? "bg-destructive"
              : "bg-muted-foreground/60",
        )}
      />
      <span className="truncate font-medium">{machine.label}</span>
      <span className="truncate text-muted-foreground">
        {t(`board.coverage.${status}`)}
        {tasks.readAt !== null ? ` · ${fmt.date(tasks.readAt, "dateTime")}` : ""}
      </span>
      {machine.connected && status !== "loading" ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t("board.refresh", { machine: machine.label })}
          onClick={() => void refreshLocalTasks(machine.environmentId)}
        >
          <RefreshCwIcon className="size-3" />
        </Button>
      ) : null}
    </li>
  );
}

function TaskColumn({
  column,
  cards,
  selection,
  onOpen,
}: {
  readonly column: BoardColumn;
  readonly selection: BoardSelection | null;
  readonly cards: readonly BoardCard[];
  readonly onOpen: (card: BoardCard) => void;
}) {
  const t = useTranslation(tasksMessages);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const Icon = COLUMN_ICONS[column];
  return (
    <section
      className="min-w-0 rounded-xl bg-muted/50 p-2"
      aria-label={t(`board.column.${column}`)}
    >
      <h2 className="flex items-center gap-2 px-1 pb-2 pt-1 text-xs font-medium">
        <Icon aria-hidden className={cn("size-3.5", COLUMN_COLORS[column])} />
        {t(`board.column.${column}`)}
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">{cards.length}</span>
      </h2>
      <div className="space-y-2">
        {cards.slice(0, limit).map((card) => (
          <button
            type="button"
            key={card.key}
            data-board-card=""
            aria-pressed={selection ? selection.has(card.key) : undefined}
            disabled={
              !!selection &&
              !selection.has(card.key) &&
              (!editableCard(card) || selection.size >= SELECTION_LIMIT)
            }
            className="block w-full space-y-2 rounded-lg border border-border/70 bg-background p-3 text-left hover:border-muted-foreground/60 aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary disabled:opacity-50"
            onClick={() => onOpen(card)}
          >
            <span className="block truncate text-[11px] text-muted-foreground">
              {selection ? (selection.has(card.key) ? "☑ " : "☐ ") : ""}
              {card.machine.label}
              {card.project ? ` · ${card.project}` : ""}
            </span>
            <span className="line-clamp-3 leading-snug font-medium wrap-anywhere">
              {card.task.title}
            </span>
            {card.task.assignee || card.task.priority !== "normal" ? (
              <span className="block truncate text-xs text-muted-foreground">
                {[
                  card.task.assignee,
                  card.task.priority !== "normal" ? t(`board.${card.task.priority}`) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ) : null}
            {card.source ? (
              <span className="block truncate text-xs text-muted-foreground">
                {chatStatus(t, card.source.status)} ·{" "}
                {t("board.source", { machine: card.source.machineLabel ?? card.machine.label })}
              </span>
            ) : null}
            {card.reviews.length > 0 || card.chats.length > 0 || card.coverage !== "live" ? (
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {card.chats.length > 0 ? (
                  <>
                    <MessageSquareIcon className="size-3" />
                    {card.chats.length}
                  </>
                ) : null}
                {card.reviews.length > 0 ? (
                  <>
                    <GitPullRequestIcon className="size-3" />#{card.reviews[0]!.number}
                    {card.reviews.length > 1 ? ` +${card.reviews.length - 1}` : ""}
                  </>
                ) : null}
                {card.coverage !== "live" ? (
                  <span className="ml-auto truncate">{t(`board.coverage.${card.coverage}`)}</span>
                ) : null}
              </span>
            ) : null}
          </button>
        ))}
        {cards.length > limit ? (
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => setLimit((current) => current + PAGE_SIZE)}
          >
            {t("board.more")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function CardDetails({
  card,
  onClose,
}: {
  readonly card: BoardCard;
  readonly onClose: () => void;
}) {
  const t = useTranslation(tasksMessages);
  const fmt = useLocaleFormatters();
  const router = useRouter({ warn: false });
  const primary = usePrimaryEnvironmentId();
  const [editing, setEditing] = useState(false);
  const links = card.task.links.filter((link) => link.kind !== "pr" && link.kind !== "thread");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{card.task.title}</DialogTitle>
          <DialogDescription>
            {[
              card.machine.label,
              card.project,
              t(`board.column.${card.column}`),
              t(`board.coverage.${card.coverage}`),
              card.readAt !== null ? fmt.date(card.readAt, "dateTime") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4 text-sm">
          {editing ? (
            <BoardCardEditor card={card} onClose={() => setEditing(false)} />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {editableCard(card) ? (
                  <Button size="sm" onClick={() => setEditing(true)}>
                    {t("board.edit")}
                  </Button>
                ) : null}
                {primary === card.machine.environmentId &&
                card.machine.connected &&
                card.coverage === "live" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void router?.navigate({ to: "/tasks", search: { task: card.task.taskId } })
                    }
                  >
                    {t("board.openChecklist")}
                  </Button>
                ) : null}
              </div>
              {card.task.assignee ? (
                <p>
                  {t("board.assignee")} · {card.task.assignee}
                </p>
              ) : null}
              {card.task.notes ? (
                <p className="whitespace-pre-wrap wrap-anywhere">{card.task.notes}</p>
              ) : null}
              {card.task.dueAt ? (
                <p>
                  {t("due.label")} · {fmt.date(card.task.dueAt)}
                </p>
              ) : null}
            </>
          )}
          {links.length > 0 ? (
            <section className="space-y-1.5">
              <h3 className="font-medium">{t("board.links")}</h3>
              {links.map((link) => {
                const url = "url" in link ? link.url : null;
                const label = [taskLinkLabel(link), "title" in link ? link.title : null]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <div key={taskLinkKey(link)} className="flex items-center gap-2 wrap-anywhere">
                    <TaskLinkIcon
                      kind={link.kind}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    {url && /^https?:\/\//i.test(url) ? (
                      <a href={url} target="_blank" rel="noreferrer" className={LINK}>
                        {label}
                        <ExternalLinkIcon className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <span>{label}</span>
                    )}
                  </div>
                );
              })}
            </section>
          ) : null}
          {card.chats.length > 0 ? (
            <section className="space-y-2">
              <h3 className="font-medium">{t("board.chats")}</h3>
              {card.chats.map((chat) => (
                <div key={chat.key}>
                  <button
                    type="button"
                    disabled={!chat.canOpen}
                    className={LINK}
                    onClick={() =>
                      void router?.navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(chat.environmentId, chat.threadId),
                        ),
                      })
                    }
                  >
                    <MessageSquareIcon className="size-3.5 shrink-0" />
                    {chat.title ||
                      (chat.machineLabel ? t("chat.fallbackLabel") : t("board.elsewhere"))}
                  </button>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    {[
                      chatStatus(t, chat.status),
                      chat.machineLabel,
                      chat.branch,
                      chat.live || !chat.machineLabel ? null : t("board.coverage.waiting"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {chat.worktreePath ? (
                    <p className="font-mono text-xs text-muted-foreground wrap-anywhere">
                      {chat.worktreePath}
                    </p>
                  ) : null}
                  {chat.error ? (
                    <p className="text-xs text-destructive wrap-anywhere">{chat.error}</p>
                  ) : null}
                </div>
              ))}
            </section>
          ) : null}
          {card.reviews.length > 0 ? (
            <section className="space-y-2">
              <h3 className="font-medium">{t("board.reviews")}</h3>
              {card.reviews.map((review) => (
                <Review key={review.key} review={review} />
              ))}
            </section>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function Review({ review }: { readonly review: BoardReview }) {
  const t = useTranslation(tasksMessages);
  const router = useRouter({ warn: false });
  const { machine, number, projectId, watch } = review;
  const open = (tab: "conversation" | "checks") => {
    if (projectId && machine.connected)
      void router?.navigate(
        buildPullRequestLocation({ environmentId: machine.environmentId, projectId, number, tab }),
      );
  };
  const inApp = projectId && machine.connected;
  const label = `#${number}${review.title ? ` · ${review.title}` : ""}`;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 wrap-anywhere">
        <GitPullRequestIcon className="size-3.5 shrink-0" />
        {inApp ? (
          <button type="button" className={LINK} onClick={() => open("conversation")}>
            {label}
          </button>
        ) : review.url && /^https?:\/\//i.test(review.url) ? (
          <a href={review.url} target="_blank" rel="noreferrer" className={LINK}>
            {label}
            <ExternalLinkIcon className="size-3" />
          </a>
        ) : (
          label
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {machine.label} · {t(`board.pr.${review.state ?? "unknown"}`)}
        {watch?.conflicting ? <span className="text-warning">{t("board.conflict")}</span> : null}
        {watch && watch.failingChecks > 0 ? (
          <span className="text-destructive">
            {t("board.checksFailed", { count: watch.failingChecks })}
          </span>
        ) : watch?.passed ? (
          t("board.checksPassed")
        ) : null}
        {inApp ? (
          <button type="button" className="underline" onClick={() => open("checks")}>
            {t("board.checks")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
