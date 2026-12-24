import { createThreadOutbox } from "@ryco/mobile-core/features/composer/delivery/threadOutbox";

import { mobileKV } from "../platform/kv";
import { useMessageQueueStore } from "./messageQueueStore";

export type {
  ThreadOutboxDrainDeps,
  ThreadOutboxDrainState,
  ThreadOutboxForegroundDispatch,
} from "@ryco/mobile-core/features/composer/delivery/threadOutbox";

/** This app's outbox over its own storage; the outbox itself lives in the phone core. */
export const threadOutbox = createThreadOutbox({
  kv: mobileKV,
  queueStore: useMessageQueueStore,
});

export const {
  markThreadOutboxSteering,
  clearThreadOutboxSteering,
  endThreadOutboxSteer,
  subscribeThreadOutbox,
  trackThreadOutboxLiveCauses,
  hydrateThreadOutbox,
  enqueueThreadOutboxMessage,
  removeThreadOutboxMessage,
  retryThreadOutboxMessage,
  listThreadOutboxMessages,
  getThreadOutboxHold,
  isThreadOutboxDispatchPending,
  beginThreadOutboxForegroundDispatch,
  getThreadOutboxMovingMessageId,
  holdThreadOutboxForInterrupt,
  releaseThreadOutboxHold,
  resetThreadOutboxForTests,
  drainThreadOutbox,
  nextThreadOutboxLimitReleaseAtMs,
  retryThreadOutboxReview,
} = threadOutbox;
