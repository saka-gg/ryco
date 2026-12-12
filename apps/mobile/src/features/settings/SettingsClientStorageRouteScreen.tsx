import { DeviceCacheStorage } from "./DeviceCacheStorage";
import { ScrollView } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { LoadingScreen } from "../../components/LoadingScreen";
import { useTranslation } from "../../i18n";
import {
  isThreadContentCacheEnabled,
  updatePreferences,
  useIsPreferencesHydrated,
  usePreferences,
} from "../../state/preferencesStore";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

// Device-local client settings (mobileKV). Server-owned settings live under the
// active environment; these are the client-only preferences (§3-2, R6).
export function SettingsClientStorageRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const preferences = usePreferences();
  const hydrated = useIsPreferencesHydrated();

  // Gate on hydration: the store starts empty, so an un-hydrated read would show
  // (and a toggle would persist) a default the device never chose.
  if (!hydrated) return <LoadingScreen message={t("storage.loading")} />;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingVertical: 12 }}
    >
      <SettingsSection title={t("storage.title")}>
        {/* Drives the cross-machine merge in the Projects list: on, one repository
            checked out on two machines is one row; off, every checkout is its own. */}
        <SettingsSwitchRow
          first
          label={t("storage.groupByRepository")}
          value={preferences.projectGroupingEnabled !== false}
          onValueChange={(value) => updatePreferences({ projectGroupingEnabled: value })}
        />
        {/* Message text from recent conversations is kept so a thread opens with its last
            messages before the connection is ready. Turning it off removes what is stored. */}
        <SettingsSwitchRow
          label={t("storage.keepConversations")}
          detail={t("storage.savedPatches")}
          value={isThreadContentCacheEnabled(preferences)}
          onValueChange={(value) => updatePreferences({ rememberThreadContent: value })}
        />
        <SettingsRow
          label={t("appearance.baseFont")}
          value={
            preferences.baseFontSize
              ? t("appearance.points", { size: preferences.baseFontSize })
              : t("storage.default")
          }
        />
      </SettingsSection>
      <DeviceCacheStorage />
    </ScrollView>
  );
}
