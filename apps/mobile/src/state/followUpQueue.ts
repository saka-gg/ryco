import { createFollowUpQueue } from "@ryco/mobile-core/features/composer/delivery/followUpQueue";

import { ensureEnvironmentApi } from "../connection/environmentApi";
import { newCommandId } from "../lib/ids";
import { mobileKV } from "../platform/kv";
import { isClaudeResumeReviewEnabled } from "./preferencesStore";
import { enqueueThreadOutboxMessage } from "./threadOutbox";

export { readServerFollowUpQueueSupported } from "@ryco/mobile-core/features/composer/delivery/followUpQueue";

export const followUpQueue = createFollowUpQueue({
  kv: mobileKV,
  ensureEnvironmentApi: (environmentId) => ensureEnvironmentApi(environmentId),
  newCommandId,
  isClaudeResumeReviewEnabled: () => isClaudeResumeReviewEnabled(),
  enqueue: enqueueThreadOutboxMessage,
});

export const {
  pendingStore: useFollowUpQueuePendingStore,
  countPendingFollowUpAdds,
  dispatchFollowUpQueueCommand,
  buildQueuedThreadMessageFollowUpContent,
  moveQueuedThreadMessageToServer,
  queueThreadMessageOnServer,
  recordServerQueueMigrated,
} = followUpQueue;
