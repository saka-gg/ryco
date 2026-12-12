import {
  buildReviewGuide as buildGuide,
  sameGuideRevision,
  type GuideAnchor,
  type GuideRevision,
  type ReviewGuideSnapshot as Guide,
} from "@ryco/client-runtime/state/pull-request-review";
import { firstChangedRow } from "../../../lib/diffReviewNavigation";
import type { PullRequestDiffFile } from "./usePullRequestDiffFiles";

export interface ReviewGuideSnapshot extends Guide {
  readonly keys: ReadonlyArray<string>;
}

function firstLocation(file: PullRequestDiffFile): GuideAnchor | null {
  for (const hunk of file.fileDiff.hunks) {
    const row = firstChangedRow(hunk);
    if (row && row.line > 0)
      return { line: row.line, side: row.side === "deletions" ? "left" : "right" };
  }
  return null;
}

export function buildReviewGuide(
  revision: GuideRevision,
  files: ReadonlyArray<PullRequestDiffFile>,
): ReviewGuideSnapshot {
  return {
    ...buildGuide(revision, files, firstLocation),
    keys: files.map((file) => file.renderKey),
  };
}

export function reviewGuideMatches(
  snapshot: ReviewGuideSnapshot,
  revision: GuideRevision,
  files: ReadonlyArray<PullRequestDiffFile>,
): boolean {
  return (
    sameGuideRevision(snapshot.revision, revision) &&
    snapshot.keys.length === files.length &&
    snapshot.keys.every((key, index) => files[index]?.renderKey === key)
  );
}
