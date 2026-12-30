import {
  isDelegatedThreadLineage,
  type SidebarThreadOrStub,
} from "@ryco/client-runtime/state/threads";

import { savableThreads } from "./savableHomeChats.ts";

const keyOf = (environmentId: string, threadId: string) => `${environmentId}:${threadId}`;

/**
 * The threads that may be shown outside the app: on a widget, a card, the icon or in Shortcuts.
 * What is written there outlives a temporary chat, so none of them is in it, nor the threads its
 * agent started, which go with it. What is left says nothing of them, by the one rule of what may
 * be saved. The same array when there is none.
 */
export function lastingThreads(
  threads: ReadonlyArray<SidebarThreadOrStub>,
): ReadonlyArray<SidebarThreadOrStub> {
  if (!threads.some((thread) => thread.temporary !== undefined)) return threads;
  const byKey = new Map(threads.map((thread) => [keyOf(thread.environmentId, thread.id), thread]));
  const goes = (thread: SidebarThreadOrStub): boolean => {
    const seen = new Set<SidebarThreadOrStub>();
    let current: SidebarThreadOrStub | undefined = thread;
    while (current !== undefined && !seen.has(current)) {
      if (current.temporary !== undefined) return true;
      seen.add(current);
      const lineage: SidebarThreadOrStub["lineage"] = current.lineage;
      current = isDelegatedThreadLineage(lineage)
        ? byKey.get(keyOf(current.environmentId, lineage.parentThreadId))
        : undefined;
    }
    return false;
  };
  // Those it started are left out while their links still say so.
  const started = new Set(
    threads.filter((thread) => thread.temporary === undefined && goes(thread)),
  );
  return savableThreads(threads.filter((thread) => !started.has(thread)));
}
