import type {
  ChangeRequestActivity,
  EnvironmentId,
  SourceControlChangeRequestDetail,
  SourceControlProviderInfo,
} from "@ryco/contracts";

import type { MobileQueryResult } from "../../persistence/mobileQueryCache.ts";
import { oldestSavedAt, type PullRequestFreshness } from "./model/pullRequestFreshness.ts";

/**
 * What several reads of the same pull requests say together, for the screens
 * of both phone apps.
 */

/** Every git status push is a new object; keep the provider's identity while it says the same. */
export function sameSourceControlProvider(
  left: SourceControlProviderInfo | null,
  right: SourceControlProviderInfo | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.kind === right.kind && left.name === right.name && left.baseUrl === right.baseUrl;
}

type ListAnswer = Pick<
  MobileQueryResult<unknown>,
  "data" | "error" | "isFetching" | "savedAt" | "fromCurrentSession"
>;

/** How current the list's three reads are together. */
export function pullRequestListFreshness(
  answers: ReadonlyArray<ListAnswer>,
  screenError: string | null,
): {
  readonly savedAt: number | null;
  readonly refreshNotice: string | null;
  readonly refreshing: boolean;
} {
  const refreshing = answers.some((read) => read.isFetching && read.data !== null);
  const stale = answers.some(
    (read) =>
      read.data !== null &&
      (!read.fromCurrentSession || read.savedAt !== null || read.error !== null),
  );
  return {
    savedAt: oldestSavedAt(...answers),
    refreshNotice: stale
      ? refreshing
        ? "Checking for newer pull requests…"
        : (screenError ?? "Couldn’t refresh every pull request list.")
      : null,
    refreshing,
  };
}

/**
 * Detail and viewer can refresh in either order: the date of the displayed
 * saved copy stays until both reads are current for this target.
 */
export function displayedSavedAt(
  answer: PullRequestFreshness,
  shownSavedAt: number | null,
): number | null {
  return answer.state === "current" ? null : oldestSavedAt(answer, { savedAt: shownSavedAt });
}

/**
 * A checks poll can see a push before the activity does. The activity is read
 * once for each such head (this names it), then an explicit retry is required
 * if they still differ.
 */
export function mismatchedPullRequestHead(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly freshness: Pick<PullRequestFreshness, "state">;
  readonly detail: SourceControlChangeRequestDetail | null;
  readonly activity: ChangeRequestActivity | null;
}): string | null {
  const { environmentId, cwd, number, detail, activity } = input;
  return input.freshness.state === "mismatch" &&
    detail?.headSha &&
    detail.headSha !== activity?.headSha
    ? JSON.stringify([environmentId, cwd, number, detail.headSha])
    : null;
}
