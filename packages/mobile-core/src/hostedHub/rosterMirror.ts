import type { HostedHubState } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import {
  getCachedHubNodeRoster,
  reconcileHubNodeRoster,
  setCachedHubNodeRoster,
  type CachedHubNodeRecord,
} from "./nodeRoster.ts";

export interface HubRosterMirrorDeps {
  readonly store: {
    readonly getState: () => Pick<HostedHubState, "accountStatus" | "directoryStatus" | "nodes">;
    readonly subscribe: (listener: () => void) => () => void;
  };
  readonly now: () => number;
  /** Two-plane isolation: what the direct plane owns is never forgotten here. */
  readonly hasDirectEnvironment: (environmentId: EnvironmentId) => boolean;
  /** Drops everything this app holds of a machine the account may no longer read. */
  readonly forgetEnvironment: (environmentId: EnvironmentId) => void;
  /** Every reconciled listing, changed or not, before it is published. */
  readonly onReconciled?: (roster: ReadonlyArray<CachedHubNodeRecord>) => void;
  /** The roster changed and is published; `[]` once an ended account cleared it. */
  readonly onChanged?: (roster: ReadonlyArray<CachedHubNodeRecord>) => void;
}

/**
 * Keeps the roster in step with the Hub's directory. An explicit sign-out is a
 * privacy boundary: nothing of the account's machines outlives it. Session
 * expiry deliberately forgets nothing: it is the same account, and offline
 * content across a new sign-in is what the roster is for.
 */
export function installHubRosterMirror(deps: HubRosterMirrorDeps): () => void {
  let previousAccountStatus = deps.store.getState().accountStatus;
  // A sign-in that failed or was cancelled ends signed out too, and is no sign-out: after an expired
  // session the machines are still the account's. A sign-out counts from its start, because the
  // session may read as expired while it is under way.
  let signingOut = false;
  const forget = (environmentId: EnvironmentId) => {
    if (!deps.hasDirectEnvironment(environmentId)) deps.forgetEnvironment(environmentId);
  };
  const reconcile = () => {
    const { accountStatus, directoryStatus, nodes } = deps.store.getState();
    if (accountStatus === "signing-out") signingOut = true;
    if (accountStatus === "authenticated") signingOut = false;
    const signedOut =
      accountStatus === "signed-out" && (signingOut || previousAccountStatus === "authenticated");
    previousAccountStatus = accountStatus;
    if (signedOut) {
      signingOut = false;
      for (const record of getCachedHubNodeRoster()) forget(record.environmentId);
      setCachedHubNodeRoster([]);
      deps.onChanged?.([]);
      return;
    }
    // Only a ready directory is authoritative; reconciling against the
    // transient empty list of bootstrap or sign-out teardown would read as
    // every node having been removed.
    if (directoryStatus !== "ready") return;
    const { roster, purgeEnvironmentIds, changed } = reconcileHubNodeRoster(
      getCachedHubNodeRoster(),
      nodes,
      deps.now(),
    );
    deps.onReconciled?.(roster);
    if (changed) {
      setCachedHubNodeRoster(roster);
      deps.onChanged?.(roster);
    }
    for (const environmentId of purgeEnvironmentIds) forget(environmentId);
  };
  const stop = deps.store.subscribe(reconcile);
  reconcile();
  return stop;
}
