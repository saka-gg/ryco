import {
  runDirectWorkspaceAction,
  type WorkspaceDirectAction,
  type WorkspaceLifecycleApi,
} from "@ryco/client-runtime/projectSettings/workspaceActions";
import {
  WORKSPACE_REVIEW_APPLY_FAILED,
  WORKSPACE_REVIEW_UNSUPPORTED,
  workspaceReviewApplyError,
  workspaceReviewErrorMessage,
  workspaceReviewResultFailure,
  type WorkspaceReviewFailure,
} from "@ryco/client-runtime/projectSettings/workspaceReview";
import { workspaceActionRequest } from "@ryco/client-runtime/state/lifecycle";
import type { WorkspaceLifecyclePreview, WorktreeId } from "@ryco/contracts";

/** Archive and restore also apply the machine's preview. Check access again between calls. */
export async function changeWorkspace(
  lifecycle: WorkspaceLifecycleApi,
  target: { readonly worktreeId: WorktreeId; readonly action: WorkspaceDirectAction },
  check?: () => void,
): Promise<void> {
  const outcome = await runDirectWorkspaceAction(
    {
      previewWorkspace: lifecycle.previewWorkspace,
      applyWorkspace: (request) => {
        check?.();
        return lifecycle.applyWorkspace(request);
      },
    },
    target,
  );
  if (outcome.kind === "blocked") throw new Error(outcome.blockers.join("\n"));
  if (outcome.result.outcome !== "completed") throw new Error(outcome.result.message);
}

export function previewWorkspaceDelete(
  lifecycle: WorkspaceLifecycleApi,
  worktreeId: WorktreeId,
  deleteConversations: boolean,
) {
  return lifecycle.previewWorkspace({
    worktreeId,
    ...workspaceActionRequest("delete-workspace", { deleteConversations }),
  });
}

/** Never rebuild the request from current UI settings. Only the reviewed fingerprint applies. */
export async function applyReviewedDelete(
  lifecycle: WorkspaceLifecycleApi | undefined,
  preview: WorkspaceLifecyclePreview,
  fallback = WORKSPACE_REVIEW_APPLY_FAILED,
): Promise<WorkspaceReviewFailure | null> {
  if (!lifecycle) {
    return workspaceReviewApplyError("delete-workspace", WORKSPACE_REVIEW_UNSUPPORTED);
  }
  try {
    const result = await lifecycle.applyWorkspace({
      ...preview.request,
      expectedFingerprint: preview.fingerprint,
    });
    return workspaceReviewResultFailure("delete-workspace", result);
  } catch (error) {
    return workspaceReviewApplyError(
      "delete-workspace",
      workspaceReviewErrorMessage(error, fallback),
    );
  }
}
