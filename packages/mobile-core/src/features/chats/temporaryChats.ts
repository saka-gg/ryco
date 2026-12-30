import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  selectEnvironmentState,
  useStore,
  type SidebarThreadOrStub,
} from "@ryco/client-runtime/state/threads";
import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";

import { lastingThreads } from "./model/lastingThreads.ts";

// A temporary chat (docs/temporary-chats.md) is deleted by its machine, and nothing of it may
// outlive it on this phone. These rules say what may be written down or shown outside the app.

/** Null while its machine has not said yet whether there is such a chat. */
export function isTemporaryChat(threadKey: string): boolean | null {
  const ref = parseScopedThreadKey(threadKey);
  if (!ref) return null;
  const { sidebarThreadSummaryById, threadShellById } = selectEnvironmentState(
    useStore.getState(),
    ref.environmentId,
  );
  // An open chat may be here before the list it is in.
  const thread = sidebarThreadSummaryById[ref.threadId] ?? threadShellById[ref.threadId];
  return thread ? thread.temporary !== undefined : null;
}

/**
 * Which chats' unsent work one place of the storage may hold: that of every chat known to be an
 * ordinary one. What is stored of a chat nobody knows yet stays, and nothing new joins it: it may
 * turn out to be temporary, and a chat that just went was.
 */
export function createUnsentWorkGate(isTemporary: (threadKey: string) => boolean | null) {
  /** Chats the storage holds something of. */
  let stored: ReadonlySet<string> = new Set();
  /** Chats whose work was left out of the last write. */
  let withheld: ReadonlySet<string> = new Set();
  const allows = (threadKey: string): boolean => {
    const temporary = isTemporary(threadKey);
    return temporary === null ? stored.has(threadKey) : !temporary;
  };
  return {
    allows,
    /** The storage was read, and holds these. */
    wasRead: (threadKeys: Iterable<string>): void => {
      stored = new Set([...stored, ...threadKeys]);
    },
    /** Of these chats the next write holds only the allowed ones. */
    write: (threadKeys: Iterable<string>): void => {
      const asked = [...new Set(threadKeys)];
      const written = asked.filter(allows);
      withheld = new Set(asked.filter((key) => !written.includes(key)));
      stored = new Set(written);
    },
    /** The last write would come out differently now: a chat was kept, or is known at last. */
    isOutdated: (): boolean =>
      [...withheld].some(allows) || [...stored].some((key) => isTemporary(key) === true),
  };
}

/**
 * The workspace as a surface outside the app may name or keep it: widgets, Live Activities, share
 * targets, Spotlight, Shortcuts and the app icon's menu outlive the app, and with it a temporary
 * chat. Build what such a surface shows from this.
 */
export function outsideTheApp<
  Source extends { readonly threads: ReadonlyArray<SidebarThreadOrStub> },
>(source: Source): Source {
  const threads = lastingThreads(source.threads);
  return threads === source.threads ? source : { ...source, threads };
}

/** The chats as a notification, which outlives them too, may name them: also as the start of another. */
export const namedInNotifications = <
  Chat extends { readonly title: string; readonly temporary?: unknown },
>(
  chats: ReadonlyArray<Chat>,
): ReadonlyArray<Chat> =>
  chats.map((chat) =>
    chat.temporary === undefined ? chat : { ...chat, title: TEMPORARY_THREAD_TITLE },
  );
