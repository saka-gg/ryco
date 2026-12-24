import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createMessageQueueStore } from "@ryco/client-runtime/state/message-queue";
import { CommandId } from "@ryco/contracts/base-schemas";

import { mobileHostedConnectionsStore } from "../../../connection/hostedConnectionCoordinator.ts";
import type { QueuedThreadMessage } from "../model/threadOutboxModel.ts";
import { createFollowUpQueue } from "./followUpQueue.ts";
import { createThreadOutbox } from "./threadOutbox.ts";
import { createThreadOutboxDrain } from "./threadOutboxDrain.ts";

const kv = {
  getItem: async () => null,
  setItem: async () => undefined,
  removeItem: async () => undefined,
};
const newCommandId = () => CommandId.make("command");
const unused = () => {
  throw new Error("Nothing is sent here.");
};

/** An outbox that only says what it was asked. */
function setup(readable = true) {
  const messages: QueuedThreadMessage[] = [];
  let read = () => {};
  const outbox = {
    ...createThreadOutbox({ kv, queueStore: createMessageQueueStore() }),
    hydrateThreadOutbox: async () => readable,
    whenStoredQueueRead: () => new Promise<void>((resolve) => (read = resolve)),
    retryStoredQueueRead: vi.fn(),
    listThreadOutboxMessages: () => messages,
    drainThreadOutbox: vi.fn(async () => undefined),
    nextThreadOutboxLimitReleaseAtMs: () => null,
    trackThreadOutboxLiveCauses: () => () => undefined,
    subscribeThreadOutbox: () => () => undefined,
  };
  const drain = createThreadOutboxDrain({
    outbox,
    followUps: createFollowUpQueue({
      kv,
      ensureEnvironmentApi: unused,
      newCommandId,
      isClaudeResumeReviewEnabled: () => false,
      enqueue: unused,
    }),
    ensureEnvironmentApi: unused,
    readConnection: () => null,
    retainThreadDetail: () => () => undefined,
    newCommandId,
    isClaudeResumeReviewEnabled: () => false,
    claudeCacheReview: { review: unused },
    confirmStopBackgroundWork: async () => false,
  });
  return { drain, messages, passes: outbox.drainThreadOutbox, read: () => read() };
}

let stop = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("runs for a Hub session's change only while a message waits", async () => {
  const { drain, messages, passes } = setup();
  let sessionChanged = () => {};
  vi.spyOn(mobileHostedConnectionsStore, "subscribe").mockImplementation((listener) => {
    sessionChanged = listener;
    return () => undefined;
  });
  stop = drain.start();
  await vi.advanceTimersByTimeAsync(0);
  passes.mockClear();
  sessionChanged();
  expect(passes).not.toHaveBeenCalled();
  messages.push({ environmentId: "studio", threadId: "t1" } as QueuedThreadMessage);
  sessionChanged();
  expect(passes).toHaveBeenCalledOnce();
});

it("delivers a stored queue that could only be read later", async () => {
  const { drain, passes, read } = setup(false);
  stop = drain.start();
  await vi.advanceTimersByTimeAsync(0);
  passes.mockClear();
  read();
  await vi.advanceTimersByTimeAsync(0);
  expect(passes).toHaveBeenCalledOnce();
});
