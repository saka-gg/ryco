import {
  buildReviewGuide,
  sameGuideRevision,
  type GuideRevision,
  type GuideStop,
  type ReviewGuideSnapshot,
} from "@ryco/client-runtime/state/pull-request-review";

import {
  firstVisibleDiffChange,
  type PullRequestPatchFile,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";
import { pullRequestDiffRowAnchor } from "@ryco/mobile-core/features/pullRequests/model/pullRequestFileReviewModel";
import {
  reviewParamsForDetail,
  reviewPositionBlock,
  type ReviewRouteParams,
} from "@ryco/mobile-core/features/pullRequests/model/reviewPositionModel";
import type { PullRequestData, PullRequestDiffData } from "./usePullRequestData";

type Patch = ReadonlyArray<PullRequestPatchFile>;

/**
 * An ordinary unpinned PR can show a saved read. A guide instead opens pinned
 * file routes and must pass their revision and commit checks before offering one.
 */
export function currentGuideRevision(input: {
  readonly number: number;
  readonly detail: Pick<
    PullRequestData["detail"],
    "error" | "data" | "savedAt" | "fromCurrentSession" | "isCurrent" | "isFetching"
  >;
  readonly commit: string | undefined;
  readonly commitDiffs: boolean;
  readonly diff: Pick<PullRequestDiffData, "current" | "status" | "error">;
}): GuideRevision | null {
  const { detail, number, commit, commitDiffs, diff } = input;
  if (
    !detail.isCurrent ||
    detail.isFetching ||
    !detail.data?.headSha ||
    !diff.current ||
    diff.status !== "ready" ||
    diff.error !== null
  )
    return null;
  const params = { ...reviewParamsForDetail(detail.data), commit, tab: "files" };
  if (reviewPositionBlock({ detail, params, number, fileRoute: true, commitDiffs })) return null;
  return {
    head: detail.data.headSha,
    target: detail.data.baseRefName ?? null,
    base: detail.data.baseSha ?? null,
    commit: commit ?? null,
  };
}

export interface NativeReviewGuide extends ReviewGuideSnapshot {
  /** The reader splits once per patch. Weak membership detects replacements
   * even when line counts match, without keeping any old text alive. */
  readonly source: WeakSet<Patch>;
}

export function buildNativeReviewGuide(revision: GuideRevision, files: Patch): NativeReviewGuide {
  const guide = buildReviewGuide(revision, files, (file) => {
    const row = firstVisibleDiffChange(file);
    return row && pullRequestDiffRowAnchor(row);
  });
  return { ...guide, source: new WeakSet([files]) };
}

export function nativeGuideMatches(
  guide: NativeReviewGuide,
  revision: GuideRevision,
  files: Patch,
): boolean {
  return guide.source.has(files) && sameGuideRevision(guide.revision, revision);
}

/** A file without a visible change (e.g. a binary or rename) opens at the top. */
export function guideAnchorParams(stop: GuideStop): ReviewRouteParams {
  return stop.line !== undefined && stop.side !== undefined
    ? { line: String(stop.line), side: stop.side }
    : {};
}
