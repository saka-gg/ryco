/**
 * Every English namespace in one list, for the catalog check and tooling. App code imports the
 * one namespace it shows (`@ryco/client-runtime/i18n/messages/<id>`), never this list, so each
 * chunk carries only its own English.
 */
import { automationsMessages } from "./automations.ts";
import { hubAppsMessages } from "./hubApps.ts";
import { hubEnrollmentMessages } from "./hubEnrollment.ts";
import { hubNearbyMessages } from "./hubNearby.ts";
import { mobileAutomationsMessages } from "./mobileAutomations.ts";
import { mobileFilesMessages } from "./mobileFiles.ts";
import { mobileFileEditorMessages } from "./mobileFileEditor.ts";
import { mobileFileSearchMessages } from "./mobileFileSearch.ts";
import { mobileProjectIssuesMessages } from "./mobileProjectIssues.ts";
import { mobileProjectWorkflowsMessages } from "./mobileProjectWorkflows.ts";
import { mobileProjectWorkItemsMessages } from "./mobileProjectWorkItems.ts";
import { mobileProjectExplorerMessages } from "./mobileProjectExplorer.ts";
import { mobileProjectCloneMessages } from "./mobileProjectClone.ts";
import { mobileProjectToolsSettingsMessages } from "./mobileProjectToolsSettings.ts";
import { mobileProjectNodeSettingsMessages } from "./mobileProjectNodeSettings.ts";
import { mobileProjectWorkspacesMessages } from "./mobileProjectWorkspaces.ts";
import { mobileGitMessages } from "./mobileGit.ts";
import { mobileHomeMessages } from "./mobileHome.ts";
import { mobileConnectionMessages } from "./mobileConnection.ts";
import { mobileHubMessages } from "./mobileHub.ts";
import { mobileNavigationMessages } from "./mobileNavigation.ts";
import { mobileSearchMessages } from "./mobileSearch.ts";
import { mobileUsageMessages } from "./mobileUsage.ts";
import { mobileMachineMessages } from "./mobileMachine.ts";
import { mobilePullRequestsMessages } from "./mobilePullRequests.ts";
import { mobileRemoteMessages } from "./mobileRemote.ts";
import { mobileProjectToolsMessages } from "./mobileProjectTools.ts";
import { mobileSettingsMessages } from "./mobileSettings.ts";
import { mobileShortcutsMessages } from "./mobileShortcuts.ts";
import { mobileTaskSourceMessages } from "./mobileTaskSource.ts";
import { mobileTasksMessages } from "./mobileTasks.ts";
import { mobileThreadExtrasMessages } from "./mobileThreadExtras.ts";
import { mobileVoiceMessages } from "./mobileVoice.ts";
import { mobileTerminalMessages } from "./mobileTerminal.ts";
import { nodeRevokeMessages } from "./nodeRevoke.ts";
import { projectSettingsDialogMessages } from "./projectSettingsDialog.ts";
import { pullRequestsMessages } from "./pullRequests.ts";
import { pullRequestsChangesMessages } from "./pullRequestsChanges.ts";
import { pullRequestsRailMessages } from "./pullRequestsRail.ts";
import { pullRequestsReviewMessages } from "./pullRequestsReview.ts";
import { settingsMessages } from "./settings.ts";
import { settingsAccountMessages } from "./settingsAccount.ts";
import { settingsAgentControlMessages } from "./settingsAgentControl.ts";
import { settingsAppearanceMessages } from "./settingsAppearance.ts";
import { settingsChatMessages } from "./settingsChat.ts";
import { settingsComputerUseMessages } from "./settingsComputerUse.ts";
import { settingsDataMessages } from "./settingsData.ts";
import { settingsDevicesMessages } from "./settingsDevices.ts";
import { settingsDiagnosticsMessages } from "./settingsDiagnostics.ts";
import { settingsHubMessages } from "./settingsHub.ts";
import { settingsInboxMessages } from "./settingsInbox.ts";
import { settingsKeyboardMessages } from "./settingsKeyboard.ts";
import { settingsNodeMessages } from "./settingsNode.ts";
import { settingsNodeLinksMessages } from "./settingsNodeLinks.ts";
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
import { settingsWindowsMessages } from "./settingsWindows.ts";
import { sidebarMessages } from "./sidebar.ts";
import { statisticsMessages } from "./statistics.ts";
import { tasksMessages } from "./tasks.ts";
import { temporaryChatMessages } from "./temporaryChat.ts";

export const SOURCE_NAMESPACES = [
  automationsMessages,
  hubAppsMessages,
  hubEnrollmentMessages,
  hubNearbyMessages,
  mobileAutomationsMessages,
  mobileFilesMessages,
  mobileFileEditorMessages,
  mobileFileSearchMessages,
  mobileProjectIssuesMessages,
  mobileProjectWorkflowsMessages,
  mobileProjectWorkItemsMessages,
  mobileProjectExplorerMessages,
  mobileProjectCloneMessages,
  mobileProjectToolsSettingsMessages,
  mobileProjectNodeSettingsMessages,
  mobileProjectWorkspacesMessages,
  mobileGitMessages,
  mobileHomeMessages,
  mobileConnectionMessages,
  mobileHubMessages,
  mobileNavigationMessages,
  mobileSearchMessages,
  mobileUsageMessages,
  mobileMachineMessages,
  mobilePullRequestsMessages,
  mobileRemoteMessages,
  mobileProjectToolsMessages,
  mobileSettingsMessages,
  mobileShortcutsMessages,
  mobileTaskSourceMessages,
  mobileTasksMessages,
  mobileThreadExtrasMessages,
  mobileVoiceMessages,
  mobileTerminalMessages,
  nodeRevokeMessages,
  projectSettingsDialogMessages,
  pullRequestsMessages,
  pullRequestsChangesMessages,
  pullRequestsRailMessages,
  pullRequestsReviewMessages,
  settingsMessages,
  settingsAccountMessages,
  settingsAgentControlMessages,
  settingsAppearanceMessages,
  settingsChatMessages,
  settingsComputerUseMessages,
  settingsDataMessages,
  settingsDevicesMessages,
  settingsDiagnosticsMessages,
  settingsHubMessages,
  settingsInboxMessages,
  settingsKeyboardMessages,
  settingsNodeMessages,
  settingsNodeLinksMessages,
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
  settingsWindowsMessages,
  sidebarMessages,
  statisticsMessages,
  tasksMessages,
  temporaryChatMessages,
] as const;
