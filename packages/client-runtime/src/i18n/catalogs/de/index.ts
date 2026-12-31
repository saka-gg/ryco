/**
 * Every German namespace, as one lazily loaded bundle (`../loaders.ts`). Typed as
 * `LocaleMessages`, so a namespace or key German lacks fails typecheck.
 */
import type { LocaleMessages } from "../namespaces.ts";
import automations from "./automations.ts";
import hubApps from "./hubApps.ts";
import hubEnrollment from "./hubEnrollment.ts";
import hubNearby from "./hubNearby.ts";
import mobileAutomations from "./mobileAutomations.ts";
import mobileFiles from "./mobileFiles.ts";
import mobileFileEditor from "./mobileFileEditor.ts";
import mobileFileSearch from "./mobileFileSearch.ts";
import mobileProjectIssues from "./mobileProjectIssues.ts";
import mobileProjectWorkflows from "./mobileProjectWorkflows.ts";
import mobileProjectWorkItems from "./mobileProjectWorkItems.ts";
import mobileProjectExplorer from "./mobileProjectExplorer.ts";
import mobileProjectClone from "./mobileProjectClone.ts";
import mobileProjectToolsSettings from "./mobileProjectToolsSettings.ts";
import mobileProjectNodeSettings from "./mobileProjectNodeSettings.ts";
import mobileProjectWorkspaces from "./mobileProjectWorkspaces.ts";
import mobileGit from "./mobileGit.ts";
import mobileHome from "./mobileHome.ts";
import mobileConnection from "./mobileConnection.ts";
import mobileHub from "./mobileHub.ts";
import mobileNavigation from "./mobileNavigation.ts";
import mobileSearch from "./mobileSearch.ts";
import mobileUsage from "./mobileUsage.ts";
import mobileMachine from "./mobileMachine.ts";
import mobilePullRequests from "./mobilePullRequests.ts";
import mobileRemote from "./mobileRemote.ts";
import mobileProjectTools from "./mobileProjectTools.ts";
import mobileSettings from "./mobileSettings.ts";
import mobileShortcuts from "./mobileShortcuts.ts";
import mobileTaskSource from "./mobileTaskSource.ts";
import mobileTasks from "./mobileTasks.ts";
import mobileThreadExtras from "./mobileThreadExtras.ts";
import mobileVoice from "./mobileVoice.ts";
import mobileTerminal from "./mobileTerminal.ts";
import nodeRevoke from "./nodeRevoke.ts";
import projectSettingsDialog from "./projectSettingsDialog.ts";
import pullRequests from "./pullRequests.ts";
import pullRequestsChanges from "./pullRequestsChanges.ts";
import pullRequestsRail from "./pullRequestsRail.ts";
import pullRequestsReview from "./pullRequestsReview.ts";
import settings from "./settings.ts";
import settingsAccount from "./settingsAccount.ts";
import settingsAgentControl from "./settingsAgentControl.ts";
import settingsAppearance from "./settingsAppearance.ts";
import settingsChat from "./settingsChat.ts";
import settingsComputerUse from "./settingsComputerUse.ts";
import settingsData from "./settingsData.ts";
import settingsDevices from "./settingsDevices.ts";
import settingsDiagnostics from "./settingsDiagnostics.ts";
import settingsHub from "./settingsHub.ts";
import settingsInbox from "./settingsInbox.ts";
import settingsKeyboard from "./settingsKeyboard.ts";
import settingsNode from "./settingsNode.ts";
import settingsNodeLinks from "./settingsNodeLinks.ts";
import settingsNotifications from "./settingsNotifications.ts";
import settingsPlugins from "./settingsPlugins.ts";
import settingsProjects from "./settingsProjects.ts";
import settingsProviders from "./settingsProviders.ts";
import settingsSearch from "./settingsSearch.ts";
import settingsSecurity from "./settingsSecurity.ts";
import settingsSharing from "./settingsSharing.ts";
import settingsSourceControl from "./settingsSourceControl.ts";
import settingsUpdates from "./settingsUpdates.ts";
import settingsUsage from "./settingsUsage.ts";
import settingsWindows from "./settingsWindows.ts";
import sidebar from "./sidebar.ts";
import statistics from "./statistics.ts";
import tasks from "./tasks.ts";
import temporaryChat from "./temporaryChat.ts";

const messages: LocaleMessages = {
  automations,
  hubApps,
  hubEnrollment,
  hubNearby,
  mobileAutomations,
  mobileFiles,
  mobileFileEditor,
  mobileFileSearch,
  mobileProjectIssues,
  mobileProjectWorkflows,
  mobileProjectWorkItems,
  mobileProjectExplorer,
  mobileProjectClone,
  mobileProjectToolsSettings,
  mobileProjectNodeSettings,
  mobileProjectWorkspaces,
  mobileGit,
  mobileHome,
  mobileConnection,
  mobileHub,
  mobileNavigation,
  mobileSearch,
  mobileUsage,
  mobileMachine,
  mobilePullRequests,
  mobileRemote,
  mobileProjectTools,
  mobileSettings,
  mobileShortcuts,
  mobileTaskSource,
  mobileTasks,
  mobileThreadExtras,
  mobileVoice,
  mobileTerminal,
  nodeRevoke,
  projectSettingsDialog,
  pullRequests,
  pullRequestsChanges,
  pullRequestsRail,
  pullRequestsReview,
  settings,
  settingsAccount,
  settingsAgentControl,
  settingsAppearance,
  settingsChat,
  settingsComputerUse,
  settingsData,
  settingsDevices,
  settingsDiagnostics,
  settingsHub,
  settingsInbox,
  settingsKeyboard,
  settingsNode,
  settingsNodeLinks,
  settingsNotifications,
  settingsPlugins,
  settingsProjects,
  settingsProviders,
  settingsSearch,
  settingsSecurity,
  settingsSharing,
  settingsSourceControl,
  settingsUpdates,
  settingsUsage,
  settingsWindows,
  sidebar,
  statistics,
  tasks,
  temporaryChat,
};

export default messages;
