import { issueTaskLink, issueTaskNotes, issueTaskTitle } from "@ryco/client-runtime/state/issues";
import type { Project } from "@ryco/client-runtime/state/threads";
import type {
  ExecutionEnvironmentCapabilities,
  ProjectId,
  SourceControlIssueDetail,
  WorkItemDetail,
} from "@ryco/contracts";
import { taskIssueLinkKey } from "@ryco/shared/localTasks";
import { isChatProject } from "@ryco/shared/projectKind";

type IssueSource =
  | {
      readonly kind: "repository";
      readonly number: number;
      readonly read: { readonly data: SourceControlIssueDetail | null };
    }
  | {
      readonly kind: "jira";
      readonly key: string;
      readonly read: { readonly data: WorkItemDetail | null };
    };
export function canLinkIssues(
  capabilities:
    | Pick<ExecutionEnvironmentCapabilities, "localTasks" | "localTaskIssueCreation">
    | undefined,
): boolean {
  return capabilities?.localTasks === true && capabilities.localTaskIssueCreation === true;
}

export function isIssueProject(
  target: {
    readonly environmentId: string;
    readonly projectId: string;
    readonly source:
      | { readonly kind: "repository"; readonly cwd: string }
      | { readonly kind: "jira" };
  },
  project: Pick<Project, "id" | "environmentId" | "kind" | "cwd"> | undefined,
): boolean {
  return (
    !!project &&
    project.id === target.projectId &&
    project.environmentId === target.environmentId &&
    !isChatProject(project) &&
    (target.source.kind !== "repository" || project.cwd === target.source.cwd)
  );
}

/** Convert the explorer's two detail formats into the shared issue task rules. */
function issueForTask(source: IssueSource) {
  if (source.kind === "repository") {
    const row = source.read.data;
    if (!row || row.provider === "unknown" || row.number !== source.number) return null;
    return {
      tracker: row.provider,
      key: String(row.number),
      displayKey: `#${row.number}`,
      url: row.url,
      title: row.title,
      body: row.body,
    };
  }
  const row = source.read.data;
  if (!row || row.provider !== "jira" || row.key.toUpperCase() !== source.key) return null;
  return {
    tracker: row.provider,
    key: source.key,
    displayKey: source.key,
    url: row.url,
    title: row.title,
    body: row.description,
  };
}

export function resolveTaskIssue(source: IssueSource) {
  const issue = issueForTask(source);
  const link = issue && issueTaskLink(issue);
  // A Jira key without the matching site's URL cannot identify a task.
  if (
    !issue ||
    !link ||
    (link.kind !== "issue" && link.kind !== "workItem") ||
    !taskIssueLinkKey(link)
  )
    return null;
  return { issue, link };
}

/** The machine finds an existing task or creates one with this link atomically. */
export function issueTaskInput(
  taskId: string,
  projectId: ProjectId,
  resolved: NonNullable<ReturnType<typeof resolveTaskIssue>>,
) {
  return {
    taskId,
    projectId,
    title: issueTaskTitle(resolved.issue),
    notes: issueTaskNotes(resolved.issue),
    priority: "normal" as const,
    dueAt: null,
    ensureIssue: resolved.link,
  };
}
