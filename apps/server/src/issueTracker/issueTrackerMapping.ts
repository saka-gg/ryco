/**
 * Pure mapping from each tracker's existing model (repository issues from the
 * source-control providers, Jira work items) onto the Issues page's model,
 * and the list rules every tracker shares.
 */
import {
  ISSUE_LIST_MAX_LIMIT,
  RepositoryIssueTrackerKind,
  type IssueDetail,
  type IssueSummary,
  type IssueTrackerKind,
  type RepositoryIssueTrackerKind as RepositoryIssueTrackerKindType,
  type SourceControlIssueDetail,
  type SourceControlIssueSummary,
  type SourceControlProviderKind,
  type WorkItemDetail,
  type WorkItemStateFilter,
  type WorkItemSummary,
} from "@ryco/contracts";
import { DateTime, Option, Schema } from "effect";

const isRepositoryTrackerKind = Schema.is(RepositoryIssueTrackerKind);

/** The tracker a repository's source-control host provides, or null for an unrecognized host. */
export function repositoryTrackerKind(
  kind: SourceControlProviderKind,
): RepositoryIssueTrackerKindType | null {
  return isRepositoryTrackerKind(kind) ? kind : null;
}

export function isRepositoryTracker(
  tracker: IssueTrackerKind,
): tracker is RepositoryIssueTrackerKindType {
  return isRepositoryTrackerKind(tracker);
}

/** A repository issue number from `"123"` or `"#123"`, or null. */
export function parseRepositoryIssueNumber(key: string): number | null {
  const match = /^#?(\d{1,10})$/.exec(key.trim());
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** What a repository tracker is asked for: it only knows open and closed. */
export function repositoryStateFilter(
  state: WorkItemStateFilter,
): "open" | "closed" | "all" | null {
  switch (state) {
    case "open":
      return "open";
    case "done":
    case "closed":
      return "closed";
    case "all":
      return "all";
    case "in_progress":
      // Repository issues have no in-progress state: nothing matches.
      return null;
  }
}

/** Whether a row belongs in a list read with `state` (search reads ignore state, so check). */
export function matchesStateFilter(summary: IssueSummary, state: WorkItemStateFilter): boolean {
  switch (state) {
    case "all":
      return true;
    case "open":
      return summary.state === "open" || summary.state === "in_progress";
    case "in_progress":
      return summary.state === "in_progress";
    case "done":
      return (
        summary.state === "done" ||
        (isRepositoryTracker(summary.tracker) && summary.state === "closed")
      );
    case "closed":
      return summary.state === "done" || summary.state === "closed";
  }
}

export function sanitizeIssueListLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(ISSUE_LIST_MAX_LIMIT, Math.trunc(limit)));
}

export function mapRepositoryIssueSummary(
  tracker: RepositoryIssueTrackerKindType,
  issue: SourceControlIssueSummary,
  scope: string | null,
): IssueSummary {
  return {
    tracker,
    key: String(issue.number),
    displayKey: `#${issue.number}`,
    title: issue.title,
    url: issue.url,
    state: issue.state,
    ...(scope ? { scope } : {}),
    ...(issue.author ? { author: issue.author } : {}),
    assignees: issue.assignees ?? [],
    labels: issue.labels ?? [],
    ...(issue.commentsCount !== undefined ? { commentsCount: issue.commentsCount } : {}),
    updatedAt: issue.updatedAt,
  };
}

export function mapRepositoryIssueDetail(
  tracker: RepositoryIssueTrackerKindType,
  issue: SourceControlIssueDetail,
  scope: string | null,
): IssueDetail {
  return {
    ...mapRepositoryIssueSummary(tracker, issue, scope),
    body: issue.body,
    comments: issue.comments.map((comment) => ({
      ...(comment.id ? { id: comment.id } : {}),
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt,
      ...(comment.reactions ? { reactions: comment.reactions } : {}),
    })),
    truncated: issue.truncated,
  };
}

function jiraProjectKey(key: string): string | null {
  const dash = key.lastIndexOf("-");
  return dash > 0 ? key.slice(0, dash) : null;
}

export function mapWorkItemSummary(item: WorkItemSummary): IssueSummary {
  const scope = jiraProjectKey(item.key);
  return {
    tracker: item.provider,
    key: item.key,
    displayKey: item.key,
    title: item.title,
    url: item.url,
    state: item.state,
    ...(item.stateName ? { stateName: item.stateName } : {}),
    ...(scope ? { scope } : {}),
    ...(item.reporter ? { author: item.reporter } : {}),
    assignees: item.assignee ? [item.assignee] : [],
    labels: (item.labels ?? []).map((name) => ({ name })),
    ...(item.priority ? { priority: item.priority } : {}),
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    updatedAt: item.updatedAt,
  };
}

export function mapWorkItemDetail(item: WorkItemDetail): IssueDetail {
  return {
    ...mapWorkItemSummary(item),
    commentsCount: item.comments.length,
    body: item.description,
    comments: item.comments,
    truncated: item.truncated,
  };
}

function updatedMillis(summary: IssueSummary): number {
  return Option.match(summary.updatedAt, {
    onNone: () => 0,
    onSome: DateTime.toEpochMillis,
  });
}

/** Every tracker's rows as one list: most recently updated first, ties by key. */
export function mergeIssueLists(lists: ReadonlyArray<ReadonlyArray<IssueSummary>>): IssueSummary[] {
  return lists
    .flat()
    .toSorted(
      (left, right) =>
        updatedMillis(right) - updatedMillis(left) ||
        left.tracker.localeCompare(right.tracker) ||
        left.key.localeCompare(right.key),
    );
}
