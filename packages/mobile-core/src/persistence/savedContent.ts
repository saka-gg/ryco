import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import { clearProjectIconCache, projectIconCacheBytes } from "@ryco/client-runtime/connection";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import type { PreferencesStore } from "../preferences/preferences.ts";
import { evictCachedEnvironmentState } from "./cachedEnvironmentState.ts";
import { purgeEnvironmentDeviceData } from "./environmentDevicePurge.ts";
import {
  createOfflineReviewStore,
  installOfflineReviewStore,
  OFFLINE_REVIEW_KEY_PREFIX,
  offlineReviewStore,
} from "./offlineReviews.ts";
import { createReviewAuthority, type ReviewAccess } from "./savedReviewAccess.ts";
import { setSavedQueryStore } from "./savedQueries.ts";
import { createSavedQueryStore } from "./savedQueryStore.ts";
import type { SnapshotDb } from "./snapshotDb.ts";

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

/** What the machines answered and this device keeps for the next start, one per core. */
export function createSavedContent(deps: {
  readonly db: SnapshotDb;
  readonly preferences: PreferencesStore;
  readonly appLifecycle: AppLifecycleService;
  readonly reviewAccess: ReviewAccess;
}) {
  const { db, preferences, appLifecycle, reviewAccess } = deps;
  const isEnabled = () =>
    preferences.isPreferencesHydrated() && preferences.isThreadContentCacheEnabled();
  const warn = (what: string) => (error: unknown) =>
    console.warn(`The saved answers could not be ${what}.`, error);

  return {
    start: (): (() => void) => {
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
      const store = createSavedQueryStore({
        db,
        isEnabled,
        ready,
        now,
        onEvictions: reviews.forgetEvictions,
      });
      setSavedQueryStore(store);
      let wasTurnedOff = false;
      const stops = [
        // Before the system may suspend the app.
        appLifecycle.subscribe((event) => {
          if (event === "background") void store.flush();
        }),
        preferences.subscribePreferences(() => {
          const turnedOff = preferences.isThreadContentTurnedOff();
          if (turnedOff && !wasTurnedOff) void db.clearSavedQueries().catch(warn("removed"));
          wasTurnedOff = turnedOff;
        }),
      ];
      return () => {
        for (const stop of stops) stop();
        installOfflineReviewStore(null);
        setSavedQueryStore(null);
        store.dispose();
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
      await db.removeEnvironment(environmentId);
      await purgeEnvironmentDeviceData(environmentId, "clear");
      clearProjectIconCache(environmentId);
      evictCachedEnvironmentState(environmentId);
    },
    /** The changes of pull requests kept from a machine that is paired again. */
    forgetReviews: (environmentId: EnvironmentId) => {
      void offlineReviewStore()?.purgeMachine(environmentId).catch(warn("removed"));
    },
    /** Everything kept from a machine the person forgets. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      void purgeEnvironmentDeviceData(environmentId);
      void db.removeEnvironment(environmentId).catch(warn("removed"));
    },
  };
}

export type SavedContent = ReturnType<typeof createSavedContent>;
