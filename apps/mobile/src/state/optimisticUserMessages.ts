import { useStore as useZustandStore } from "zustand";

import {
  optimisticUserMessagesStore,
  type OptimisticUserMessage,
} from "@ryco/mobile-core/features/composer/delivery/optimisticUserMessages";

export * from "@ryco/mobile-core/features/composer/delivery/optimisticUserMessages";

const NO_MESSAGES: ReadonlyArray<OptimisticUserMessage> = [];

export function useOptimisticUserMessages(threadKey: string): ReadonlyArray<OptimisticUserMessage> {
  return useZustandStore(
    optimisticUserMessagesStore,
    (state) => state.byThreadKey[threadKey] ?? NO_MESSAGES,
  );
}

/** Whether the message is a send the node has not echoed yet (the timeline's pending style). */
export function useIsOptimisticUserMessage(threadKey: string, messageId: string): boolean {
  return useZustandStore(
    optimisticUserMessagesStore,
    (state) =>
      state.byThreadKey[threadKey]?.some(
        (entry) => entry.message.id === messageId && entry.phase !== "failed",
      ) ?? false,
  );
}
