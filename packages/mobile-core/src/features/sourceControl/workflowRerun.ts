import type { SourceControlWorkflowRerunInput } from "@ryco/contracts";

export type WorkflowRerunTarget =
  | { readonly target: "failed-jobs" }
  | { readonly target: "job"; readonly jobId: string; readonly jobName: string };

export function buildWorkflowRerunInput(
  cwd: string,
  runId: string,
  target: WorkflowRerunTarget,
): SourceControlWorkflowRerunInput {
  return target.target === "job"
    ? { cwd, runId, target: "job", jobId: target.jobId }
    : { cwd, runId, target: "failed-jobs" };
}

export function workflowRerunNotice(target: WorkflowRerunTarget): string {
  return target.target === "job"
    ? `Re-run requested for ${target.jobName}.`
    : "Re-run requested for the failed jobs.";
}

export function workflowRerunTargetKey(target: WorkflowRerunTarget): string {
  return target.target === "job" ? `job:${target.jobId}` : "failed-jobs";
}
