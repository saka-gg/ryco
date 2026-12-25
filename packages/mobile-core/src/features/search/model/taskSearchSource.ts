import type { TaskSearchResult } from "../../tasks/model/taskSearchModel.ts";
import type { SearchGroup, SearchResult } from "./searchModel.ts";

// The Tasks scope's adapter: the Tasks feature's answer as Search's group.

export interface TaskSearchAnswer {
  readonly results: ReadonlyArray<
    Pick<TaskSearchResult, "key" | "title" | "subtitle" | "done" | "trailing" | "route">
  >;
  readonly loading: boolean;
}

export function taskSearchGroup(answer: TaskSearchAnswer): SearchGroup {
  const results = answer.results.map((result): SearchResult => ({
    key: `task:${result.key}`,
    scope: "tasks",
    icon: result.done ? "checkmark.circle" : "checklist",
    title: result.title,
    detail: result.subtitle,
    ...(result.trailing ? { trailing: result.trailing } : {}),
    accessibilityLabel: `Task, ${result.title}${result.done ? ", done" : ""}, ${result.subtitle}`,
    route: result.route,
  }));
  return { scope: "tasks", results, loading: answer.loading };
}
