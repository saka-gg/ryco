import { hostedHubStore, subscribeHostedAccountEnded } from "@ryco/client-runtime/authorization";
import type { KVService } from "@ryco/client-runtime/platform";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "@ryco/mobile-core/hostedHub/nodeRoster";
import { installHubSelectionPersistence } from "@ryco/mobile-core/hostedHub/selectionPersistence";
import { evictCachedEnvironmentState } from "@ryco/mobile-core/persistence/cachedEnvironmentState";
import { purgeEnvironmentDeviceData } from "@ryco/mobile-core/persistence/environmentDevicePurge";
import {
  createSnapshotPersistenceRuntime as createSharedSnapshotPersistenceRuntime,
  type SnapshotPersistenceDeps,
  type SnapshotPersistenceRuntime,
} from "@ryco/mobile-core/persistence/environmentSnapshotPersistence";
import { setSavedQueryStore } from "@ryco/mobile-core/persistence/savedQueries";
import {
  createSavedQueryStore,
  savedQueryBytes,
  type SavedQueryStoreHandle,
} from "@ryco/mobile-core/persistence/savedQueryStore";
import {
  forgetEnvironmentSavedThreadBodies,
  installSavedThreadBodyLoader,
  replaceSavedThreadBodyKeys,
} from "@ryco/mobile-core/persistence/savedThreadBodies";
import {
  hydrateSavedServerConfigs,
  installServerConfigSaving,
} from "@ryco/mobile-core/persistence/serverConfigPersistence";
import type { ThreadContentCacheSetting } from "@ryco/mobile-core/persistence/threadContentSetting";

import { purgeTaskCache } from "../features/tasks/taskCacheKeys";
import {
  isPreferencesHydrated,
  isThreadContentCacheEnabled,
  isThreadContentTurnedOff,
  subscribePreferences,
  whenPreferencesHydrated,
} from "../state/preferencesStore";
import { useStore } from "../state/threadsRuntime";
import {
  createOfflineReviewStore,
  installOfflineReviewStore,
  mayReadSavedReview,
  offlineReviewStore,
  savedReviewAuthority,
} from "./offlineReviews";
import { createSnapshotDb, type SnapshotDb } from "./snapshotDb";

/**
 * This app's one snapshot cache: the shared logic
 * (`@ryco/mobile-core/persistence/environmentSnapshotPersistence`) over the
 * app's database, stores, preferences, saved tasks and offline reviews.
 */
export {
  SNAPSHOT_BUSY_MAX_WAIT_MS,
  SNAPSHOT_WRITE_DEBOUNCE_MS,
  SNAPSHOT_WRITE_MAX_WAIT_MS,
} from "@ryco/mobile-core/persistence/environmentSnapshotPersistence";
export type { ThreadContentCacheSetting };

export const createSnapshotPersistenceRuntime = (
  deps: Omit<SnapshotPersistenceDeps, "purgeTasks" | "mayReadReviews">,
): SnapshotPersistenceRuntime =>
  createSharedSnapshotPersistenceRuntime({
    ...deps,
    purgeTasks: purgeTaskCache,
    mayReadReviews: mayReadSavedReview,
  });

const warn = (message: string) => (error: unknown) => {
  console.warn(`[snapshot-cache] ${message}`, error);
};

let sharedDb: SnapshotDb | null = null;
let activeRuntime: SnapshotPersistenceRuntime | null = null;
let uninstallSelectionPersistence: (() => void) | null = null;
let activeSavedQueryStore: SavedQueryStoreHandle | null = null;
let uninstallSavedQueryFlush: (() => void) | null = null;
let uninstallServerConfigSaving: (() => void) | null = null;

function getSharedSnapshotDb(): SnapshotDb {
  return (sharedDb ??= createSnapshotDb());
}

/**
 * Projection writes that landed before the runtime existed. The direct plane
 * can deliver its first live snapshot while the persistence module is still
 * being initialized; those marks are replayed instead of dropped, so the
 * snapshot is captured without waiting for the environment's next change.
 */
const dirtyBeforeInitialization = new Set<EnvironmentId>();

/** The sink's projection-changed seam; buffered until the runtime is initialized. */
export function markEnvironmentSnapshotDirty(environmentId: EnvironmentId): void {
  if (activeRuntime) activeRuntime.markDirty(environmentId);
  else dirtyBeforeInitialization.add(environmentId);
}

