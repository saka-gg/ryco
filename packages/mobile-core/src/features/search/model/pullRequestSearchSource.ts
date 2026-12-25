import type { PullRequestSearch } from "../../pullRequests/model/pullRequestSearchModel.ts";
import type { SearchGroup, SearchResult } from "./searchModel.ts";

// The PRs scope's adapter: the pull request feature's answer as Search's group.

export function pullRequestSearchGroup(answer: PullRequestSearch): SearchGroup {
  const results = answer.results.map((result): SearchResult => ({
    key: `pr:${result.key}`,
    scope: "pullRequests",
    icon: "arrow.triangle.pull",
    title: result.title,
    detail: result.subtitle,
    trailing: `#${result.number}`,
    accessibilityLabel: `Pull request ${result.number}, ${result.title}, ${result.subtitle}`,
    route: result.route,
  }));
  const message =
    answer.unavailable ?? (answer.savedAt != null ? "Showing the last saved pull requests." : null);
  return {
    scope: "pullRequests",
    results,
    loading: answer.loading,
    ...(message
      ? {
          notice: {
            message,
            savedAt: answer.savedAt ?? null,
            ...(answer.refresh ? { retry: answer.refresh } : {}),
          },
        }
      : {}),
  };
}
