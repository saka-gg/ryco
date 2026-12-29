import type { FeatureContract } from "./bridge/define.ts";
import { accessContract } from "./features/access/contract.ts";
import { chatsContract } from "./features/chats/contract.ts";
import { composerContract } from "./features/composer/contract.ts";
import { connectionContract } from "./features/connection/contract.ts";
import { continueElsewhereContract } from "./features/continueElsewhere/contract.ts";
import { diagnosticsContract } from "./features/diagnostics/contract.ts";
import { hubContract } from "./features/hub/contract.ts";
import { keyboardContract } from "./features/keyboard/contract.ts";
import { navigationContract } from "./features/navigation/contract.ts";
import { newTaskContract } from "./features/newTask/contract.ts";
import { notesContract } from "./features/notes/contract.ts";
import { notificationsContract } from "./features/notifications/contract.ts";
import { projectCopyContract } from "./features/projectCopy/contract.ts";
import { scriptsContract } from "./features/scripts/contract.ts";
import { settingsContract } from "./features/settings/contract.ts";
import { threadContract } from "./features/thread/contract.ts";

/** Every feature on the bridge, one line each; `features.ts` binds their handlers. */
export const CONTRACTS: ReadonlyArray<FeatureContract> = [
  accessContract,
  chatsContract,
  composerContract,
  connectionContract,
  continueElsewhereContract,
  diagnosticsContract,
  hubContract,
  keyboardContract,
  navigationContract,
  newTaskContract,
  notesContract,
  notificationsContract,
  projectCopyContract,
  scriptsContract,
  settingsContract,
  threadContract,
];
