import { createThreadSelectorByRef, useStore } from "@ryco/client-runtime/state/threads";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import type { TopicSource } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { voiceContract } from "./contract.ts";
import { shouldTickStreamHaptic, streamingReply } from "./model/streamHaptics.ts";

/**
 * Counts the ticks of an open chat's arriving reply. What is there when it opens only sets the
 * mark, so opening a chat in the middle of a reply is silent.
 */
export function streamTicksTopic(
  core: Pick<PhoneCore, "platform" | "preferences">,
  chat: { readonly environmentId: string; readonly threadId: string },
  /** The microphone would hear every tick. */
  isDictating: () => boolean,
): TopicSource<(typeof voiceContract)["topics"]["streamTicks"]> {
  const selectThread = createThreadSelectorByRef(
    scopeThreadRef(EnvironmentId.make(chat.environmentId), ThreadId.make(chat.threadId)),
  );
  let count = 0;
  return {
    read: () => ({ state: { count }, lists: {} }),
    subscribe: (changed) => {
      let messages = selectThread(useStore.getState())?.messages;
      let previous = messages ? streamingReply(messages) : null;
      let lastTickAt = 0;
      return useStore.subscribe((state) => {
        const next = selectThread(state)?.messages;
        // The store changes with every word of every chat.
        if (next === messages || next === undefined) return;
        const isFirst = messages === undefined;
        messages = next;
        const latest = streamingReply(next);
        const now = Date.now();
        const ticks =
          !isFirst &&
          !isDictating() &&
          core.preferences.isStreamHapticsEnabled() &&
          core.platform.appLifecycle.isForeground() &&
          shouldTickStreamHaptic({ previous, latest, lastTickAt, now });
        previous = latest;
        if (!ticks) return;
        lastTickAt = now;
        count += 1;
        changed();
      });
    },
  };
}
