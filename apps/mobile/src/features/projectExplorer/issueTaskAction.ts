import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import { issueTaskLink, issueTaskNotes, issueTaskTitle } from "@ryco/client-runtime/state/issues";
import { selectLocalTasksForbidden, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import type {
  EnvironmentId,
  ExecutionEnvironmentCapabilities,
  ProjectId,
  SourceControlIssueDetail,
  WorkItemDetail,
} from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { taskIssueLinkKey } from "@ryco/shared/localTasks";
import { isChatProject } from "@ryco/shared/projectKind";

import { readEnvironmentSession } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { isCurrentMobileAnswer } from "@ryco/mobile-core/persistence/mobileQueryCache";
import { issueDetailQuery, workItemDetailQuery } from "../../rpc/projectExplorerAtoms";
import type { MobileQueryResult } from "../../rpc/useMobileQuery";
import { readEnvironmentMutationReady } from "@ryco/mobile-core/connection/environmentMutationReady";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { selectProjectByRef, useStore, type Project } from "../../state/threadsRuntime";
import { newLocalTaskId } from "../tasks/taskActions";
import { mobileLocalTaskWriter } from "../tasks/tasksRuntime";

type IssueRead<T> = Pick<MobileQueryResult<T>, "data" | "isCurrent" | "liveSession">;

export type TaskIssueSource =
  | {
      readonly kind: "repository";
      readonly number: number;
      readonly cwd: string;
      readonly read: IssueRead<SourceControlIssueDetail>;
    }
  | { readonly kind: "jira"; readonly key: string; readonly read: IssueRead<WorkItemDetail> };

export interface IssueTaskTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly source: TaskIssueSource;
}

export function canLinkIssues(
  capabilities:
    | Pick<ExecutionEnvironmentCapabilities, "localTasks" | "localTaskIssueCreation">
    | undefined,
): boolean {
  return capabilities?.localTasks === true && capabilities.localTaskIssueCreation === true;
}

export function isIssueProject(
  target: IssueTaskTarget,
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
function issueForTask(source: TaskIssueSource) {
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

export function resolveTaskIssue(source: TaskIssueSource) {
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

function detailStillCurrent({ environmentId, projectId, source }: IssueTaskTarget): boolean {
  const state =
    source.kind === "repository"
      ? issueDetailQuery.getSnapshot(
          issueDetailQuery.keyOf({ environmentId, cwd: source.cwd, number: source.number }),
        )
      : workItemDetailQuery.getSnapshot(
          workItemDetailQuery.keyOf({ environmentId, projectId, key: source.key }),
        );
  return (
    state.data === source.read.data && isCurrentMobileAnswer(state, source.read.liveSession ?? null)
  );
}

/** Recheck session, project and node access on tap and before routing a late response. */
function currentDestination(target: IssueTaskTarget): boolean {
  const { environmentId, projectId, source } = target;
  return (
    !!source.read.liveSession &&
    source.read.liveSession === readEnvironmentSession(environmentId) &&
    readEnvironmentMutationReady(environmentId) &&
    mobileNodeMethodCapability(environmentId, WS_METHODS.serverCreateLocalTask).allowed &&
    canLinkIssues(readEnvironmentServerConfig(environmentId)?.environment.capabilities) &&
    !selectLocalTasksForbidden(useLocalTasksStore.getState(), environmentId) &&
    isIssueProject(
      target,
      selectProjectByRef(useStore.getState(), scopeProjectRef(environmentId, projectId)),
    )
  );
}

/** Always let the owner resolve concurrent adds atomically. No speculative task or link write. */
export async function ensureExplorerIssueTask(target: IssueTaskTarget): Promise<string | null> {
  const { environmentId, projectId, source } = target;
  const match = resolveTaskIssue(source);
  if (
    !match ||
    !source.read.isCurrent ||
    !currentDestination(target) ||
    !detailStillCurrent(target)
  )
    throw new Error("The issue or connection changed. Refresh and try again.");
  const task = await mobileLocalTaskWriter(environmentId).create({
    taskId: newLocalTaskId(),
    projectId,
    title: issueTaskTitle(match.issue),
    notes: issueTaskNotes(match.issue),
    priority: "normal",
    dueAt: null,
    ensureIssue: match.link,
  });
  return task?.projectId === projectId && currentDestination(target) ? task.taskId : null;
}
