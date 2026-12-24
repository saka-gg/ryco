import { createStore } from "zustand/vanilla";

import {
  addOptimisticMessage,
  settleOptimisticMessages,
  updateOptimisticMessage,
  type OptimisticMessagesByThreadKey,
  type OptimisticUserMessage,
} from "../model/optimisticUserMessagesModel.ts";

export * from "../model/optimisticUserMessagesModel.ts";

// In memory only: a send that never got through is restored to the composer, and one that
// did is on the node. Nothing node-owned outlives the process here.
interface OptimisticUserMessagesState {
  readonly byThreadKey: OptimisticMessagesByThreadKey;
}

export const optimisticUserMessagesStore = createStore<OptimisticUserMessagesState>()(() => ({
  byThreadKey: {},
}));

function write(next: (state: OptimisticMessagesByThreadKey) => OptimisticMessagesByThreadKey) {
  const current = optimisticUserMessagesStore.getState().byThreadKey;
  const updated = next(current);
  if (updated !== current) optimisticUserMessagesStore.setState({ byThreadKey: updated });
}

export function addOptimisticUserMessage(threadKey: string, entry: OptimisticUserMessage): void {
  write((state) => addOptimisticMessage(state, threadKey, entry));
}

/** The node took the turn: the bubble waits for the echo. */
export function markOptimisticUserMessageDispatched(threadKey: string, messageId: string): void {
  write((state) =>
    updateOptimisticMessage(state, threadKey, messageId, (entry) =>
      entry.phase === "sending" ? { ...entry, phase: "dispatched" } : entry,
    ),
  );
}

/** Kept, hidden, for the screen to restore when it comes back. */
export function failOptimisticUserMessage(
  threadKey: string,
  messageId: string,
  error: string,
): void {
  write((state) =>
    updateOptimisticMessage(state, threadKey, messageId, (entry) => ({
      ...entry,
      phase: "failed",
      error,
    })),
  );
}

export function removeOptimisticUserMessage(threadKey: string, messageId: string): void {
  write((state) => updateOptimisticMessage(state, threadKey, messageId, () => null));
}

export function settleOptimisticUserMessages(
  threadKey: string,
  serverMessageIds: ReadonlySet<string>,
): void {
  write((state) => settleOptimisticMessages(state, threadKey, serverMessageIds));
}

/** Takes the thread's failed sends out of the store, oldest first. */
export function takeFailedOptimisticUserMessages(
  threadKey: string,
): ReadonlyArray<OptimisticUserMessage> {
  const failed = (optimisticUserMessagesStore.getState().byThreadKey[threadKey] ?? []).filter(
    (entry) => entry.phase === "failed",
  );
  for (const entry of failed) removeOptimisticUserMessage(threadKey, entry.message.id);
  return failed;
}

export function resetOptimisticUserMessagesForTests(): void {
  optimisticUserMessagesStore.setState({ byThreadKey: {} });
}
