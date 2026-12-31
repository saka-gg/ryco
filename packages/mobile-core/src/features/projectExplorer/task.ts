import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { selectLocalTasksForbidden, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import type { SourceControlIssueDetail, WorkItemDetail } from "@ryco/contracts";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { CommandFailure } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { canLinkIssues, issueTaskInput, resolveTaskIssue } from "./issue.ts";
import { explorerText } from "./model.ts";
import type { ExplorerCheckout, ExplorerRef } from "./resource.ts";

type Detail = SourceControlIssueDetail | WorkItemDetail;

function match(ref: ExplorerRef, detail: Detail | null) {
  const id = EnvironmentId.make(ref.environmentId);
  if (
    !detail ||
    !canLinkIssues(readEnvironmentServerConfig(id)?.environment.capabilities) ||
    selectLocalTasksForbidden(useLocalTasksStore.getState(), id)
  )
    return null;
  return "number" in detail
    ? resolveTaskIssue({
        kind: "repository",
        number: detail.number,
        read: { data: detail },
      })
    : resolveTaskIssue({ kind: "jira", key: detail.key.toUpperCase(), read: { data: detail } });
}

/** The detail topic also checks the live owner and the method before offering this action. */
export function issueTaskLabel(ref: ExplorerRef, detail: Detail | null) {
  return match(ref, detail) ? explorerText()("task") : null;
}

export async function addIssueTask(
  core: PhoneCore,
  target: ExplorerCheckout,
  detail: Detail | null,
) {
  const resolved = match(target, detail);
  if (!resolved || !target.allows(WS_METHODS.serverCreateLocalTask))
    throw new CommandFailure("failed", explorerText()("stale"));
  const { environmentId, projectId } = target;
  const task = await core.tasks.runtime
    .mobileLocalTaskWriter(environmentId)
    .create(issueTaskInput(core.tasks.actions.newLocalTaskId(), projectId, resolved));
  return {
    taskId:
      task?.projectId === projectId &&
      target.allows(WS_METHODS.serverCreateLocalTask) &&
      match(target, detail)
        ? task.taskId
        : null,
  };
}
