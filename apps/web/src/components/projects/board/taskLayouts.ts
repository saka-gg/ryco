import { dueAtDayStart, dueAtForDay, parseTaskLinkPaste } from "@ryco/client-runtime/state/tasks";
import { scopedWorkItemLinkKey } from "@ryco/shared/localTasks";
import type {
  KanbanLayout,
  KanbanSaveInput,
  LocalTaskCreateInput,
  LocalTaskLink,
  LocalTaskUpdateInput,
  ProjectId,
} from "@ryco/contracts";
import { cardLink, newBoard, type Board, type Card, type Column } from "./kanbanModel";
import type { BoardCard } from "../../tasks/taskBoard.logic";

export const PROJECT_BOARD = "project";

function localDay(dueAt: string | null) {
  const ms = dueAtDayStart(dueAt);
  if (ms === null) return "";
  const day = new Date(ms);
  return [
    String(day.getFullYear()).padStart(4, "0"),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
}

function editableUrl(link: LocalTaskLink) {
  return "url" in link && link.url ? cardLink(link.url)?.url : undefined;
}

export function asCard(source: BoardCard): Card {
  const { task } = source;
  return {
    id: task.taskId,
    task,
    source,
    title: task.title,
    notes: task.notes,
    due: localDay(task.dueAt),
    priority: task.kanban?.priorityLabel ?? task.priority,
    tags: task.kanban?.tags ?? [],
    assignees: [
      ...new Set([
        ...(task.assignee ? [task.assignee] : []),
        ...(task.kanban?.additionalAssignees ?? []),
      ]),
    ],
    links: task.links.flatMap((link) => editableUrl(link) ?? []),
  };
}

export function layoutOf(board: Board): KanbanLayout {
  return {
    id: board.id,
    title: board.title,
    ...(board.members?.length ? { members: board.members } : {}),
    columns: board.columns.map(({ cards, id, title, color, done }) => ({
      id,
      title,
      ...(color ? { color } : {}),
      done: !!done,
      taskIds: cards.map((c) => c.id),
    })),
  };
}

// A stable identity keeps the first unsaved layout identical on every client.
export const initialLayout = layoutOf(newBoard("All tasks", PROJECT_BOARD));

function destination(columns: readonly Column[], card: Card, assigned?: Column) {
  const done = card.task?.state === "done";
  if (assigned && !!assigned.done === done) return assigned;
  if (!assigned && ["review", "starting", "running"].includes(card.task?.status ?? "")) {
    const active = columns.find((c) => c.id === "progress" && !c.done);
    if (active) return active;
  }
  return columns.find((c) => !!c.done === done) ?? assigned ?? columns[0]!;
}

/** Layouts contain positions only. All fields come from the live project task list. */
export function projectBoards(
  layouts: readonly KanbanLayout[],
  tasks: readonly BoardCard[],
): Board[] {
  const cards = new Map(tasks.map((source) => [source.task.taskId, asCard(source)]));
  const all = layouts.find((b) => b.id === PROJECT_BOARD) ?? initialLayout;
  return [all, ...layouts.filter((b) => b.id !== PROJECT_BOARD)].map((layout) => {
    const placed = new Set<string>();
    const columns = layout.columns.map(({ taskIds: _ids, ...column }) => ({
      ...column,
      cards: new Array<Card>(),
    }));
    const add = (card: Card, assigned?: Column) => {
      if (placed.has(card.id)) return;
      placed.add(card.id);
      const target = destination(columns, card, assigned);
      columns.find((c) => c.id === target.id)!.cards.push(card);
    };
    layout.columns.forEach((column, index) => {
      for (const id of column.taskIds) {
        const card = cards.get(id);
        if (card) add(card, columns[index]);
      }
    });
    if (layout.id === PROJECT_BOARD) for (const card of cards.values()) add(card);
    return { ...layout, columns };
  });
}

// Preserve chat, branch, non-GitHub and other links that this editor does not manage.
// Keep titles on existing external links too.
function taskLinks(card: Card) {
  const remaining = new Set(card.links);
  const links: LocalTaskLink[] = [];
  for (const link of card.task?.links ?? []) {
    const url = editableUrl(link);
    if (!url || remaining.delete(url)) links.push(link);
  }
  for (const url of remaining) {
    const link = parseTaskLinkPaste(url);
    if (!link || !cardLink(url)) throw new Error("Choose a valid GitHub or Jira link.");
    links.push(link);
  }
  return links;
}

function taskPriority(name: string) {
  if (/\b(highest|urgent|blocker|critical|p0)\b/iu.test(name)) return "urgent";
  if (/\b(high|major|p1)\b/iu.test(name)) return "high";
  if (/\b(low|lowest|minor|trivial|p3|p4)\b/iu.test(name)) return "low";
  return "normal";
}

function fields(card: Card) {
  const [assignee, ...additionalAssignees] = card.assignees ?? [];
  const priority = taskPriority(card.priority);
  const dueAt =
    card.task && card.due === localDay(card.task.dueAt)
      ? card.task.dueAt
      : card.due
        ? dueAtForDay(new Date(card.due + "T00:00:00").getTime())
        : null;
  return {
    title: card.title,
    notes: card.notes,
    priority,
    dueAt,
    links: taskLinks(card),
    assignee: assignee ?? null,
    kanban: {
      tags: card.tags ?? [],
      additionalAssignees,
      ...(card.priority && card.priority !== priority ? { priorityLabel: card.priority } : {}),
    },
  } satisfies Partial<LocalTaskCreateInput>;
}

export function saveInput(
  projectId: ProjectId,
  expectedRevision: number,
  layouts: readonly KanbanLayout[],
  previous: Board | undefined,
  next: Board,
): KanbanSaveInput {
  const create: LocalTaskCreateInput[] = [];
  const update: LocalTaskUpdateInput[] = [];
  const before = new Map(
    previous?.columns.flatMap((column) =>
      column.cards.map((card) => [card.id, { column, card }] as const),
    ),
  );
  for (const column of next.columns) {
    for (const card of column.cards) {
      const old = before.get(card.id);
      const state = column.done ? "done" : "todo";
      if (!card.task) {
        create.push({ taskId: card.id, projectId, ...fields(card), state });
        continue;
      }
      // An existing task added to a second view keeps its content and completion.
      if (!old) continue;
      const moved = old.column.id !== column.id;
      const edited = old.card !== card;
      if (!edited && !moved) continue;
      if (card.task.saving || card.task.creating)
        throw new Error("Wait for this task to finish saving.");
      update.push({
        taskId: card.id,
        expectedRevision: card.task.revision,
        ...(edited ? fields(card) : {}),
        ...(moved && !!old.column.done !== !!column.done ? { state } : {}),
      });
    }
  }
  const layout = layoutOf(next);
  const boards = layouts.some((b) => b.id === next.id)
    ? layouts.map((b) => (b.id === next.id ? layout : b))
    : [...layouts, layout];
  return { projectId, expectedRevision, boards, create, update };
}

function identity(url: string) {
  const parsed = URL.parse(url);
  if (!parsed) return url;
  const link = parseTaskLinkPaste(url);
  if (link?.kind === "workItem") {
    // A Jira board URL may identify the issue solely via ?selectedIssue=KEY.
    if (parsed.hostname.endsWith(".atlassian.net"))
      return JSON.stringify([link.provider, parsed.origin, link.key]);
    return scopedWorkItemLinkKey(link) ?? url;
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/u, "").toLowerCase();
}

/** Re-importing the same primary issue/PR reuses the project task. Never identify by title or number alone. */
export function linkImported(board: Board, project: Board): Board {
  const byLink = new Map<string, Card>();
  for (const column of project.columns)
    for (const card of column.cards) {
      for (const url of card.links ?? []) byLink.set(identity(url), card);
    }
  const seen = new Set<string>();
  return {
    ...board,
    columns: board.columns.map((column) => ({
      ...column,
      cards: column.cards.flatMap((card) => {
        const url = card.links?.[0];
        const linked = url ? (byLink.get(identity(url)) ?? card) : card;
        if (seen.has(linked.id)) return [];
        seen.add(linked.id);
        return [linked];
      }),
    })),
  };
}
