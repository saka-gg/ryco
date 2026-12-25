import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import type { PullRequestListItemModel } from "@ryco/mobile-core/features/pullRequests/model/pullRequestListModel";

/**
 * The PRs scope of the app's global search: pull requests of the repository
 * the PRs tab shows (any state), ranked by the shared list rules for the
 * query. Each result names the route that opens it.
 */
export interface PullRequestSearchResult {
  readonly key: string;
  readonly number: number;
  readonly title: string;
  /** "acme/app · merged", with the machine when the repository is on several: "acme/app · Mac mini · merged". */
  readonly subtitle: string;
  readonly route: {
    readonly name: "ProjectPullRequest";
    readonly params: {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly number: string;
    };
  };
}

export interface PullRequestSearch {
  readonly results: ReadonlyArray<PullRequestSearchResult>;
  readonly loading: boolean;
  /** Why nothing can be searched (no repository, machine offline); null when it can. */
  readonly unavailable: string | null;
  readonly savedAt?: number | null;
  readonly refresh?: () => void;
}

/** At most this many results, like the other scopes of the global search. */
export const PULL_REQUEST_SEARCH_LIMIT = 20;

interface SearchRepository {
  readonly label: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export function pullRequestSearchResult(
  row: {
    readonly number: number;
    readonly title: string;
    readonly state: string;
    readonly isDraft?: boolean | undefined;
  },
  repository: SearchRepository,
): PullRequestSearchResult {
  const state = row.isDraft && row.state === "open" ? "draft" : row.state;
  return {
    key: `pr:${repository.environmentId}:${repository.projectId}:${row.number}`,
    number: row.number,
    title: row.title,
    subtitle: `${repository.label} · ${state}`,
    route: {
      name: "ProjectPullRequest",
      params: {
        environmentId: repository.environmentId,
        projectId: repository.projectId,
        number: String(row.number),
      },
    },
  };
}

/** The list's rows as search results, in list order, up to the limit. */
export function pullRequestSearchResults(
  items: ReadonlyArray<PullRequestListItemModel>,
  repository: SearchRepository,
): ReadonlyArray<PullRequestSearchResult> {
  const results: PullRequestSearchResult[] = [];
  for (const item of items) {
    if (item.kind !== "row") continue;
    if (results.some((result) => result.number === item.row.number)) continue;
    results.push(pullRequestSearchResult(item.row, repository));
    if (results.length >= PULL_REQUEST_SEARCH_LIMIT) break;
  }
  return results;
}
