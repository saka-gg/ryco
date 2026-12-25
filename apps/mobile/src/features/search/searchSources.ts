import type { SearchGroup, SearchScope } from "@ryco/mobile-core/features/search/model/searchModel";
import { pullRequestSearchGroup } from "@ryco/mobile-core/features/search/model/pullRequestSearchSource";
import { taskSearchGroup } from "@ryco/mobile-core/features/search/model/taskSearchSource";

import { usePullRequestSearch } from "../pullRequests/usePullRequestSearch";
import { useTaskSearch } from "../tasks/useTaskSearch";
import { useThreadSearch } from "./useThreadSearch";

/** What every search source is asked. */
export interface SearchSourceInput {
  /** The trimmed query, or null while the field is empty. */
  readonly query: string | null;
  /** The scopes the selected chip searches; a source skips the others. */
  readonly scopes: ReadonlySet<SearchScope>;
}

/**
 * A search source: a hook that answers the query for the scopes it serves,
 * one group per scope. It runs on every render of Search, so it must debounce
 * any node request itself and answer only for the scopes it was asked.
 */
export type SearchSourceHook = (input: SearchSourceInput) => ReadonlyArray<SearchGroup>;

/**
 * Every source's groups for the query. The sources are called one by one in
 * a fixed order, so hook order never changes between renders.
 */
export function useSearchSources(input: SearchSourceInput): ReadonlyArray<SearchGroup> {
  const threads = useThreadSearch(input);
  // An empty query reads nothing: the PRs scope asks its node only while asked.
  const pullRequests = usePullRequestSearch(
    input.scopes.has("pullRequests") ? (input.query ?? "") : "",
  );
  // Asks the Hub machines for their tasks only while Tasks is searched.
  const tasks = useTaskSearch(input.scopes.has("tasks") ? (input.query ?? "") : "");
  const pullRequestGroups = input.scopes.has("pullRequests")
    ? [pullRequestSearchGroup(pullRequests)]
    : [];
  const taskGroups =
    input.scopes.has("tasks") && input.query !== null ? [taskSearchGroup(tasks)] : [];
  return [...threads, ...pullRequestGroups, ...taskGroups];
}
