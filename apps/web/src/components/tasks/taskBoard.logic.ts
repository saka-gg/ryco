import { scopeThreadRef, scopeProjectRef, scopedProjectKey } from "@ryco/client-runtime/scoped";
import {
  visibleTaskThread,
  compareDoneTasks,
  compareOpenTasks,
  isProjectChangeRequestLink,
  listTaskChats,
  projectRepositoryKey,
  resolveLinkedChatStatus,
  taskLinkLabel,
  taskViewsOf,
  type LocalTaskView,
  type LocalTasksEnvironmentState,
} from "@ryco/client-runtime/state/tasks";
import {
  fullThreadEntry,
  SHARING_PRIVACY_OFF,
  type SharingPrivacy,
  resolveThreadWorkspacePullRequestLink,
  type EnvironmentState,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import type {
  EnvironmentId,
  LocalTaskDelegationStatus,
  ProjectId,
  ThreadId,
  ThreadPullRequestWatchSummary,
  WorktreeId,
  WorktreePullRequestLink,
} from "@ryco/contracts";
import { aggregateLocalTaskStatus } from "@ryco/shared/localTasks";
import { readWorktreePullRequestLinks } from "@ryco/shared/worktreePullRequests";

export const BOARD_COLUMNS = ["todo", "attention", "running", "review", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export type BoardCoverage =
  | "live"
  | "partial"
  | "saved"
  | "waiting"
  | "offline"
  | "failed"
  | "loading";

export interface BoardMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly writable?: boolean;
  readonly session?: object | null;
  readonly assignees?: boolean;
  readonly offline: boolean;
}

export interface BoardSource extends Pick<
  EnvironmentState,
  "sidebarThreadSummaryById" | "projectById" | "worktreeById"
> {
  readonly machine: BoardMachine;
  readonly tasks: LocalTasksEnvironmentState;
}

export interface BoardChat {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string | null;
  readonly threadId: ThreadId;
  readonly title: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly status: LocalTaskDelegationStatus;
  readonly error: string | null;
  readonly canOpen: boolean;
  readonly live: boolean;
}

export interface BoardReview {
  readonly key: string;
  readonly machine: BoardMachine;
  readonly projectId: ProjectId | null;
  readonly number: number;
  readonly title: string | null;
  readonly url: string | null;
  readonly state: WorktreePullRequestLink["state"];
  readonly watch: ThreadPullRequestWatchSummary | null;
}

export interface BoardCard {
  readonly key: string;
  readonly machine: BoardMachine;
  readonly coverage: BoardCoverage;
  readonly readAt: number | null;
  readonly task: LocalTaskView;
  readonly projectKey: string | null;
  readonly project: string | null;
  readonly column: BoardColumn;
  readonly source: BoardChat | null;
  readonly chats: ReadonlyArray<BoardChat>;
  readonly reviews: ReadonlyArray<BoardReview>;
}

export function boardCoverage({ machine, tasks }: BoardSource): BoardCoverage {
  if (tasks.status === "error") return "failed";
  if (tasks.saved && !tasks.truncated) return "saved";
  if (!machine.connected) return machine.offline ? "offline" : "waiting";
  if (tasks.readAt === null || tasks.status !== "ready") return "loading";
  return tasks.truncated ? "partial" : "live";
}

type Worktrees = NonNullable<BoardSource["worktreeById"]>;
type PrEntry = { readonly updatedAt: string; readonly link: WorktreePullRequestLink };
const reviewIndexes = new WeakMap<Worktrees, Map<string, PrEntry>>();

/** Only cached worktree state. Even a board with thousands of tasks makes no forge calls. */
function reviewIndex(worktrees: Worktrees) {
  const cached = reviewIndexes.get(worktrees);
  if (cached) return cached;
  const byRequest = new Map<string, PrEntry>();
  for (const tree of Object.values(worktrees)) {
    for (const link of readWorktreePullRequestLinks(tree)) {
      if (link.dismissedAt) continue;
      const key = JSON.stringify([tree.projectId, link.number]);
      const previous = byRequest.get(key);
      if (!previous || previous.updatedAt < tree.updatedAt)
        byRequest.set(key, { updatedAt: tree.updatedAt, link });
    }
  }
  reviewIndexes.set(worktrees, byRequest);
  return byRequest;
}

function reviewsOf(
  task: LocalTaskView,
  owner: BoardSource,
  summaries: ReadonlyMap<SidebarThreadSummary, BoardSource>,
) {
  const reviews = new Map<string, BoardReview>();
  function add(
    source: BoardSource,
    projectId: ProjectId | null,
    number: number,
    fallback: { readonly title?: string | null; readonly url?: string | null | undefined },
    watch?: ThreadPullRequestWatchSummary,
  ) {
    const machine = source.machine;
    const project = projectId ? source.projectById[projectId] : undefined;
    const key = JSON.stringify([
      machine.environmentId,
      projectId,
      number,
      projectId ? null : fallback.url,
    ]);
    const previous = reviews.get(key);
    const known =
      project && source.worktreeById
        ? reviewIndex(source.worktreeById).get(JSON.stringify([project.id, number]))?.link
        : null;
    reviews.set(key, {
      key,
      machine,
      projectId: project?.id ?? null,
      number,
      title: known?.title ?? previous?.title ?? fallback.title ?? null,
      url: known?.url ?? previous?.url ?? fallback.url ?? null,
      state: known?.state ?? null,
      watch: watch ?? previous?.watch ?? null,
    });
  }
  const project = task.projectId ? owner.projectById[task.projectId] : undefined;
  for (const link of task.links) {
    if (link.kind !== "pr") continue;
    // A pasted URL in another repository is external even if its number happens to match.
    const local = isProjectChangeRequestLink(
      link,
      projectRepositoryKey(project?.repositoryIdentity),
    );
    add(owner, local ? task.projectId : null, link.number, link);
  }
  for (const [thread, source] of summaries) {
    const tree = thread.worktreeId
      ? source.worktreeById?.[thread.worktreeId as WorktreeId]
      : undefined;
    if (tree && tree.projectId === thread.projectId) {
      const link = resolveThreadWorkspacePullRequestLink(thread, {
        pullRequests: readWorktreePullRequestLinks(tree),
      });
      if (link) add(source, thread.projectId, link.number, link);
    }
    for (const watch of thread.pullRequestWatches?.active ?? []) {
      add(source, thread.projectId, watch.number, watch, watch);
    }
  }
  return [...reviews.values()];
}

function visibleSummary(source: BoardSource | undefined, id: ThreadId, privacy: SharingPrivacy) {
  if (!source?.machine.connected) return;
  const row = fullThreadEntry(source.sidebarThreadSummaryById[id]);
  return visibleTaskThread(scopeThreadRef(source.machine.environmentId, id), row, privacy)
    ? row
    : undefined;
}

function cardFor(
  task: LocalTaskView,
  owner: BoardSource,
  machines: ReadonlyMap<EnvironmentId, BoardSource>,
  privacy: SharingPrivacy,
): BoardCard {
  const { machine, tasks } = owner;
  const saved = tasks.saved?.ids.has(task.taskId) ? tasks.saved : null;
  const project = task.projectId ? owner.projectById[task.projectId] : undefined;
  const summaries = new Map<SidebarThreadSummary, BoardSource>();
  const getSummary = (threadId: ThreadId) => visibleSummary(owner, threadId, privacy);
  const chats: BoardChat[] = listTaskChats(task, getSummary, privacy).map((chat) => {
    const summary = getSummary(chat.threadId);
    if (summary) summaries.set(summary, owner);
    return {
      key: JSON.stringify(["local", machine.environmentId, chat.key]),
      threadId: chat.threadId,
      environmentId: machine.environmentId,
      machineLabel: machine.label,
      title: summary?.title ?? null,
      branch: chat.branch,
      worktreePath: summary?.worktreePath ?? null,
      status: chat.status,
      error: chat.error,
      canOpen: !!summary,
      live: machine.connected && (!saved || !!summary),
    };
  });
  for (const link of task.links) {
    if (link.kind !== "thread" || !link.environmentId) continue;
    // Resolve a moved chat strictly on its owner. A missing grant reveals no title or status.
    const target = machines.get(link.environmentId);
    const summary = visibleSummary(target, link.threadId, privacy);
    if (target && summary) summaries.set(summary, target);
    chats.push({
      key: JSON.stringify(["remote", link.environmentId, link.threadId]),
      environmentId: link.environmentId,
      machineLabel: target?.machine.label ?? null,
      threadId: link.threadId,
      title: summary?.title ?? null,
      branch: summary?.branch ?? null,
      worktreePath: summary?.worktreePath ?? null,
      status: resolveLinkedChatStatus(summary),
      live: target?.machine.connected === true,
      canOpen: !!summary,
      error: null,
    });
  }
  const status = aggregateLocalTaskStatus(chats.map((chat) => chat.status));
  const column =
    task.state === "done"
      ? "done"
      : status === "needs-you" || status === "failed"
        ? "attention"
        : status === "starting" || status === "running"
          ? "running"
          : status;
  return {
    key: JSON.stringify([machine.environmentId, task.taskId]),
    machine,
    task,
    coverage: saved ? "saved" : boardCoverage(owner),
    readAt: saved?.readAt ?? tasks.readAt,
    project: project?.name ?? null,
    projectKey: project
      ? scopedProjectKey(scopeProjectRef(machine.environmentId, project.id))
      : null,
    column,
    source: column === "done" ? null : (chats.find((chat) => chat.status === status) ?? null),
    chats,
    reviews: reviewsOf(task, owner, summaries),
  };
}

export interface TaskProjectScope {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function buildTaskBoard(
  sources: readonly BoardSource[],
  privacy: SharingPrivacy = SHARING_PRIVACY_OFF,
  scope?: TaskProjectScope,
) {
  const machines = new Map(
    sources
      .filter(
        (source) =>
          source.tasks.error?.kind !== "forbidden" && source.tasks.error?.kind !== "unsupported",
      )
      .map((source) => [source.machine.environmentId, source] as const),
  );
  const cards: BoardCard[] = [];
  for (const owner of machines.values()) {
    if (scope && owner.machine.environmentId !== scope.environmentId) continue;
    for (const task of taskViewsOf(owner.machine.environmentId, owner.tasks)) {
      if (scope && task.projectId !== scope.projectId) continue;
      cards.push(cardFor(task, owner, machines, privacy));
    }
  }
  return cards;
}

export type BoardPrFilter = "all" | "linked" | "open" | "merged" | "closed" | "failing";
export interface BoardFilters {
  readonly assignee: string | null;
  readonly machine: string;
  readonly project: string;
  readonly column: BoardColumn | "all";
  readonly review: BoardPrFilter;
  readonly query: string;
}
export const ALL_BOARD_FILTERS: BoardFilters = {
  assignee: null,
  machine: "",
  project: "",
  column: "all",
  review: "all",
  query: "",
};

export function boardColumns(cards: readonly BoardCard[], filters: BoardFilters) {
  const columns: Record<BoardColumn, BoardCard[]> = {
    todo: [],
    attention: [],
    running: [],
    review: [],
    done: [],
  };
  const query = filters.query.trim().toLowerCase();
  for (const card of cards) {
    if (filters.assignee !== null && filters.assignee !== (card.task.assignee ?? "")) continue;
    if (filters.machine && card.machine.environmentId !== filters.machine) continue;
    if (filters.project && card.projectKey !== filters.project) continue;
    if (filters.column !== "all" && card.column !== filters.column) continue;
    if (
      filters.review !== "all" &&
      !card.reviews.some(
        (review) =>
          filters.review === "linked" ||
          (filters.review === "failing"
            ? (review.watch?.failingChecks ?? 0) > 0
            : review.state === filters.review),
      )
    )
      continue;
    if (
      query &&
      ![
        card.task.title,
        card.task.assignee,
        card.project,
        card.machine.label,
        ...card.task.links.flatMap((link) => (link.kind === "thread" ? [] : [taskLinkLabel(link)])),
        ...card.chats.flatMap((chat) => [chat.title, chat.branch]),
        ...card.reviews.flatMap((review) => [review.title, `#${review.number}`]),
      ].some((value) => value?.toLowerCase().includes(query))
    )
      continue;
    columns[card.column].push(card);
  }
  for (const key of BOARD_COLUMNS) {
    const compare = key === "done" ? compareDoneTasks : compareOpenTasks;
    columns[key].sort((a, b) => compare(a.task, b.task));
  }
  return columns;
}
