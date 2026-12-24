import type { HostedHubState } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import {
  getCachedHubNodeRoster,
  reconcileHubNodeRoster,
  setCachedHubNodeRoster,
  type CachedHubNodeRecord,
} from "./nodeRoster.ts";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;

export interface HubRosterMirrorDeps {
  readonly store: {
    readonly getState: () => Pick<HostedHubState, "directoryStatus" | "nodes">;
    readonly subscribe: (listener: () => void) => () => void;
  };
  /** The controller's word that an account ended (`subscribeHostedAccountEnded`). */
  readonly subscribeAccountEnded: (listener: () => void) => () => void;
  readonly now: () => number;
  /** Two-plane isolation: what the direct plane owns is never forgotten here. */
  readonly hasDirectEnvironment: (environmentId: EnvironmentId) => boolean;
  /** Drops everything this app holds of a machine the account may no longer read. */
  readonly forgetEnvironment: (environmentId: EnvironmentId) => void;
  /**
   * The roster an earlier run stored, once `hasDirectEnvironment` can be
   * trusted. Until it resolved nothing is forgotten or saved, only noted; it is
   * asked again when it rejects. Omitted when the caller loaded both before.
   */
  readonly loadStored?: () => Promise<ReadonlyArray<CachedHubNodeRecord>>;
  /** Every reconciled listing, changed or not, before it is published. */
  readonly onReconciled?: (roster: ReadonlyArray<CachedHubNodeRecord>) => void;
  /** The roster to save; `[]` once an ended account cleared it. */
  readonly onChanged?: (roster: ReadonlyArray<CachedHubNodeRecord>) => void;
}

/**
 * Keeps the roster in step with the Hub's directory. The end of an account is a
 * privacy boundary: nothing of its machines outlives it. Session expiry
 * deliberately forgets nothing: it is the same account, and offline content
 * across a new sign-in is what the roster is for.
 */
export function installHubRosterMirror(deps: HubRosterMirrorDeps): () => void {
  let loaded = deps.loadStored === undefined;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** Machines to forget, and an ended account, from before the stored roster was read. */
  const owed = new Set<EnvironmentId>();
  let endedBeforeLoaded = false;

  const forget = (environmentId: EnvironmentId) => {
    if (!loaded) owed.add(environmentId);
    else if (!deps.hasDirectEnvironment(environmentId)) deps.forgetEnvironment(environmentId);
  };
  const publish = (roster: ReadonlyArray<CachedHubNodeRecord>) => {
    setCachedHubNodeRoster(roster);
    // Written before the stored one was read, it would replace the only list of what is stored.
    if (loaded) deps.onChanged?.(roster);
  };
  const endAccount = () => {
    if (!loaded) endedBeforeLoaded = true;
    for (const record of getCachedHubNodeRoster()) forget(record.environmentId);
    publish([]);
  };
  const reconcile = () => {
    const { directoryStatus, nodes } = deps.store.getState();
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
    if (changed) publish(roster);
    for (const environmentId of purgeEnvironmentIds) forget(environmentId);
  };

  const addStored = (stored: ReadonlyArray<CachedHubNodeRecord>) => {
    if (stopped) return;
    loaded = true;
    const current = getCachedHubNodeRoster();
    const known = new Set(current.map((record) => record.nodeId));
    const earlier = stored.filter((record) => !known.has(record.nodeId));
    // Also those a new account lists again meanwhile: what is stored of them is the ended one's.
    if (endedBeforeLoaded) for (const record of stored) owed.add(record.environmentId);
    for (const environmentId of owed) forget(environmentId);
    owed.clear();
    // Those the account no longer lists are forgotten by the next reconciliation.
    if (current.length > 0 || endedBeforeLoaded) {
      publish(endedBeforeLoaded ? current : [...current, ...earlier]);
    } else {
      setCachedHubNodeRoster(earlier);
    }
    reconcile();
  };
  const load = (delayMs: number) => {
    if (stopped || !deps.loadStored) return;
    deps.loadStored().then(addStored, (error: unknown) => {
      if (stopped) return;
      console.warn("The saved Hub machines could not be read.", error);
      retry = setTimeout(() => load(Math.min(delayMs * 4, MAX_RETRY_MS)), delayMs);
    });
  };

  const stops = [deps.subscribeAccountEnded(endAccount), deps.store.subscribe(reconcile)];
  reconcile();
  load(FIRST_RETRY_MS);
  return () => {
    stopped = true;
    if (retry !== null) clearTimeout(retry);
    for (const stop of stops) stop();
  };
}
