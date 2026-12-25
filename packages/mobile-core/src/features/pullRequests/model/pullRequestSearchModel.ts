import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import type { PullRequestListItemModel, PullRequestListScreen } from "./pullRequestListModel.ts";
import type { PullRequestRepositoryChoice } from "./pullRequestRepositoriesModel.ts";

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

/** The answer for a trimmed query, from the list of the repository the PRs tab shows. */
export function pullRequestSearchOf(input: {
  readonly query: string;
  readonly choice: PullRequestRepositoryChoice | null;
  readonly list: {
    readonly screen: Pick<PullRequestListScreen, "items" | "status" | "error">;
    readonly savedAt: number | null;
    readonly refreshNotice: string | null;
    readonly refreshing: boolean;
    readonly refresh: () => void;
  };
}): PullRequestSearch {
  const { query, choice, list } = input;
  if (choice === null) {
    return { results: [], loading: false, unavailable: "No repository with pull requests." };
  }
  if (query.length === 0) return { results: [], loading: false, unavailable: null };
  return {
    results: pullRequestSearchResults(list.screen.items, {
      label:
        choice.machines > 1 && choice.environmentLabel !== null
          ? `${choice.label} · ${choice.environmentLabel}`
          : choice.label,
      environmentId: choice.environmentId,
      projectId: choice.projectId,
    }),
    savedAt: list.savedAt,
    loading: list.screen.status === "loading",
    ...(choice.connected && !list.refreshing ? { refresh: list.refresh } : {}),
    unavailable: choice.connected
      ? (list.refreshNotice ?? list.screen.error)
      : `${choice.environmentLabel ?? "The machine with this repository"} is offline.`,
  };
}
