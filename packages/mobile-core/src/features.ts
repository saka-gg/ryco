import type { Feature } from "./bridge/implement.ts";
import { accessFeature } from "./features/access/feature.ts";
import { chatsFeature } from "./features/chats/feature.ts";
import { composerFeature } from "./features/composer/feature.ts";
import { connectionFeature } from "./features/connection/feature.ts";
import { continueElsewhereFeature } from "./features/continueElsewhere/feature.ts";
import { diagnosticsFeature } from "./features/diagnostics/feature.ts";
import { hubFeature } from "./features/hub/feature.ts";
import { keyboardFeature } from "./features/keyboard/feature.ts";
import { navigationFeature } from "./features/navigation/feature.ts";
import { newTaskFeature } from "./features/newTask/feature.ts";
import { notesFeature } from "./features/notes/feature.ts";
import { notificationsFeature } from "./features/notifications/feature.ts";
import { projectCopyFeature } from "./features/projectCopy/feature.ts";
import { scriptsFeature } from "./features/scripts/feature.ts";
import { settingsFeature } from "./features/settings/feature.ts";
import { threadFeature } from "./features/thread/feature.ts";
import type { PhoneCore } from "./runtime.ts";

/** Every feature with its handlers, one line each, in `contract.ts`'s order. */
export const createFeatures = (core: PhoneCore): ReadonlyArray<Feature> => [
  accessFeature(core),
  chatsFeature(core),
  composerFeature(core),
  connectionFeature(core),
  continueElsewhereFeature(core),
  diagnosticsFeature(),
  hubFeature(core),
  keyboardFeature(),
  navigationFeature(),
  newTaskFeature(core),
  notesFeature(core),
  notificationsFeature(core),
  projectCopyFeature(core),
  scriptsFeature(core),
  settingsFeature(core),
  threadFeature(core),
];
