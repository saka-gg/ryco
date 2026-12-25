import {
  createEnvironmentActions as createPhoneEnvironmentActions,
  type EnvironmentActions,
  type EnvironmentActionsDeps as PhoneEnvironmentActionsDeps,
} from "@ryco/mobile-core/connection/environmentActions";

import { clearProjectExplorerStateForEnvironment } from "../rpc/projectExplorerAtoms";
import { clearProjectFilesStateForEnvironment } from "../rpc/projectFilesAtoms";
import { clearMobileQueryCachesForEnvironment } from "@ryco/mobile-core/persistence/mobileQueryCache";
import { clearPullRequestStateForEnvironment } from "../rpc/pullRequestAtoms";
import {
  purgeEnvironmentSnapshot,
  purgeSavedReviewCopies,
} from "../persistence/environmentSnapshotPersistence";

export type {
  AddSavedEnvironmentInput,
  EnvironmentActions,
  ResolvedPairingTarget,
} from "@ryco/mobile-core/connection/environmentActions";

export type EnvironmentActionsDeps = Pick<
  PhoneEnvironmentActionsDeps,
  "now" | "registry" | "resolvePairingTarget"
> &
  Partial<Pick<PhoneEnvironmentActionsDeps, "trustStore">>;

/**
 * The app's trust store, loaded when a node is forgotten. It carries the curve
 * and hash primitives, and these actions are bound on the launch path (the
 * connection controller Home mounts), where Metro would otherwise evaluate them
 * before the first frame. It is the same singleton the hosted runtime hydrates.
 */
const lazyMobileTrustStore: PhoneEnvironmentActionsDeps["trustStore"] = {
  forgetEnvironment: async (environmentId) =>
    (
      await import("@ryco/mobile-core/platform/e2eeTrustStore")
    ).mobileE2eeTrustStore.forgetEnvironment(environmentId),
};

/** The shared saved-environment actions bound to this app's caches and trust store. */
export function createEnvironmentActions(deps: EnvironmentActionsDeps): EnvironmentActions {
  return createPhoneEnvironmentActions({
    ...deps,
    trustStore: deps.trustStore ?? lazyMobileTrustStore,
    purgeSavedReviewCopies,
    purgeEnvironmentContent: (environmentId) => {
      purgeEnvironmentSnapshot(environmentId);
      // Keyed-query caches are not part of the threads store: the workspace
      // listings, file contents, pull requests and explorer reads this node handed us are
      // memory-only and scoped to its environment id, so forgetting the node drops
      // them here or not at all.
      clearProjectFilesStateForEnvironment(environmentId);
      clearPullRequestStateForEnvironment(environmentId);
      clearProjectExplorerStateForEnvironment(environmentId);
      // Every other screen cache (source control, automations, usage, …).
      clearMobileQueryCachesForEnvironment(environmentId);
    },
  });
}
