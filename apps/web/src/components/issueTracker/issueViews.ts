import * as Schema from "effect/Schema";

import {
  compactIssuesSearch,
  parseIssuesSearch,
  type IssuesFilterSearch,
  type IssuesSearch,
} from "./issuesSearch";

/**
 * Saved views: named filter sets for the Issues page, kept on this device
 * (the browser's storage), like the page's other view preferences. A view is
 * the list's filters only; the project and the open issue stay as they are.
 */

export const ISSUE_VIEWS_STORAGE_KEY = "ryco:issues:saved-views:v1";
export const ISSUE_VIEWS_MAX = 30;
export const ISSUE_VIEW_NAME_MAX = 60;

export const IssueView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Stored loosely and read back through `parseIssuesSearch`, which drops anything unknown. */
  search: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean])),
});
export type IssueView = typeof IssueView.Type;

export const IssueViews = Schema.Array(IssueView);

/** The filter fields of `search`, without empty ones. */
export function issueViewFilters(search: IssuesSearch): IssuesFilterSearch {
  const { project: _project, issue: _issue, ...filters } = compactIssuesSearch(search);
  return filters;
}

/** `search` with `view`'s filters in place of its own, on the same project and issue. */
export function applyIssueView(search: IssuesSearch, view: IssueView): IssuesSearch {
  const { project: _project, issue: _issue, ...filters } = parseIssuesSearch(view.search);
  return compactIssuesSearch({ project: search.project, issue: search.issue, ...filters });
}

/** Whether `search` shows exactly `view`'s filters. */
export function isIssueViewActive(search: IssuesSearch, view: IssueView): boolean {
  const current = issueViewFilters(search);
  const saved = issueViewFilters(parseIssuesSearch(view.search));
  const keys = new Set([...Object.keys(current), ...Object.keys(saved)]);
  return [...keys].every(
    (key) => current[key as keyof IssuesFilterSearch] === saved[key as keyof IssuesFilterSearch],
  );
}

/**
 * The views with `search`'s filters saved as `name`: a view of that name (any
 * case) is replaced in place, a new one goes first; at most `ISSUE_VIEWS_MAX`.
 */
export function saveIssueView(
  views: ReadonlyArray<IssueView>,
  input: { readonly id: string; readonly name: string; readonly search: IssuesSearch },
): ReadonlyArray<IssueView> {
  const name = input.name.trim().slice(0, ISSUE_VIEW_NAME_MAX);
  if (name.length === 0) return views;
  const filters: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(issueViewFilters(input.search))) {
    if (typeof value === "string" || typeof value === "boolean") filters[key] = value;
  }
  const existing = views.findIndex((view) => view.name.toLowerCase() === name.toLowerCase());
  if (existing >= 0) {
    return views.map((view, index) =>
      index === existing ? { ...view, name, search: filters } : view,
    );
  }
  return [{ id: input.id, name, search: filters }, ...views].slice(0, ISSUE_VIEWS_MAX);
}

export function removeIssueView(
  views: ReadonlyArray<IssueView>,
  id: string,
): ReadonlyArray<IssueView> {
  return views.filter((view) => view.id !== id);
}