/** Forget an environment's cached snapshot (environment removal path). */
export function purgeEnvironmentSnapshot(environmentId: EnvironmentId): void {
  const runtime = activeRuntime;
  if (runtime) {
    void runtime.purgeEnvironment(environmentId).catch(warn("could not purge snapshot"));
    return;
  }
  void purgeTaskCache(environmentId).catch(warn("could not purge saved tasks"));
  forgetEnvironmentSavedThreadBodies(environmentId);
  void getSharedSnapshotDb()
    .removeEnvironment(environmentId)
    .catch(warn("could not purge snapshot"));
  void purgeEnvironmentDeviceData(environmentId);
}

/** Re-pairing replaces a credential even when the catalog keeps the same machine id. */
export function purgeSavedReviewCopies(environmentId: EnvironmentId): void {
  void offlineReviewStore()
    ?.purgeMachine(environmentId)
    .catch(warn("could not purge saved reviews"));
}

/** The device setting as persistence reads it: off until the preferences have loaded. */
function createPreferencesContentCache(): ThreadContentCacheSetting {
  return {
    isEnabled: () => isPreferencesHydrated() && isThreadContentCacheEnabled(),
    isTurnedOff: () => isPreferencesHydrated() && isThreadContentTurnedOff(),
    ready: whenPreferencesHydrated(),
    subscribe: subscribePreferences,
  };
}

/**
 * One-time cold-start initialization: hydrate the roster and every cached
 * environment's thread list into the threads store, then install
 * the roster mirror and the Hub selection persistence. The caller must have
 * awaited saved-environment catalog hydration first, or the orphan check
 * would misread direct environments as unknown.
 */
export async function initializeMobileSnapshotPersistence(deps: {
  readonly kv: Pick<KVService, "getItem" | "setItem" | "removeItem">;
  readonly hasDirectEnvironment: (environmentId: EnvironmentId) => boolean;
  readonly reviewAccess?: {
    readonly hubOrigin: () => string | null;
    readonly paired: (
      environmentId: EnvironmentId,
    ) => Parameters<typeof savedReviewAuthority>[0]["paired"];
    readonly subscribe: (onChange: () => void) => () => void;
  };
  readonly isEnvironmentSwitchedOff?: (environmentId: EnvironmentId) => boolean;
  readonly subscribeBackground?: (listener: () => void) => () => void;
  readonly readThreadSequence?: (environmentId: EnvironmentId, threadId: ThreadId) => number | null;
}): Promise<void> {
  if (activeRuntime) return;
  // Loading the saved setting overlaps the SQLite open and decode below.
  const contentCache = createPreferencesContentCache();
  // Selection persistence needs only its own KV record, not the snapshot cache:
  // installed first, its read overlaps the SQLite open and decode, and the
  // restore can act the moment the directory is authoritative.
  uninstallSelectionPersistence = installHubSelectionPersistence({
    kv: deps.kv,
    store: hostedHubStore,
  });
  const savedReviews = createOfflineReviewStore({
    db: getSharedSnapshotDb(),
    setting: contentCache,
    now: () => Date.now(),
    readAuthority: (environmentId) => {
      if (!deps.reviewAccess) return null;
      const state = hostedHubStore.getState();
      const paired = deps.reviewAccess.paired(environmentId as EnvironmentId);
      const node = state.nodes.find((row) => row.environmentId === environmentId);
      const cached = getCachedHubNodeRoster().find((row) => row.environmentId === environmentId);
      const accountId =
        state.accountStatus === "authenticated" || state.accountStatus === "unavailable"
          ? (state.account?.id ?? null)
          : null;
      return savedReviewAuthority({
        paired,
        accountId,
        hubOrigin: accountId ? deps.reviewAccess.hubOrigin() : null,
        node:
          node ??
          (cached && state.directoryStatus !== "ready" ? { ...cached, id: cached.nodeId } : null),
      });
    },
    subscribeAuthority: (onChange) => {
      const stopHosted = hostedHubStore.subscribe(onChange);
      const stopRoster = subscribeCachedHubNodeRoster(onChange);
      const stopPairing = deps.reviewAccess?.subscribe(onChange);
      return () => {
        stopHosted();
        stopRoster();
        stopPairing?.();
      };
    },
  });
  installOfflineReviewStore(savedReviews);
  const runtime = createSnapshotPersistenceRuntime({
    db: getSharedSnapshotDb(),
    store: useStore,
    now: () => Date.now(),
    hasDirectEnvironment: deps.hasDirectEnvironment,
    purgeOfflineReviews: savedReviews.purgeMachine,
    ...(deps.isEnvironmentSwitchedOff
      ? { isEnvironmentSwitchedOff: deps.isEnvironmentSwitchedOff }
      : {}),
    contentCache,
    ...(deps.subscribeBackground ? { subscribeBackground: deps.subscribeBackground } : {}),
    ...(deps.readThreadSequence ? { readThreadSequence: deps.readThreadSequence } : {}),
  });
  activeRuntime = runtime;
  const savedQueryStore = createSavedQueryStore({
    db: getSharedSnapshotDb(),
    isEnabled: contentCache.isEnabled,
    onEvictions: savedReviews.forgetEvictions,
    ...(contentCache.ready ? { ready: contentCache.ready } : {}),
    now: () => Date.now(),
  });
  activeSavedQueryStore = savedQueryStore;
  // Answers waiting to be written go before the OS may suspend the app.
  uninstallSavedQueryFlush = deps.subscribeBackground?.(() => void savedQueryStore.flush()) ?? null;
  setSavedQueryStore(savedQueryStore);
  for (const environmentId of dirtyBeforeInitialization) runtime.markDirty(environmentId);
  dirtyBeforeInitialization.clear();
  // A thread opened (or about to be) shows its saved body; requests made
  // before this point wait for it. Installed right before the launch read
  // starts, which is what a read waits on.
  installSavedThreadBodyLoader((environmentId, threadId) =>
    runtime.loadThreadBody(environmentId, threadId),
  );
  await runtime.hydrate();
  // Every environment the cache could show gets its saved config (pickers,
  // provider status, settings) without waiting for its node; not awaited.
  void hydrateSavedServerConfigs(
    savedQueryStore,
    Object.keys(useStore.getState().environmentStateById) as EnvironmentId[],
  ).catch(warn("could not hydrate saved server configs"));
  uninstallServerConfigSaving = installServerConfigSaving(savedQueryStore);
  runtime.installHostedRosterMirror(hostedHubStore, subscribeHostedAccountEnded);
}

