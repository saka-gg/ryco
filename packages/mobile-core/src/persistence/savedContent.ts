import type { AppLifecycleService } from "@ryco/client-runtime/platform";
import type { EnvironmentId } from "@ryco/contracts";

import type { PreferencesStore } from "../preferences/preferences.ts";
import { purgeEnvironmentDeviceData } from "./environmentDevicePurge.ts";
import { setSavedQueryStore } from "./savedQueries.ts";
import { createSavedQueryStore } from "./savedQueryStore.ts";
import type { SnapshotDb } from "./snapshotDb.ts";

/** What the machines answered and this device keeps for the next start, one per core. */
export function createSavedContent(deps: {
  readonly db: SnapshotDb;
  readonly preferences: PreferencesStore;
  readonly appLifecycle: AppLifecycleService;
}) {
  const { db, preferences, appLifecycle } = deps;
  const isEnabled = () =>
    preferences.isPreferencesHydrated() && preferences.isThreadContentCacheEnabled();
  const warn = (what: string) => (error: unknown) =>
    console.warn(`The saved answers could not be ${what}.`, error);

  return {
    start: (): (() => void) => {
      const store = createSavedQueryStore({
        db,
        isEnabled,
        ready: preferences.whenPreferencesHydrated(),
        now: () => Date.now(),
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
        setSavedQueryStore(null);
        store.dispose();
      };
    },
    /** Everything kept from a machine the person forgets. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      void purgeEnvironmentDeviceData(environmentId);
      void db.removeEnvironment(environmentId).catch(warn("removed"));
    },
  };
}

export type SavedContent = ReturnType<typeof createSavedContent>;
