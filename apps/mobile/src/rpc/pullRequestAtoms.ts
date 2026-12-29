// The phone's pull request reads (@ryco/mobile-core), bound to this app's connections.
import { createPullRequestReads } from "@ryco/mobile-core/features/pullRequests/pullRequestReads";

import { readRpcClient, readEnvironmentSession } from "../connection/environmentApi";

export type * from "@ryco/mobile-core/features/pullRequests/pullRequestReads";
export { PullRequestNodeOfflineError } from "@ryco/mobile-core/features/pullRequests/pullRequestReads";

export const {
  pullRequestListQuery,
  requestFreshPullRequestList,
  pullRequestInvolvedQuery,
  refreshInvolvedPullRequests,
  requestFreshPullRequestDetail,
  pullRequestDetailQuery,
  pullRequestActivityQuery,
  pullRequestReadsStillCurrent,
  pullRequestDiffQuery,
  pullRequestPatchStillCurrent,
  pullRequestRepositoryPeopleQuery,
  pullRequestRepositoryLabelsQuery,
  refreshPullRequestReads,
  clearPullRequestStateForEnvironment,
  pullRequestCacheBytes,
  clearPullRequestCache,
  resetForTests: resetPullRequestAtomsForTests,
} = createPullRequestReads({
  readClient: (environmentId) => readRpcClient(environmentId),
  readSession: (environmentId) => readEnvironmentSession(environmentId),
});
