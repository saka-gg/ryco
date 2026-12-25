import type { EnvironmentId } from "@ryco/contracts";
import { clearPullRequestDeviceData as clearDeviceData } from "@ryco/mobile-core/features/pullRequests/pullRequestDeviceData";

import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";
import { resetPullRequestTabState } from "./usePullRequestTabState";

/** Run with a purge of one environment's cached content (`registerEnvironmentDevicePurge`). */
export function clearPullRequestDeviceData(environmentId: EnvironmentId): Promise<void> {
  return clearDeviceData(
    usePullRequestReviewDrafts,
    { reset: resetPullRequestTabState },
    environmentId,
  );
}