export function resetMobileSnapshotPersistenceForTests(): void {
  installOfflineReviewStore(null);
  setSavedQueryStore(null);
  activeSavedQueryStore?.dispose();
  activeSavedQueryStore = null;
  uninstallSavedQueryFlush?.();
  uninstallSavedQueryFlush = null;
  uninstallServerConfigSaving?.();
  uninstallServerConfigSaving = null;
  activeRuntime?.dispose();
  activeRuntime = null;
  installSavedThreadBodyLoader(null);
  replaceSavedThreadBodyKeys([]);
  dirtyBeforeInitialization.clear();
  sharedDb = null;
  uninstallSelectionPersistence?.();
  uninstallSelectionPersistence = null;
}

/** Bytes of one environment's saved screen answers (Settings' device cache sizes). */
export function savedScreenAnswerBytes(environmentId: EnvironmentId): Promise<number> {
  return savedQueryBytes(getSharedSnapshotDb(), environmentId);
}

/**
 * Storage settings reports stored payload bytes (not SQLite allocation or free
 * disk space) and the counts kept beside each machine's rows: no row is read.
 */
export async function listEnvironmentCacheStorage() {
  const stats = await getSharedSnapshotDb().listEnvironmentCacheStats();
  return stats.map((stat) => ({
    environmentId: stat.environmentId,
    payloadBytes: stat.bytes,
    threads: stat.threadCount,
    projects: stat.projectCount,
  }));
}

/**
 * The thread window's sequence saved with a thread's body, or null. Kept for
 * a resume from the saved copy; not used for one yet, since a saved body is a
 * trimmed display copy, not the complete window (`readRestoredThreadSequence`).
 */
export function readSavedThreadSequence(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<number | null> {
  return getSharedSnapshotDb().loadThreadBodySequence(environmentId, threadId);
}

export async function clearEnvironmentSnapshotCache(environmentId: EnvironmentId): Promise<void> {
  if (activeRuntime) await activeRuntime.purgeEnvironment(environmentId);
  else {
    forgetEnvironmentSavedThreadBodies(environmentId);
    await Promise.all([
      purgeTaskCache(environmentId),
      getSharedSnapshotDb().removeEnvironment(environmentId),
      purgeEnvironmentDeviceData(environmentId),
    ]);
  }
  evictCachedEnvironmentState(environmentId);
}
