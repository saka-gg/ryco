import type {
  ChangeRequestActivity,
  SourceControlChangeRequestDetail,
  SourceControlProviderKind,
} from "@ryco/contracts";
import type { MobileQueryResult } from "../../../persistence/mobileQueryCache.ts";

type Read<T> = Pick<
  MobileQueryResult<T>,
  "isCurrent" | "savedAt" | "isFetching" | "error" | "data"
>;

export interface PullRequestFreshness {
  readonly state: "current" | "checking" | "failed" | "mismatch" | "unverified";
  readonly message: string | null;
  readonly savedAt: number | null;
}

export function oldestSavedAt(
  ...reads: ReadonlyArray<Pick<Read<unknown>, "savedAt">>
): number | null {
  const dates = reads.flatMap((read) => (read.savedAt === null ? [] : [read.savedAt]));
  return dates.length > 0 ? Math.min(...dates) : null;
}

/**
 * Both reads must be from this connection, for this host and this version.
 * The activity response is the source of viewer identity and permissions.
 * A read error can leave useful rows on screen, but they confer no authority.
 */
export function pullRequestFreshness(input: {
  readonly provider: SourceControlProviderKind | null;
  readonly number: number | null;
  readonly detail: Read<SourceControlChangeRequestDetail>;
  readonly activity: Read<ChangeRequestActivity>;
}): PullRequestFreshness {
  const { detail, activity, provider, number } = input;
  const savedAt = oldestSavedAt(detail, activity);
  if (detail.error || activity.error) {
    return {
      state: "failed",
      savedAt,
      message: detail.error
        ? "Couldn’t refresh the pull request."
        : "Couldn’t refresh the review and account.",
    };
  }
  if (
    savedAt !== null ||
    !detail.isCurrent ||
    !activity.isCurrent ||
    detail.isFetching ||
    activity.isFetching ||
    !detail.data ||
    !activity.data
  ) {
    return { state: "checking", savedAt, message: "Checking the latest revision and reviewer…" };
  }
  if (!activity.data.viewer?.login || !detail.data.headSha || !activity.data.headSha) {
    return {
      state: "unverified",
      savedAt,
      message: "The host didn’t confirm the reviewer or revision.",
    };
  }
  if (
    detail.data.number !== number ||
    activity.data.number !== number ||
    detail.data.provider !== provider ||
    activity.data.provider !== provider ||
    detail.data.headSha !== activity.data.headSha
  ) {
    return {
      state: "mismatch",
      savedAt,
      message: "The review and pull request don’t match. Refresh before making changes.",
    };
  }
  return { state: "current", savedAt: null, message: null };
}

export interface ReviewedRevision {
  readonly head: string | null;
  readonly base: string;
  readonly baseSha: string | null;
  readonly url: string;
  readonly login: string | null;
  readonly viewerId: string | null;
}

export function reviewedRevision(
  detail: SourceControlChangeRequestDetail | null,
  activity: ChangeRequestActivity | null,
): ReviewedRevision | null {
  if (detail === null) return null;
  return {
    head: detail.headSha ?? null,
    base: detail.baseRefName,
    baseSha: detail.baseSha ?? null,
    url: detail.url,
    login: activity?.viewer?.login ?? null,
    viewerId: activity?.viewer?.id ?? null,
  };
}

/** A retarget or account change matters even if the commits are identical. */
export function reviewedRevisionChange(
  seen: ReviewedRevision | null,
  live: ReviewedRevision | null,
): string | null {
  if (seen === null || live === null) return null;
  if (seen.login && live.login && seen.login !== live.login)
    return `The reviewer changed to @${live.login}.`;
  if (seen.login && live.login && seen.viewerId !== live.viewerId)
    return "The reviewer account changed.";
  if (seen.url !== live.url) return "The pull request changed.";
  if (seen.base !== live.base) return `The base branch changed to ${live.base}.`;
  if (seen.baseSha !== live.baseSha) return `The revision of ${live.base} changed.`;
  if (seen.head && live.head && seen.head !== live.head)
    return "New commits since you opened this.";
  return null;
}

/**
 * The revision and account the reader first saw: kept once known, the account
 * filled in when it is confirmed later.
 */
export function seenRevision(
  seen: ReviewedRevision | null,
  live: ReviewedRevision | null,
): ReviewedRevision | null {
  if (seen === null) return live;
  if (seen.login !== null || !live?.login) return seen;
  return { ...seen, login: live.login, viewerId: live.viewerId };
}
