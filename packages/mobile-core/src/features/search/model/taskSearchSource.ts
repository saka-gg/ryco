import type { TaskSearchResult } from "../../tasks/model/taskSearchModel.ts";
import type { SearchGroup, SearchResult } from "./searchModel.ts";
import { englishSearchText, type SearchText } from "../texts.ts";

// The Tasks scope's adapter: the Tasks feature's answer as Search's group.

export interface TaskSearchAnswer {
  readonly results: ReadonlyArray<
    Pick<TaskSearchResult, "key" | "title" | "subtitle" | "done" | "trailing" | "route">
  >;
  readonly loading: boolean;
}

export function taskSearchGroup(
  answer: TaskSearchAnswer,
  t: SearchText = englishSearchText,
): SearchGroup {
  const results = answer.results.map((result): SearchResult => ({
    key: `task:${result.key}`,
    scope: "tasks",
    icon: result.done ? "checkmark.circle" : "checklist",
    title: result.title,
    detail: result.subtitle,
    ...(result.trailing ? { trailing: result.trailing } : {}),
    accessibilityLabel: t(result.done ? "result.done" : "result.task", {
      title: result.title,
      subtitle: result.subtitle,
    }),
    route: result.route,
  }));
  return { scope: "tasks", results, loading: answer.loading };
}
