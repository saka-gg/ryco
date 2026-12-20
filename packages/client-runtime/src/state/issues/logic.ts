import type {
  IssueDetail,
  IssueRef,
  IssueSummary,
  IssueTrackerKind,
  LocalTaskLink,
  ProjectId,
  WorkItemProviderKind,
} from "@ryco/contracts";
import { truncateUtf8 } from "@ryco/shared/utf8Truncate";

import { taskLinkFromSource } from "../tasks/links.ts";
import { repositoryTaskUrlMatches, taskIssueLinkKey } from "@ryco/shared/localTasks";
import { ISSUE_TRACKER_LABELS } from "./labels.ts";

export { ISSUE_TRACKER_LABELS };

/**
 * The Issues page's rules, shared by every client. Issues are not a second
 * linking model: an issue links to chats through a task, as the task link
 * (`{ kind: "issue" }` for a repository issue, `{ kind: "workItem" }` for Jira
 * and Linear) that the Tasks page, the source pickers and Agent Control's task
 * tools already read and write.
 */

const WORK_ITEM_TRACKERS: ReadonlySet<IssueTrackerKind> = new Set<WorkItemProviderKind>([
  "jira",
  "linear",
]);

function isWorkItemTracker(tracker: IssueTrackerKind): tracker is WorkItemProviderKind {
  return WORK_ITEM_TRACKERS.has(tracker);
}

export function issueRef(issue: Pick<IssueSummary, "tracker" | "key">): IssueRef {
  return { tracker: issue.tracker, key: issue.key };
}

/** One key per issue across trackers: `linear:ENG-1`, `github:12`. */
export function issueRefKey(ref: IssueRef): string {
  return `${ref.tracker}:${ref.key}`;
}

/** Reads `issueRefKey` back; null for anything else. */
export function parseIssueRefKey(value: string): IssueRef | null {
  const colon = value.indexOf(":");
  if (colon <= 0) return null;
  const tracker = value.slice(0, colon) as IssueTrackerKind;
  const key = value.slice(colon + 1).trim();
  if (!(tracker in ISSUE_TRACKER_LABELS) || key.length === 0 || key.length > 64) return null;
  return { tracker, key };
}

/**
 * The task link an issue is: the same link a task gets when the issue is
 * picked in the Tasks page's link picker. Null when the tracker's key can't
 * be a task link (a Jira or Linear key the contract would refuse).
 */
export function issueTaskLink(
  issue: Pick<IssueSummary, "tracker" | "key" | "url" | "title">,
): LocalTaskLink | null {
  if (isWorkItemTracker(issue.tracker)) {
    return taskLinkFromSource({
      kind: "workItem",
      workItem: { provider: issue.tracker, key: issue.key, url: issue.url, title: issue.title },
    });
  }
  const number = Number(issue.key);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return taskLinkFromSource({
    kind: "issue",
    issue: { number, url: issue.url, title: issue.title },
  });
}

/** What the tasks that link `issue` need to share with it: its link, and (for a repository issue) the project. */
export interface IssueTaskMatch {
  readonly linkKey: string;
  readonly repositoryIssueUrl?: string;
  /** A repository issue's number means something only within its project's repository. */
  readonly projectId: ProjectId | null;
}

export function issueTaskMatch(
  issue: Pick<IssueSummary, "tracker" | "key" | "url" | "title">,
  projectId: ProjectId,
): IssueTaskMatch | null {
  const link = issueTaskLink(issue);
  const linkKey = link && taskIssueLinkKey(link);
  if (!linkKey) return null;
  return {
    linkKey,
    ...(link.kind === "issue" && link.url ? { repositoryIssueUrl: link.url } : {}),
    projectId: isWorkItemTracker(issue.tracker) ? null : projectId,
  };
}

/** The tasks (of `tasks`) that link the issue `match` describes. */
export function tasksLinkingIssue<
  T extends { readonly links: ReadonlyArray<LocalTaskLink>; readonly projectId: ProjectId | null },
