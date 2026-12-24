import {
  createThreadOutboxDrain,
  subscribeOutboxSettleDrain as subscribeSettleDrain,
} from "@ryco/mobile-core/features/composer/delivery/threadOutboxDrain";
import { useEffect } from "react";

import { ensureEnvironmentApi } from "../connection/environmentApi";
import { retainThreadDetailSubscription } from "../connection/threadDetail";
import { newCommandId } from "../lib/ids";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";
import { followUpQueue } from "./followUpQueue";
import { isClaudeResumeReviewEnabled } from "./preferencesStore";
import { listThreadOutboxMessages, threadOutbox } from "./threadOutbox";

export {
  createOutboxLimitWake,
  createThreadOutboxDetailRetention,
  readThreadOutboxEnvironment,
} from "@ryco/mobile-core/features/composer/delivery/threadOutboxDrain";

const threadOutboxDrain = createThreadOutboxDrain({
  outbox: threadOutbox,
  followUps: followUpQueue,
  ensureEnvironmentApi: (environmentId) => ensureEnvironmentApi(environmentId),
  readConnection: (environmentId) =>
    createMobileConnectionRegistry().driver.supervisor.read(environmentId),
  retainThreadDetail: (ref) => retainThreadDetailSubscription(ref.environmentId, ref.threadId),
  newCommandId,
  isClaudeResumeReviewEnabled: () => isClaudeResumeReviewEnabled(),
  claudeCacheReview: {
    review: async (review) =>
      (await import("../features/threads/claudeCacheReview")).mobileClaudeCacheReview.review(
        review,
      ),
  },
  confirmStopBackgroundWork: async (blocked) =>
    (await import("../features/threads/stopBackgroundWork")).mobileConfirmStopBackgroundWork(
      blocked,
    ),
});

export const {
  sendQueuedThreadMessage,
  readServerFollowUpQueueWaiting,
  readThreadDrainState,
  runOutboxDrain,
} = threadOutboxDrain;

export const subscribeOutboxSettleDrain = (
  runDrain: () => void,
  debounceMs = 50,
  hasMessages: () => boolean = () => listThreadOutboxMessages().length > 0,
) => subscribeSettleDrain(runDrain, debounceMs, hasMessages);

/** Mount point (RootStackLayout): the outbox delivers for as long as the app is up. */
export function useThreadOutboxDrain(): void {
  useEffect(() => threadOutboxDrain.start(), []);
}
