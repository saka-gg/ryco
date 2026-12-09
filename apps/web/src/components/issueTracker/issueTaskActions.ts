import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  issueTaskLink,
  issueTaskMatch,
  issueTaskNotes,
  issueTaskTitle,
  tasksLinkingIssue,
} from "@ryco/client-runtime/state/issues";
import {
  hasTaskLink,
  projectRepositoryKey,
  selectLocalTasksEnvironment,
  selectTaskView,
  useLocalTasksStore,
  type LocalTaskView,
} from "@ryco/client-runtime/state/tasks";
import {
  LOCAL_TASK_MAX_LINKS,
  type EnvironmentId,
  type IssueDetail,
  type IssueSummary,
  type LocalTask,
  type LocalTaskLink,
  type ThreadId,
} from "@ryco/contracts";

import type { Project } from "~/types";

import { toastManager } from "../ui/toast";
import { newLocalTaskId } from "../tasks/localTaskIds";
import { openTaskDraft, type OpenTaskDraft } from "../tasks/taskDraft";
import { localTaskWriterFor } from "../tasks/useLocalTasks";

/**
 * What the Issues page does with an issue, all through Tasks: an issue's
 * chats are its task's chats, and linking a chat to an issue is linking it to
 * the issue's task. The page never keeps a link of its own.
 */

function openTasksIn(environmentId: EnvironmentId): LocalTask[] {
  const environment = selectLocalTasksEnvironment(useLocalTasksStore.getState(), environmentId);
  return environment.order.flatMap((taskId) => {
    const task = environment.tasks[taskId];
    return task && task.state === "todo" ? [task] : [];
  });
}

/** The open tasks that link `issue` (a repository issue only within `project`). */
export function openTasksForIssue(
  environmentId: EnvironmentId,
  project: Project,
  issue: Pick<IssueSummary, "tracker" | "key" | "url" | "title">,
): LocalTask[] {
  const match = issueTaskMatch(issue, project.id);
  return match ? tasksLinkingIssue(openTasksIn(environmentId), match) : [];
}

/**
 * The issue's open task: the first one that links it, else a new one in
 * `project` that links it, titled with its key and carrying (for Jira and
 * Linear) its description into the first message.
 */
function ensureIssueTask(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly issue: IssueSummary | IssueDetail;
}): LocalTaskView | null {
  const { environmentId, project, issue } = input;
  const link = issueTaskLink(issue);
  if (!link) {
    toastManager.add({ type: "error", title: `${issue.displayKey} can’t be linked to a task` });
    return null;
  }
  const existing = openTasksForIssue(environmentId, project, issue)[0];
  const readView = (taskId: string) =>
    selectTaskView(useLocalTasksStore.getState(), environmentId, taskId) ?? null;
  if (existing) return readView(existing.taskId);
  const writer = localTaskWriterFor(environmentId);
  const taskId = newLocalTaskId();
  // The task shows at once (the writer reports a failed creation itself); its link goes out
  // right behind the creation.
  void writer.create({
    taskId,
    title: issueTaskTitle(issue),
    notes: "body" in issue ? issueTaskNotes(issue) : "",
    priority: "normal",
    dueAt: null,
    projectId: project.id,
  });
  writer.update(taskId, { links: [link] });
  return readView(taskId);
}

/** Starts a chat on the issue: opens its task's draft, with the issue as context. */
export async function startChatFromIssue(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly issue: IssueSummary | IssueDetail;
  readonly sourceWorktrees: boolean;
  readonly describeThread: (threadId: ThreadId) => string | null;
  readonly open: OpenTaskDraft;
}): Promise<void> {
  const task = ensureIssueTask(input);
  if (!task) return;
  await openTaskDraft({
    environmentId: input.environmentId,
    taskId: task.taskId,
    project: {
      projectRef: scopeProjectRef(input.environmentId, input.project.id),
      cwd: input.project.cwd,
      repository: projectRepositoryKey(input.project.repositoryIdentity),
    },
    sourceWorktrees: input.sourceWorktrees,
    describeThread: input.describeThread,
    open: input.open,
  });
}

function addLink(environmentId: EnvironmentId, task: LocalTaskView, link: LocalTaskLink): boolean {
  if (hasTaskLink(task.links, link)) return false;
  if (task.links.length >= LOCAL_TASK_MAX_LINKS) {
    toastManager.add({ type: "error", title: `A task holds up to ${LOCAL_TASK_MAX_LINKS} links` });
    return false;
  }
  localTaskWriterFor(environmentId).update(task.taskId, { links: [...task.links, link] });
  return true;
}

/** Links an existing chat to the issue, through the issue's task. */
export function linkChatToIssue(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly issue: IssueSummary | IssueDetail;
  readonly threadId: ThreadId;
}): void {
  const task = ensureIssueTask(input);
  if (!task) return;
  if (addLink(input.environmentId, task, { kind: "thread", threadId: input.threadId })) {
    toastManager.add({ type: "success", title: `Chat linked to ${input.issue.displayKey}` });
  }
}

/** Adds the issue to Tasks without starting anything. */
export function addIssueToTasks(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly issue: IssueSummary | IssueDetail;
}): void {
  const existing = openTasksForIssue(input.environmentId, input.project, input.issue)[0];
  if (existing) {
    toastManager.add({ type: "info", title: `${input.issue.displayKey} is already a task` });
    return;
  }
  const task = ensureIssueTask(input);
  if (task)
    toastManager.add({ type: "success", title: `${input.issue.displayKey} added to Tasks` });
}
