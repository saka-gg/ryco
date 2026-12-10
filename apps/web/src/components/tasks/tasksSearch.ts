/**
 * URL state for `/tasks`: `project` keeps the page filtered to one project's
 * tasks across reloads and back/forward. Without it the page shows every task.
 * `task` opens that task's details once (a moved thread's divider links its
 * Task here, docs/thread-forks.md).
 */
export interface TasksSearch {
  readonly project?: string | undefined;
  readonly task?: string | undefined;
}

const MAX_ID_LENGTH = 256;

function searchId(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim() : "";
  return id.length > 0 && id.length <= MAX_ID_LENGTH ? id : null;
}

export function parseTasksSearch(raw: Record<string, unknown>): TasksSearch {
  const project = searchId(raw.project);
  const task = searchId(raw.task);
  return {
    ...(project !== null ? { project } : {}),
    ...(task !== null ? { task } : {}),
  };
}
