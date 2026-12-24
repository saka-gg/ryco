import { parseProjectsSearch } from "./components/projects/projectsSearch";

export const KANBAN_ROUTE_PATH = "/kanban" as const;
export type KanbanSearch = {
  env?: string;
  project?: string;
  view?: "list" | undefined;
  task?: string | undefined;
};
export function parseKanbanSearch(raw: Record<string, unknown>): KanbanSearch {
  const { env, project } = parseProjectsSearch(raw);
  return {
    ...(env ? { env } : {}),
    ...(project ? { project } : {}),
    ...(raw.view === "tasks" || raw.view === "list" ? { view: "list" } : {}),
    ...(typeof raw.task === "string" && /^[a-zA-Z0-9_-]{1,128}$/u.test(raw.task)
      ? { task: raw.task }
      : {}),
  };
}
