/**
 * URL state for `/tasks`: `project` keeps the page filtered to one project's
 * tasks across reloads and back/forward. Without it the page shows every task.
 * `task` opens that task's details once (a moved thread's divider links its
 * Task here, docs/thread-forks.md).
 */
export type TasksPageView = "list" | "board" | "groups";

export interface TasksSearch {
  readonly view?: Exclude<TasksPageView, "list"> | undefined;
  readonly project?: string | undefined;
  /** Board links carry both IDs. A bare task ID can only open the selected checklist. */
  readonly env?: string | undefined;
  readonly task?: string | undefined;
}

const MAX_ID_LENGTH = 256;

function searchId(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length > 0 && id.length <= MAX_ID_LENGTH ? id : null;
}

export function parseTasksSearch(raw: Record<string, unknown>): TasksSearch {
  // A list deep link and the aggregate views have separate filters.
  if (raw.view === "groups") return { view: "groups" };
  const project = searchId(raw.project);
  const task = searchId(raw.task);
  if (raw.view === "board") {
    const env = searchId(raw.env);
    return env && task ? { view: "board", env, task } : { view: "board" };
  }
  return {
    ...(project !== null ? { project } : {}),
    ...(task !== null ? { task } : {}),
  };
}
