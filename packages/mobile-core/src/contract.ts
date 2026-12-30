import type { FeatureContract } from "./bridge/define.ts";
import { accessContract } from "./features/access/contract.ts";
import { automationsContract } from "./features/automations/contract.ts";
import { browserContract } from "./features/browser/contract.ts";
import { chatsContract } from "./features/chats/contract.ts";
import { composerContract } from "./features/composer/contract.ts";
import { connectionContract } from "./features/connection/contract.ts";
import { devicesContract } from "./features/devices/contract.ts";
import { diagnosticsContract } from "./features/diagnostics/contract.ts";
import { filesContract } from "./features/files/contract.ts";
import { hubContract } from "./features/hub/contract.ts";
import { navigationContract } from "./features/navigation/contract.ts";
import { newTaskContract } from "./features/newTask/contract.ts";
import { notificationsContract } from "./features/notifications/contract.ts";
import { projectsContract } from "./features/projects/contract.ts";
import { pullRequestsContract } from "./features/pullRequests/contract.ts";
import { reviewContract } from "./features/review/contract.ts";
import { searchContract } from "./features/search/contract.ts";
import { settingsContract } from "./features/settings/contract.ts";
import { shortcutsContract } from "./features/shortcuts/contract.ts";
import { sourceControlContract } from "./features/sourceControl/contract.ts";
import { tasksContract } from "./features/tasks/contract.ts";
import { threadContract } from "./features/thread/contract.ts";
import { usageContract } from "./features/usage/contract.ts";
import { voiceContract } from "./features/voice/contract.ts";

/** Every feature on the bridge, one line each; `features.ts` binds their handlers. */
export const CONTRACTS: ReadonlyArray<FeatureContract> = [
  accessContract,
  automationsContract,
  browserContract,
  chatsContract,
  composerContract,
  connectionContract,
  devicesContract,
  diagnosticsContract,
  filesContract,
  hubContract,
  navigationContract,
  newTaskContract,
  notificationsContract,
  projectsContract,
  pullRequestsContract,
  reviewContract,
  searchContract,
  settingsContract,
  shortcutsContract,
  sourceControlContract,
  tasksContract,
  threadContract,
  usageContract,
  voiceContract,
];
