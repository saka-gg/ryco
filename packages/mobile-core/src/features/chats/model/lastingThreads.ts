import {
  isDelegatedThreadLineage,
  type SidebarThreadOrStub,
} from "@ryco/client-runtime/state/threads";

const keyOf = (environmentId: string, threadId: string) => `${environmentId}:${threadId}`;

/**
 * The threads that may be shown outside the app: on a widget, a card, the icon or in Shortcuts.
 * What is written there outlives a temporary chat, so none of them is in it, nor the threads its
 * agent started, which go with it and name it. The same array when there is none.
 */
export function lastingThreads<Thread extends SidebarThreadOrStub>(
  threads: ReadonlyArray<Thread>,
): ReadonlyArray<Thread> {
  if (!threads.some((thread) => thread.temporary !== undefined)) return threads;
  const byKey = new Map(threads.map((thread) => [keyOf(thread.environmentId, thread.id), thread]));
  const goes = (thread: Thread): boolean => {
    const seen = new Set<Thread>();
    let current: Thread | undefined = thread;
    while (current !== undefined && !seen.has(current)) {
      if (current.temporary !== undefined) return true;
      seen.add(current);
      const lineage: Thread["lineage"] = current.lineage;
      current = isDelegatedThreadLineage(lineage)
        ? byKey.get(keyOf(current.environmentId, lineage.parentThreadId))
        : undefined;
    }
    return false;
  };
  return threads.filter((thread) => !goes(thread));
}
