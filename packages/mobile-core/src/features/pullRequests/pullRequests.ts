import type { KVService } from "@ryco/client-runtime/platform";
import { createReviewDraftStore } from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId } from "@ryco/contracts";

import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import { createEnvironmentApis } from "../../connection/environmentApis.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import {
  clearMobileQueryCachesForEnvironment,
  clearScreenCaches,
} from "../../persistence/mobileQueryCache.ts";
import { createSourceControlReads } from "../sourceControl/sourceControlReads.ts";
import { clearPullRequestDeviceData } from "./pullRequestDeviceData.ts";
import {
  createSharedFilesViewed,
  type PullRequestFilesViewedDeps,
} from "./pullRequestFilesViewed.ts";
import { createPullRequestReads } from "./pullRequestReads.ts";
import { createActionStates } from "./pullRequestActionStates.ts";
import { createPullRequestTabStateStore } from "./pullRequestTabState.ts";

/**
 * What the pull request screens share, one per core: the bounded reads of the
 * hosts, the reviews being written on this phone (the reader's own text, kept
 * until it is sent) and the tab's place.
 */
export function createPullRequests(deps: {
  readonly kv: KVService;
  readonly registry: PhoneConnectionRegistry;
}) {
  const { supervisor } = deps.registry.driver;
  const apis = createEnvironmentApis(supervisor);
  const connection: PullRequestFilesViewedDeps = {
    readClient: (environmentId) => supervisor.read(environmentId)?.client ?? null,
    readSession: (environmentId) =>
      supervisor.read(environmentId)?.shellSnapshotReadiness.read() ?? null,
  };
  const reads = createPullRequestReads(connection);
  const drafts = createReviewDraftStore({ storage: deps.kv });
  const tabState = createPullRequestTabStateStore(deps.kv);
  return {
    supervisor,
    apis,
    reads,
    sourceControl: createSourceControlReads({ ensureApi: apis.ensure }),
    /** Which files the reader viewed; the screens of one pull request share a reading. */
    filesViewed: createSharedFilesViewed(connection),
    drafts,
    /** What the screens of one pull request know of its changes: only one goes out at a time. */
    actionStates: createActionStates(),
    tabState,
    /**
     * From here on a machine's cached content takes its pull requests with it. A review that was
     * not sent is the reader's own text: only forgetting the machine or signing out deletes it.
     */
    start: () =>
      registerEnvironmentDevicePurge((environmentId, reason) => {
        reads.clearPullRequestCache(environmentId);
        clearScreenCaches(environmentId);
        if (reason === "clear") {
          tabState.reset();
          return;
        }
        return clearPullRequestDeviceData(drafts, tabState, environmentId);
      }),
    /** Everything read from a machine the person forgets, on screen or not. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      reads.clearPullRequestStateForEnvironment(environmentId);
      clearMobileQueryCachesForEnvironment(environmentId);
    },
  };
}

export type PullRequests = ReturnType<typeof createPullRequests>;