>(tasks: Iterable<T>, match: IssueTaskMatch): T[] {
  const found: T[] = [];
  for (const task of tasks) {
    if (match.projectId !== null && task.projectId !== match.projectId) continue;
    if (
      task.links.some(
        (link) =>
          taskIssueLinkKey(link) === match.linkKey &&
          (link.kind !== "issue" || repositoryTaskUrlMatches(link.url, match.repositoryIssueUrl)),
      )
    )
      found.push(task);
  }
  return found;
}

/** The description a task started from an issue carries into its first message. */
export const ISSUE_TASK_NOTES_MAX_BYTES = 6 * 1024;

/**
 * Notes for a task made from an issue. A repository issue's chat gets the
 * issue attached as context when it opens, so its notes stay empty; Jira and
 * Linear have no such context, so their description goes in the notes.
 */
export function issueTaskNotes(issue: Pick<IssueDetail, "tracker" | "body" | "url">): string {
  if (!isWorkItemTracker(issue.tracker)) return "";
  const body = issue.body.trim();
  if (body.length === 0) return "";
  const cut = truncateUtf8(body, ISSUE_TASK_NOTES_MAX_BYTES);
  return cut.truncated ? `${cut.value.trimEnd()}\n\n… (continued at ${issue.url})` : cut.value;
}

/** The title a task made from an issue gets: `ENG-12 Fix the thing`. */
export function issueTaskTitle(issue: Pick<IssueSummary, "displayKey" | "title">): string {
  return `${issue.displayKey} ${issue.title}`.slice(0, 500);
}

// ── Filters ─────────────────────────────────────────────────────────

/**
 * Filters applied over the rows a list read returned. Tracker, state and
 * search go to the server (they change what is read); assignee, label and
 * scope narrow what came back, so they work the same on every tracker.
 */
export interface IssueRowFilters {
  readonly assignee?: string | undefined;
  /** Rows with no assignee. */
  readonly unassigned?: boolean | undefined;
  readonly label?: string | undefined;
  readonly scope?: string | undefined;
}

const sameText = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;

export function filterIssueRows(
  issues: ReadonlyArray<IssueSummary>,
  filters: IssueRowFilters,
): ReadonlyArray<IssueSummary> {
  const { assignee, label, scope, unassigned } = filters;
  if (!assignee && !label && !scope && !unassigned) return issues;
  return issues.filter(
    (issue) =>
      (!unassigned || issue.assignees.length === 0) &&
      (!assignee || issue.assignees.some((name) => sameText(name, assignee))) &&
      (!label || issue.labels.some((entry) => sameText(entry.name, label))) &&
      (!scope || (issue.scope !== undefined && sameText(issue.scope, scope))),
  );
}

export interface IssueFacet {
  readonly value: string;
  readonly count: number;
}

export interface IssueFacets {
  readonly assignees: ReadonlyArray<IssueFacet>;
  readonly labels: ReadonlyArray<IssueFacet>;
  readonly scopes: ReadonlyArray<IssueFacet>;
}

function countInto(counts: Map<string, IssueFacet>, value: string) {
  const key = value.toLocaleLowerCase();
  const current = counts.get(key);
  counts.set(key, { value: current?.value ?? value, count: (current?.count ?? 0) + 1 });
}

function sortedFacets(counts: Map<string, IssueFacet>): ReadonlyArray<IssueFacet> {
  return [...counts.values()].toSorted(
    (left, right) => right.count - left.count || left.value.localeCompare(right.value),
  );
}

/** The assignees, labels and scopes the rows carry, most common first: the filter menus' choices. */
export function issueFacets(issues: ReadonlyArray<IssueSummary>): IssueFacets {
  const assignees = new Map<string, IssueFacet>();
  const labels = new Map<string, IssueFacet>();
  const scopes = new Map<string, IssueFacet>();
  for (const issue of issues) {
    for (const name of issue.assignees) countInto(assignees, name);
    for (const label of issue.labels) countInto(labels, label.name);
    if (issue.scope) countInto(scopes, issue.scope);
  }
  return {
    assignees: sortedFacets(assignees),
    labels: sortedFacets(labels),
    scopes: sortedFacets(scopes),
  };
}
