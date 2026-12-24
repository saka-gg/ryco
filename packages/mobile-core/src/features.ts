import type { Feature } from "./bridge/implement.ts";
import { chatsFeature } from "./features/chats/feature.ts";
import { composerFeature } from "./features/composer/feature.ts";
import { connectionFeature } from "./features/connection/feature.ts";
import { threadFeature } from "./features/thread/feature.ts";
import type { PhoneCore } from "./runtime.ts";

/** Every feature with its handlers, one line each, in `contract.ts`'s order. */
export const createFeatures = (core: PhoneCore): ReadonlyArray<Feature> => [
  chatsFeature(core),
  composerFeature(core),
  connectionFeature(core),
  threadFeature(core),
];
