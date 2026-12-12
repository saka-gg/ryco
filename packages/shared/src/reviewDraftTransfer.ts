import type {
  ChangeRequestActivity,
  ProjectId,
  ReviewDraftCopy,
  ReviewDraftTarget,
  SourceControlChangeRequestDetail,
} from "@ryco/contracts";

/** These providers may report a display name as the login. It cannot by
 * itself identify the owner of unpublished text or a saved patch. */
export function requiresReviewViewerId(provider: string): boolean {
  return provider === "azure-devops" || provider === "bitbucket";
}

/** Require two agreeing reads. An incomplete or anonymous review cannot be handed off. */
export function reviewTransferTarget(
  projectId: ProjectId | null,
  cwd: string | null,
  number: number | null,
  detail: SourceControlChangeRequestDetail | null,
  activity: ChangeRequestActivity | null,
): ReviewDraftTarget | null {
  if (activity?.headSha !== detail?.headSha) return null;
  return reviewDraftIdentity(projectId, cwd, number, detail, activity);
}

/** When a push has moved the head, an identified reviewer may still see
 * their own outdated comments. Transfer and submission need agreeing heads. */
export function reviewDraftIdentity(
  projectId: ProjectId | null,
  cwd: string | null,
  number: number | null,
  detail: SourceControlChangeRequestDetail | null,
  activity: ChangeRequestActivity | null,
): ReviewDraftTarget | null {
  if (
    !projectId ||
    !cwd ||
    !detail?.headSha ||
    !detail.url.trim() ||
    detail.state !== "open" ||
    !activity?.viewer?.canReview ||
    !activity.viewer.login ||
    (requiresReviewViewerId(detail.provider) && !activity.viewer.id?.trim()) ||
    detail.number !== number ||
    activity.number !== number ||
    activity.provider !== detail.provider
  )
    return null;
  return {
    projectId,
    cwd,
    number,
    url: detail.url,
    provider: detail.provider,
    viewer: activity.viewer.login,
    ...(activity.viewer.id ? { viewerId: activity.viewer.id } : {}),
    headSha: detail.headSha,
    baseSha: detail.baseSha ?? null,
    baseRefName: detail.baseRefName,
  };
}

/** The key excludes commits so a retargeted review can remove its obsolete copy. */
export function reviewTransferSlot(target: ReviewDraftTarget): string {
  return JSON.stringify([
    target.projectId,
    target.cwd,
    target.provider,
    target.url,
    target.viewerId ? [target.viewer, target.viewerId] : target.viewer,
    target.number,
  ]);
}

export function reviewTransferRevision(target: ReviewDraftTarget): string {
  return JSON.stringify([
    reviewTransferSlot(target),
    target.baseRefName,
    target.baseSha,
    target.headSha,
  ]);
}

export function validateReviewDraftCopy(
  target: ReviewDraftTarget,
  draft: ReviewDraftCopy,
): "too-large" | "stale" | "invalid" | null {
  if (
    draft.comments.length > 100 ||
    draft.summary.length > 65536 ||
    new TextEncoder().encode(JSON.stringify(draft)).byteLength > 128 * 1024
  )
    return "too-large";
  if (!draft.comments.length && !draft.summary.trim() && !draft.event) return "invalid";
  for (const comment of draft.comments) {
    if (comment.headSha !== target.headSha) return "stale";
    if (
      !comment.body.trim() ||
      !comment.path.trim() ||
      comment.path !== comment.path.trim() ||
      comment.path.length > 4096 ||
      comment.body.length > 65536
    )
      return "invalid";
    if (comment.subjectType === "line") {
      if (
        !comment.line ||
        !comment.side ||
        (comment.startLine !== undefined &&
          (comment.startLine > comment.line || !comment.startSide)) ||
        (comment.startSide !== undefined && comment.startLine === undefined)
      )
        return "invalid";
    } else if (
      comment.line !== undefined ||
      comment.side !== undefined ||
      comment.startLine !== undefined ||
      comment.startSide !== undefined
    )
      return "invalid";
  }
  return null;
}
