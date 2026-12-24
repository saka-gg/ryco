import { forgetEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import { hubPlane } from "../platform/hubHost.ts";

/** Demote one disconnected hosted environment without touching another plane. */
export function demoteMobileHostedEnvironmentState(environmentId: EnvironmentId): void {
  useStore.getState().demoteEnvironmentStateToCachedSnapshot(environmentId, Date.now());
  hubPlane().clearCheckpointDiffs();
  // The released node's config no longer speaks for it: what it reported stays
  // as the last known answer, and a newer cached snapshot's rule now applies.
  forgetEnvironmentServerConfig(environmentId);
}
