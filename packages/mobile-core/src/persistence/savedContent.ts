import {
  clearProjectIconCache,
  isSavedEnvironmentSwitchedOff,
  projectIconCacheBytes,
  type createSavedEnvironmentCatalog,
} from "@ryco/client-runtime/connection";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import { useStore } from "@ryco/client-runtime/state/threads";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import { createCell } from "../bridge/source.ts";
import { createHubRosterStorage } from "../hostedHub/rosterStorage.ts";
import type { PreferencesStore } from "../preferences/preferences.ts";
import { evictCachedEnvironmentState } from "./cachedEnvironmentState.ts";
import {
  purgeEnvironmentDeviceData,
  type EnvironmentPurgeReason,
} from "./environmentDevicePurge.ts";
import {
  createSnapshotPersistenceRuntime,
  type SnapshotPersistenceRuntime,
} from "./environmentSnapshotPersistence.ts";
import {
  createOfflineReviewStore,
  installOfflineReviewStore,
  mayReadSavedReview,
  OFFLINE_REVIEW_KEY_PREFIX,
  offlineReviewStore,
} from "./offlineReviews.ts";
import { createReviewAuthority, type ReviewAccess } from "./savedReviewAccess.ts";
import { setSavedQueryStore } from "./savedQueries.ts";
import { createSavedQueryStore } from "./savedQueryStore.ts";
import { hydrateSavedServerConfigs, installServerConfigSaving } from "./serverConfigPersistence.ts";
import type { SnapshotDb } from "./snapshotDb.ts";

/** How long Chats puts off its empty state while the saved lists load. */
const LAUNCH_DEADLINE_MS = 1_500;

export interface SavedContentUsage {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** On disk. */
  readonly snapshotBytes: number;
  /** In memory. */
  readonly imageBytes: number;
  readonly threads: number;
  readonly projects: number;
  /** The changes of pull requests kept for offline. */
  readonly pullRequests: number;
  readonly totalBytes: number;
}

/**
 * What the machines answered and this device keeps for the next start, one per core: each machine's
 * projects and chats (`environmentSnapshotPersistence.ts`), its configuration, and answers of the
 * screens. All of it is for showing. Only a machine's live list, once accepted, allows a change.
 */
