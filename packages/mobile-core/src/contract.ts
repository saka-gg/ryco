import type { FeatureContract } from "./bridge/define.ts";
import { accessContract } from "./features/access/contract.ts";
import { chatsContract } from "./features/chats/contract.ts";
import { composerContract } from "./features/composer/contract.ts";
import { connectionContract } from "./features/connection/contract.ts";
import { diagnosticsContract } from "./features/diagnostics/contract.ts";
import { hubContract } from "./features/hub/contract.ts";
import { navigationContract } from "./features/navigation/contract.ts";
import { newTaskContract } from "./features/newTask/contract.ts";
import { notificationsContract } from "./features/notifications/contract.ts";
import { reviewContract } from "./features/review/contract.ts";
import { settingsContract } from "./features/settings/contract.ts";
import { sourceControlContract } from "./features/sourceControl/contract.ts";
import { threadContract } from "./features/thread/contract.ts";

/** Every feature on the bridge, one line each; `features.ts` binds their handlers. */
export const CONTRACTS: ReadonlyArray<FeatureContract> = [
  accessContract,
  chatsContract,
  composerContract,
  connectionContract,
  diagnosticsContract,
  hubContract,
  navigationContract,
  newTaskContract,
  notificationsContract,
  reviewContract,
  settingsContract,
  sourceControlContract,
  threadContract,
];
