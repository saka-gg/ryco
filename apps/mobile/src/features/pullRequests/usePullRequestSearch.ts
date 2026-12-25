import { pullRequestTabListFilters } from "@ryco/mobile-core/features/pullRequests/model/pullRequestListModel";
import { usePullRequestList, useSourceControlProvider } from "./usePullRequestData";
import { usePullRequestTabChoice } from "./usePullRequestRepositoryChoices";
import { pullRequestSearchResults, type PullRequestSearch } from "./pullRequestSearchModel";

export type { PullRequestSearchResult } from "./pullRequestSearchModel";

export function usePullRequestSearch(query: string): PullRequestSearch {
  const { choice } = usePullRequestTabChoice();
  const trimmed = query.trim();
  const environmentId = choice?.environmentId ?? null;
  const cwd = choice?.cwd ?? null;
  // The host is asked only once there is something to search: opening Search reads nothing.
  const provider = useSourceControlProvider(trimmed.length > 0 ? environmentId : null, cwd);
  const list = usePullRequestList({
    environmentId: trimmed.length > 0 ? environmentId : null,
    cwd,
    provider,
    filters: pullRequestTabListFilters({ segment: "all", state: "all", q: trimmed }),
  });
  if (choice === null) {
    return { results: [], loading: false, unavailable: "No repository with pull requests." };
  }
  if (trimmed.length === 0) return { results: [], loading: false, unavailable: null };
  const results = pullRequestSearchResults(list.screen.items, {
    label:
      choice.machines > 1 && choice.environmentLabel !== null
        ? `${choice.label} · ${choice.environmentLabel}`
        : choice.label,
    environmentId: choice.environmentId,
    projectId: choice.projectId,
  });
  return {
    results,
    savedAt: list.savedAt,
    loading: list.screen.status === "loading",
    ...(choice.connected && !list.refreshing ? { refresh: list.refresh } : {}),
    unavailable: choice.connected
      ? (list.refreshNotice ?? list.screen.error)
      : `${choice.environmentLabel ?? "The machine with this repository"} is offline.`,
  };
}
