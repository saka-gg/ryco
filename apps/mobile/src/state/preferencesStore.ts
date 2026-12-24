import {
  createPreferencesStore,
  type Preferences,
} from "@ryco/mobile-core/preferences/preferences";
import { useSyncExternalStore } from "react";

import { mobileKV } from "../platform/kv";

export { sanitizePreferences, type Preferences } from "@ryco/mobile-core/preferences/preferences";

export const {
  hydratePreferences,
  updatePreferences,
  getPreferencesSnapshot,
  isPreferencesHydrated,
  arePreferencesUnreadable,
  isThreadContentCacheEnabled,
  isThreadContentTurnedOff,
  isClaudeResumeReviewEnabled,
  isUsageLimitWarningsEnabled,
  isStreamHapticsEnabled,
  readAloudSettingsOf,
  subscribePreferences,
  whenPreferencesHydrated,
  resetPreferencesStoreForTests,
} = createPreferencesStore(mobileKV);

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribePreferences, getPreferencesSnapshot, getPreferencesSnapshot);
}

export function useIsPreferencesHydrated(): boolean {
  return useSyncExternalStore(subscribePreferences, isPreferencesHydrated, isPreferencesHydrated);
}
