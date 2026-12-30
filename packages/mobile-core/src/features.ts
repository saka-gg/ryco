import type { Feature } from "./bridge/implement.ts";
import { accessFeature } from "./features/access/feature.ts";
import { automationsFeature } from "./features/automations/feature.ts";
import { browserFeature } from "./features/browser/feature.ts";
import { chatsFeature } from "./features/chats/feature.ts";
import { composerFeature } from "./features/composer/feature.ts";
import { connectionFeature } from "./features/connection/feature.ts";
import { devicesFeature } from "./features/devices/feature.ts";
import { diagnosticsFeature } from "./features/diagnostics/feature.ts";
import { filesFeature } from "./features/files/feature.ts";
import { hubFeature } from "./features/hub/feature.ts";
import { navigationFeature } from "./features/navigation/feature.ts";
import { newTaskFeature } from "./features/newTask/feature.ts";
import { notificationsFeature } from "./features/notifications/feature.ts";
import { projectsFeature } from "./features/projects/feature.ts";
import { pullRequestsFeature } from "./features/pullRequests/feature.ts";
import { reviewFeature } from "./features/review/feature.ts";
import { searchFeature } from "./features/search/feature.ts";
import { settingsFeature } from "./features/settings/feature.ts";
import { shortcutsFeature } from "./features/shortcuts/feature.ts";
import { sourceControlFeature } from "./features/sourceControl/feature.ts";
import { tasksFeature } from "./features/tasks/feature.ts";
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
  diagnosticsFeature(),
  filesFeature(core),
  hubFeature(core),
  navigationFeature(),
  newTaskFeature(core),
  notificationsFeature(core),
  projectsFeature(core),
  pullRequestsFeature(core),
  reviewFeature(core),
  searchFeature(core),
  settingsFeature(core),
  shortcutsFeature(core),
  sourceControlFeature(core),
  tasksFeature(core),
  threadFeature(core),
  usageFeature(core),
  voiceFeature(core),
];
