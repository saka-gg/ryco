import {
  isClaudeResumeReviewEnabled,
  isUsageLimitWarningsEnabled,
  updatePreferences,
  useIsPreferencesHydrated,
  usePreferences,
} from "../../state/preferencesStore";
import { NodeNewTaskDefaults } from "./NodeNewTaskDefaults";
import { NodeStorageSettings } from "./NodeStorageSettings";
import { SharingModeSettings } from "./SharingModeSettings";
import { NodeUpdatesSettings } from "./updates/NodeUpdatesSettings";
import { useNavigation } from "@react-navigation/native";
import { ScrollView } from "react-native";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";

import { useTranslation } from "../../i18n";

import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

export function SettingsWorkspaceRouteScreen() {
  const t = useTranslation(mobileSettingsMessages);
  const tChat = useTranslation(settingsChatMessages);
  const navigation = useNavigation();
  const preferences = usePreferences();
  const preferencesHydrated = useIsPreferencesHydrated();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
    >
      <SettingsSection title={t("workspace.context")}>
        <SettingsRow
          first
          label={t("workspace.preferredMachine")}
          value={t("workspace.lastReady")}
          onPress={() => navigation.navigate("Connections")}
        />
        <SettingsRow
          label={t("workspace.projectAndWorktree")}
          value={t("workspace.currentContext")}
        />
      </SettingsSection>

      <NodeStorageSettings />
      <NodeUpdatesSettings />
      {/* Runtime mode is execution authority: chosen per task, never a default edited here. */}
      <NodeNewTaskDefaults />

      {/* Device-local. Shown once preferences load: a switch flipped before then would
          save over the preferences this device already keeps. */}
      {preferencesHydrated ? (
        <SettingsSection title={t("workspace.sending")}>
          <SettingsSwitchRow
            first
            label={tChat("resumeReview.title")}
            detail={tChat("resumeReview.description")}
            value={isClaudeResumeReviewEnabled(preferences)}
            onValueChange={(claudeResumeReview) => updatePreferences({ claudeResumeReview })}
          />
        </SettingsSection>
      ) : null}
      {preferencesHydrated ? (
        <SettingsSection title="Usage limits">
          <SettingsSwitchRow
            first
            label="Usage-limit warnings"
            detail="Show usage-limit banners in chats. When off, a limit that stops a chat still shows as one line with its reset time. Applies to this device."
            value={isUsageLimitWarningsEnabled(preferences)}
            onValueChange={(usageLimitWarnings) => updatePreferences({ usageLimitWarnings })}
          />
        </SettingsSection>
      ) : null}
      {preferencesHydrated ? <SharingModeSettings /> : null}
    </ScrollView>
  );
}