export function createSavedContent(deps: {
  readonly db: SnapshotDb;
  readonly catalog: Pick<
    ReturnType<typeof createSavedEnvironmentCatalog>,
    "get" | "requireStoredRecords"
  >;
  readonly preferences: PreferencesStore;
  readonly appLifecycle: AppLifecycleService;
  readonly reviewAccess: ReviewAccess;
  /** What else the first screen is drawn from: it would jump if that came later. */
  readonly firstScreen: () => ReadonlyArray<Promise<unknown>>;
}) {
  const { catalog, db, preferences, appLifecycle, firstScreen, reviewAccess } = deps;
  const isEnabled = () =>
    preferences.isPreferencesHydrated() && preferences.isThreadContentCacheEnabled();
  const warn = (what: string) => (error: unknown) =>
    console.warn(`The saved answers could not be ${what}.`, error);
  let snapshots: SnapshotPersistenceRuntime | null = null;
  /** Whether the saved lists are in the stores, or are no longer waited for. */
  const launched = createCell(false);

  const purge = async (
    environmentId: EnvironmentId,
    reason: EnvironmentPurgeReason = "forget",
  ): Promise<void> => {
    if (snapshots !== null) return await snapshots.purgeEnvironment(environmentId, reason);
    await Promise.all([
      db.removeEnvironment(environmentId),
      purgeEnvironmentDeviceData(environmentId, reason),
    ]);
  };

  return {
    /** Only the empty state waits for this. The workspace and any rows can appear sooner. */
    launched: { read: launched.read, subscribe: launched.subscribe },
    /** A machine's list changed: it is saved shortly after. */
    markChanged: (environmentId: EnvironmentId) => snapshots?.markDirty(environmentId),
    start: (): (() => void) => {
      const onBackground = (listener: () => void) =>
        appLifecycle.subscribe((event) => {
          if (event === "background") listener();
        });
      const ready = preferences.whenPreferencesHydrated();
      const now = () => Date.now();
      const reviews = createOfflineReviewStore({
        db,
        now,
        setting: {
          isEnabled,
          isTurnedOff: () =>
            preferences.isPreferencesHydrated() && preferences.isThreadContentTurnedOff(),
          ready,
          subscribe: preferences.subscribePreferences,
        },
        ...createReviewAuthority(reviewAccess),
      });
      installOfflineReviewStore(reviews);
      const answers = createSavedQueryStore({
        db,
        isEnabled,
        ready,
        now,
        onEvictions: reviews.forgetEvictions,
      });
      setSavedQueryStore(answers);
      const roster = createHubRosterStorage({ db, now });
      const runtime = createSnapshotPersistenceRuntime({
        db,
        store: useStore,
        now,
        hasDirectEnvironment: (environmentId) => catalog.get(environmentId) !== null,
        isEnvironmentSwitchedOff: (environmentId) => {
          const record = catalog.get(environmentId);
          return record !== null && isSavedEnvironmentSwitchedOff(record);
        },
        // `phoneHub.ts` keeps the roster that is shown.
        loadStoredRoster: roster.load,
        purgeOfflineReviews: reviews.purgeMachine,
        mayReadReviews: mayReadSavedReview,
        // This app saves no message text. What an earlier app left goes once the person says so.
        contentCache: {
          isEnabled: () => false,
          isTurnedOff: preferences.isThreadContentTurnedOff,
          ready: preferences.whenPreferencesHydrated(),
          subscribe: preferences.subscribePreferences,
        },
        subscribeBackground: onBackground,
      });
      snapshots = runtime;
      let stopped = false;
      const deadline = setTimeout(() => launched.write(true), LAUNCH_DEADLINE_MS);
      const readLists = async () => {
        // The database opens meanwhile.
        const opened = db.listEnvironmentCacheStats().catch(() => undefined);
        // A registry that could not be read names no machine, and rows without one are removed.
        await catalog.requireStoredRecords();
        await opened;
        if (stopped) return;
        await runtime.hydrate();
        await hydrateSavedServerConfigs(
          answers,
          Object.keys(useStore.getState().environmentStateById).map((id) => EnvironmentId.make(id)),
        );
      };
      void Promise.all([readLists(), ...firstScreen()])
        .catch(warn("read"))
        .finally(() => {
          clearTimeout(deadline);
          if (!stopped) launched.write(true);
        });
      const stops = [
        // Before the system may suspend the app.
        onBackground(() => void answers.flush()),
        installServerConfigSaving(answers),
      ];
      return () => {
        stopped = true;
        clearTimeout(deadline);
        for (const stop of stops) stop();
        snapshots = null;
        runtime.dispose();
        roster.dispose();
        installOfflineReviewStore(null);
        setSavedQueryStore(null);
        answers.dispose();
      };
    },
    /** What this phone may do on the machine, also before it answered; undefined when unknown. */
    roleOf: (environmentId: EnvironmentId) => reviewAccess.paired(environmentId)?.role ?? undefined,
    /**
     * What each machine takes up on this device, the largest first. `machines` names the ones the
     * app lists; one that only left data here is "Cached device".
     */
    usage: async (
      machines: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
    ): Promise<ReadonlyArray<SavedContentUsage>> => {
      const stats = await db.listEnvironmentCacheStats();
      const reviews = await db.listSavedQueryStats(OFFLINE_REVIEW_KEY_PREFIX);
      const labels = new Map<string, string>(
        machines.map(({ environmentId, label }) => [environmentId, label]),
      );
      for (const { environmentId } of stats) {
        if (!labels.has(environmentId)) labels.set(environmentId, "Cached device");
      }
      const usage = await Promise.all(
        [...labels].map(async ([id, label]) => {
          const environmentId = EnvironmentId.make(id);
          const saved = stats.find((stat) => stat.environmentId === id);
          const snapshotBytes = (saved?.bytes ?? 0) + (await db.savedQueryBytes(id));
          const imageBytes = projectIconCacheBytes(environmentId);
          return {
            environmentId,
            label,
            snapshotBytes,
            imageBytes,
            threads: saved?.threadCount ?? 0,
            projects: saved?.projectCount ?? 0,
            // Also those nobody can read before the account or the machine has answered.
            pullRequests: reviews.filter((entry) => entry.environmentId === id).length,
            totalBytes: snapshotBytes + imageBytes,
          };
        }),
      );
      return usage.toSorted(
        (left, right) =>
          right.totalBytes - left.totalBytes || left.label.localeCompare(right.label),
      );
    },
    /** Only what the machine can send again: no draft or unsent review, no queued message, no
     * credential. */
    clearEnvironment: async (environmentId: EnvironmentId): Promise<void> => {
      await purge(environmentId, "clear");
      clearProjectIconCache(environmentId);
      evictCachedEnvironmentState(environmentId);
    },
    /** The changes of pull requests kept from a machine that is paired again. */
    forgetReviews: (environmentId: EnvironmentId) => {
      void offlineReviewStore()?.purgeMachine(environmentId).catch(warn("removed"));
    },
    /** Everything kept from a machine the person forgets. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      void purge(environmentId).catch(warn("removed"));
    },
  };
}

export type SavedContent = ReturnType<typeof createSavedContent>;
