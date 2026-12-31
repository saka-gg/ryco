import type { Feature } from "./bridge/implement.ts";
import { accessFeature } from "./features/access/feature.ts";
import { automationsFeature } from "./features/automations/feature.ts";
import { browserFeature } from "./features/browser/feature.ts";
import { chatsFeature } from "./features/chats/feature.ts";
import { composerFeature } from "./features/composer/feature.ts";
import { connectionFeature } from "./features/connection/feature.ts";
import { devicesFeature } from "./features/devices/feature.ts";
import { continueElsewhereFeature } from "./features/continueElsewhere/feature.ts";
import { diagnosticsFeature } from "./features/diagnostics/feature.ts";
import { filesFeature } from "./features/files/feature.ts";
import { hubFeature } from "./features/hub/feature.ts";
import { keyboardFeature } from "./features/keyboard/feature.ts";
import { navigationFeature } from "./features/navigation/feature.ts";
import { newTaskFeature } from "./features/newTask/feature.ts";
import { notesFeature } from "./features/notes/feature.ts";
import { notificationsFeature } from "./features/notifications/feature.ts";
import { projectsFeature } from "./features/projects/feature.ts";
import { fileEditorFeature } from "./features/fileEditor/feature.ts";
import { fileSearchFeature } from "./features/fileSearch/feature.ts";
import { projectWorkItemsFeature } from "./features/projectWorkItems/feature.ts";
import { projectWorkflowsFeature } from "./features/projectWorkflows/feature.ts";
import { projectIssuesFeature } from "./features/projectIssues/feature.ts";
import { projectExplorerFeature } from "./features/projectExplorer/feature.ts";
import { projectCloneFeature } from "./features/projectClone/feature.ts";
import { projectNodeSettingsFeature } from "./features/projectNodeSettings/feature.ts";
import { projectWorkspacesFeature } from "./features/projectWorkspaces/feature.ts";
import { projectToolsSettingsFeature } from "./features/projectToolsSettings/feature.ts";
import { pullRequestsFeature } from "./features/pullRequests/feature.ts";
import { reviewFeature } from "./features/review/feature.ts";
import { searchFeature } from "./features/search/feature.ts";
import { projectCopyFeature } from "./features/projectCopy/feature.ts";
import { scriptsFeature } from "./features/scripts/feature.ts";
import { settingsFeature } from "./features/settings/feature.ts";
import { shortcutsFeature } from "./features/shortcuts/feature.ts";
import { sourceControlFeature } from "./features/sourceControl/feature.ts";
import { tasksFeature } from "./features/tasks/feature.ts";
import { terminalFeature } from "./features/terminal/feature.ts";
import { threadFeature } from "./features/thread/feature.ts";
import { usageFeature } from "./features/usage/feature.ts";
import { voiceFeature } from "./features/voice/feature.ts";
import type { PhoneCore } from "./runtime.ts";

/** Every feature with its handlers, one line each, in `contract.ts`'s order. */
export const createFeatures = (core: PhoneCore): ReadonlyArray<Feature> => [
  accessFeature(core),
  automationsFeature(core),
  browserFeature(core),
  chatsFeature(core),
  composerFeature(core),
  connectionFeature(core),
  devicesFeature(core),
  continueElsewhereFeature(core),
  diagnosticsFeature(),
  filesFeature(core),
  hubFeature(core),
  keyboardFeature(),
  navigationFeature(),
  newTaskFeature(core),
  notesFeature(core),
  notificationsFeature(core),
  projectsFeature(core),
  fileEditorFeature(core),
  fileSearchFeature(core),
  projectWorkItemsFeature(core),
  projectWorkflowsFeature(core),
  projectIssuesFeature(core),
  projectExplorerFeature(core),
  projectCloneFeature(core),
  projectNodeSettingsFeature(core),
  projectWorkspacesFeature(core),
  projectToolsSettingsFeature(core),
  pullRequestsFeature(core),
  reviewFeature(core),
  searchFeature(core),
  projectCopyFeature(core),
  scriptsFeature(core),
  settingsFeature(core),
  shortcutsFeature(core),
  sourceControlFeature(core),
  tasksFeature(core),
  terminalFeature(core),
  threadFeature(core),
  usageFeature(core),
  voiceFeature(core),
];
