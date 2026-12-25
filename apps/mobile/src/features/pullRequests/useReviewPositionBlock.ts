import { useEffect, useState } from "react";

import type { PullRequestData } from "./usePullRequestData";
import {
  reviewPositionBlock,
  type ReviewPositionBlock,
  type ReviewRouteParams,
} from "@ryco/mobile-core/features/pullRequests/model/reviewPositionModel";

/** Entering a linked position must revalidate even a warm in-memory detail.
 * The screen's watch is mounted first, so cold opens join that read. */
export function useReviewPositionBlock(input: {
  readonly environmentId: string | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly params: ReviewRouteParams;
  readonly fileRoute: boolean;
  readonly pullRequest: PullRequestData;
}): ReviewPositionBlock | null {
  const { params, environmentId, cwd, number, pullRequest, fileRoute } = input;
  const verdict = reviewPositionBlock({
    params,
    number,
    fileRoute,
    detail: pullRequest.detail,
    commitDiffs: pullRequest.capabilities.commitDiffs,
  });
  const key =
    params.reviewHead && verdict !== "invalid" && environmentId && cwd && number
      ? JSON.stringify([
          environmentId,
          cwd,
          number,
          params.reviewHead,
          params.reviewBase,
          params.reviewTarget,
        ])
      : null;
  const [checked, setChecked] = useState<string | null>(null);
  if (!key && checked !== null) setChecked(null);
  const refetch = pullRequest.detail.refetch;
  const activityEnabled = pullRequest.capabilities.activity;
  const refreshViewer = pullRequest.activity.refetch;
  // A warm detail may still match the link after the host account changed.
  // Recheck the viewer independently. Hosts without activity can still show
  // a verified patch, but never enable actions using an earlier viewer.
  useEffect(() => {
    if (key && activityEnabled) void refreshViewer();
  }, [key, activityEnabled, refreshViewer]);
  useEffect(() => {
    if (!key) return;
    let active = true;
    // The query always settles with data or a visible error. The verdict
    // below still checks connection provenance, number and both revisions.
    void refetch().then(() => {
      if (active) setChecked(key);
    });
    return () => {
      active = false;
    };
  }, [key, refetch]);
  if (params.reviewHead && (!environmentId || !cwd || !number)) return "unverified";
  return key && key !== checked ? "checking" : verdict;
}
