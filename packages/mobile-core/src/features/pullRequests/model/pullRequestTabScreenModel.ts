import { PULL_REQUEST_STATE_OPTIONS } from "@ryco/client-runtime/state/pull-request-review";

import type { PullRequestListScreen, PullRequestTabFilters } from "./pullRequestListModel.ts";
import type { PullRequestTabState } from "./pullRequestTabStateModel.ts";

/** The words of the pull request list around its rows, for the tab and a project's own list. */

export const PULL_REQUESTS_PICKER_TITLE = "Show pull requests from";
export const PULL_REQUESTS_SEARCH_PLACEHOLDER = "Title, number, branch, author, label";
export const PULL_REQUESTS_PAUSED =
  "The host is rate limiting this account; these are the last pull requests read.";

/** "All open": the All segment names the state it lists. */
export function pullRequestAllSegmentLabel(state: PullRequestTabFilters["state"]): string {
  if (state === "all") return "All";
  const label = PULL_REQUEST_STATE_OPTIONS.find((option) => option.value === (state ?? "open"));
  return `All ${(label?.label ?? "Open").toLowerCase()}`;
}

export function pullRequestViewerNotice(machine: string): string {
  return `You can read pull requests on ${machine}, but not review or merge them there.`;
}

/** Changes some filters; one set to undefined goes back to its default. */
export function patchPullRequestTabFilters(
  state: PullRequestTabState,
  patch: { readonly [Key in keyof PullRequestTabFilters]?: PullRequestTabFilters[Key] | undefined },
): PullRequestTabState {
  const next: Record<string, unknown> = { ...state.filters, ...patch };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return { ...state, filters: next as unknown as PullRequestTabFilters };
}

export function resetPullRequestTabFilters(state: PullRequestTabState): PullRequestTabState {
  return { ...state, filters: { segment: state.filters.segment } };
}

export interface PullRequestListEmptyState {
  readonly kind: "loading-rows" | "plain" | "card";
  readonly title: string;
  readonly detail: string;
  readonly offersReset: boolean;
}

/** What stands in place of the rows; null while there are any. */
export function pullRequestListEmptyState(input: {
  readonly hasRepository: boolean;
  /** Which repository to show is decided (the saved choice was read). */
  readonly decided: boolean;
  readonly offline: boolean;
  readonly machine: string | null;
  readonly searching: boolean;
  readonly segment: PullRequestTabFilters["segment"];
  readonly activeFilters: number;
  readonly screen: Pick<PullRequestListScreen, "status" | "error" | "emptyTitle" | "emptyDetail">;
}): PullRequestListEmptyState | null {
  const { screen, offline } = input;
  const plain = (title: string, detail: string, offersReset = false) =>
    ({ kind: "plain", title, detail, offersReset }) as const;
  if (input.hasRepository && screen.status === "loading" && !offline) {
    return {
      kind: "loading-rows",
      title: "Loading pull requests",
      detail: "",
      offersReset: false,
    };
  }
  if (!input.hasRepository) {
    return input.decided
      ? plain(
          "No repositories",
          "Pull requests show up here for projects whose checkout has a remote on GitHub or another host.",
        )
      : plain("Loading…", "");
  }
  if (offline && screen.status !== "ready") {
    return plain(
      "Machine offline",
      `Reconnect ${input.machine ?? "this machine"} for the latest pull requests.`,
    );
  }
  if (screen.status === "error") {
    return {
      kind: "card",
      title: "Pull requests could not be read",
      detail: screen.error ?? "Pull to try again.",
      offersReset: false,
    };
  }
  if (screen.status !== "empty") return null;
  const offersReset = input.activeFilters > 0;
  if (input.searching) {
    return plain("No results", "No loaded pull request matches the search.", offersReset);
  }
  return plain(
    screen.emptyTitle,
    input.segment === "review"
      ? "Nobody is waiting for your review here."
      : input.segment === "mine"
        ? "You have no pull requests here."
        : screen.emptyDetail,
    offersReset,
  );
}
