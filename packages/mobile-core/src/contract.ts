import type { FeatureContract } from "./bridge/define.ts";
import { chatsContract } from "./features/chats/contract.ts";
import { composerContract } from "./features/composer/contract.ts";
import { connectionContract } from "./features/connection/contract.ts";
import { threadContract } from "./features/thread/contract.ts";

/** Every feature on the bridge, one line each; `features.ts` binds their handlers. */
export const CONTRACTS: ReadonlyArray<FeatureContract> = [
  chatsContract,
  composerContract,
  connectionContract,
  threadContract,
];
