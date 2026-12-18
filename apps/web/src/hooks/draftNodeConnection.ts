import type { EnvironmentId } from "@ryco/contracts";

import { readEnvironmentApi } from "../environmentApi";
import { getWsConnectionStatusForEnvironment } from "../rpc/wsConnectionState";

/**
 * Whether a node's connection is known to be failing: its last attempt closed or errored and
 * it has not connected since. A relay that keeps refusing (4401 "Relay unavailable") leaves the
 * node's API registered while it retries, so the API alone cannot say a draft would fail there.
 */
export function draftNodeConnectionFailing(environmentId: EnvironmentId): boolean {
  const status = getWsConnectionStatusForEnvironment(environmentId);
  return (
    status.phase === "disconnected" && (status.lastError !== null || status.closeCode !== null)
  );
}

/** Whether a new draft cannot be created on this node right now. */
export function draftNodeUnavailable(environmentId: EnvironmentId): boolean {
  return !readEnvironmentApi(environmentId) || draftNodeConnectionFailing(environmentId);
}
