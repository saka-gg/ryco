/**
 * Web files the interface language fully covers: `ryco/no-untranslated-text` is an error in
 * exactly these, so a translated surface cannot drift back to English. Add a file once every
 * string it shows comes from a catalog (docs/i18n.md); the list only grows.
 * `translatedFiles.test.ts` fails on a listed path that no longer exists.
 */
export const TRANSLATED_UI_FILES: ReadonlyArray<string> = [
  "apps/web/src/components/AppSidebarLayout.tsx",
  "apps/web/src/components/settings/AppearanceSettings.tsx",
  "apps/web/src/components/settings/AutomaticUpdatesSettings.tsx",
  "apps/web/src/components/settings/ChatBackgroundSetting.tsx",
  "apps/web/src/components/settings/ChatWidthSetting.tsx",
  "apps/web/src/components/settings/ComposerSettings.tsx",
  "apps/web/src/components/settings/DeviceAutoShowFloatingSetting.tsx",
  "apps/web/src/components/settings/KeybindingsSettings.tsx",
  "apps/web/src/components/settings/LanguageSetting.tsx",
  "apps/web/src/components/settings/McpServersSettings.tsx",
  "apps/web/src/components/settings/NightlyAppSettings.tsx",
  "apps/web/src/components/settings/OpenChatTabsSetting.tsx",
  "apps/web/src/components/settings/OpinionatedPluginsSettings.tsx",
  "apps/web/src/components/settings/PromptSuggestionSettings.tsx",
  "apps/web/src/components/settings/QuitShortcutSetting.tsx",
  "apps/web/src/components/settings/ResponseStreamingSettings.tsx",
  "apps/web/src/components/settings/SettingsDeviceCards.tsx",
  "apps/web/src/components/settings/SettingsPage.tsx",
  "apps/web/src/components/settings/SettingsPanels.tsx",
  "apps/web/src/components/settings/SettingsSectionPanels.tsx",
  "apps/web/src/components/settings/SettingsSelect.tsx",
  "apps/web/src/components/settings/ThreadNotificationSettings.tsx",
  "apps/web/src/components/settings/ThreadTitleSettings.tsx",
  "apps/web/src/components/settings/TimeFormatSetting.tsx",
  "apps/web/src/components/settings/UpdatesSettings.tsx",
  "apps/web/src/components/settings/desktopUpdateTrack.ts",
  "apps/web/src/components/settings/mcpServerFormFields.tsx",
  "apps/web/src/components/settings/settingsLayout.tsx",
  "apps/web/src/components/settings/useDesktopRelaunchGuard.tsx",
  "apps/web/src/components/sidebar/SidebarChrome.tsx",
  "apps/web/src/components/sidebar/SidebarPrimaryActions.tsx",
  "apps/web/src/components/tasks/TasksSidebarEntry.tsx",
];
