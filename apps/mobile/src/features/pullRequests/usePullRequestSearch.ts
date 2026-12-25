import { pullRequestTabListFilters } from "@ryco/mobile-core/features/pullRequests/model/pullRequestListModel";
import {
  pullRequestSearchOf,
  type PullRequestSearch,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestSearchModel";

import { usePullRequestList, useSourceControlProvider } from "./usePullRequestData";
import { usePullRequestTabChoice } from "./usePullRequestRepositoryChoices";

export function usePullRequestSearch(query: string): PullRequestSearch {
  const { choice } = usePullRequestTabChoice();
  const trimmed = query.trim();
  // The host is asked only once there is something to search: opening Search reads nothing.
  const environmentId = trimmed.length > 0 ? (choice?.environmentId ?? null) : null;
  const cwd = choice?.cwd ?? null;
  const provider = useSourceControlProvider(environmentId, cwd);
  const list = usePullRequestList({
    environmentId,
    cwd,
    provider,
    filters: pullRequestTabListFilters({ segment: "all", state: "all", q: trimmed }),
  });
  return pullRequestSearchOf({ query: trimmed, choice, list });
}
