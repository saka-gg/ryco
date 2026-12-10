/**
 * Every English namespace in one list, for the catalog check and tooling. App code imports the
 * one namespace it shows (`@ryco/client-runtime/i18n/messages/<id>`), never this list, so each
 * chunk carries only its own English.
 */
import { mobileSettingsMessages } from "./mobileSettings.ts";
import { settingsMessages } from "./settings.ts";
import { settingsAccountMessages } from "./settingsAccount.ts";
import { settingsAgentControlMessages } from "./settingsAgentControl.ts";
import { settingsAppearanceMessages } from "./settingsAppearance.ts";
import { settingsChatMessages } from "./settingsChat.ts";
import { settingsComputerUseMessages } from "./settingsComputerUse.ts";
import { settingsDataMessages } from "./settingsData.ts";
import { settingsDevicesMessages } from "./settingsDevices.ts";
import { settingsDiagnosticsMessages } from "./settingsDiagnostics.ts";
import { settingsInboxMessages } from "./settingsInbox.ts";
import { settingsKeyboardMessages } from "./settingsKeyboard.ts";
import { settingsNodeMessages } from "./settingsNode.ts";
import { settingsNotificationsMessages } from "./settingsNotifications.ts";
import { settingsPluginsMessages } from "./settingsPlugins.ts";
import { settingsProjectsMessages } from "./settingsProjects.ts";
import { settingsProvidersMessages } from "./settingsProviders.ts";
import { settingsSearchMessages } from "./settingsSearch.ts";
import { settingsSecurityMessages } from "./settingsSecurity.ts";
import { settingsSharingMessages } from "./settingsSharing.ts";
import { settingsSourceControlMessages } from "./settingsSourceControl.ts";
import { settingsUpdatesMessages } from "./settingsUpdates.ts";
import { settingsUsageMessages } from "./settingsUsage.ts";
import { sidebarMessages } from "./sidebar.ts";
import { tasksMessages } from "./tasks.ts";

export const SOURCE_NAMESPACES = [
  mobileSettingsMessages,
  settingsMessages,
  settingsAccountMessages,
  settingsAgentControlMessages,
  settingsAppearanceMessages,
  settingsChatMessages,
  settingsComputerUseMessages,
  settingsDataMessages,
  settingsDevicesMessages,
  settingsDiagnosticsMessages,
  settingsInboxMessages,
  settingsKeyboardMessages,
  settingsNodeMessages,
  settingsNotificationsMessages,
  settingsPluginsMessages,
  settingsProjectsMessages,
  settingsProvidersMessages,
  settingsSearchMessages,
  settingsSecurityMessages,
  settingsSharingMessages,
  settingsSourceControlMessages,
  settingsUpdatesMessages,
  settingsUsageMessages,
  sidebarMessages,
  tasksMessages,
] as const;
