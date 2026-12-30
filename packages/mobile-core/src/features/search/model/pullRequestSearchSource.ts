import type { PullRequestSearch } from "../../pullRequests/model/pullRequestSearchModel.ts";
import type { SearchGroup, SearchResult } from "./searchModel.ts";
import { englishSearchText, type SearchText } from "../texts.ts";

// The PRs scope's adapter: the pull request feature's answer as Search's group.

export function pullRequestSearchGroup(
  answer: PullRequestSearch,
  t: SearchText = englishSearchText,
): SearchGroup {
  const results = answer.results.map((result): SearchResult => ({
    key: `pr:${result.key}`,
    scope: "pullRequests",
    icon: "arrow.triangle.pull",
    title: result.title,
    detail: result.subtitle,
    trailing: `#${result.number}`,
    accessibilityLabel: t("result.pullRequest", {
      number: String(result.number),
      title: result.title,
      subtitle: result.subtitle,
    }),
    route: result.route,
  }));
  const message = answer.unavailable ?? (answer.savedAt != null ? t("pullRequests.saved") : null);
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
