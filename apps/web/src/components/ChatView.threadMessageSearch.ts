/** The thread message search's occurrences, merged from loaded messages and the server's results. */
import type { MessageId, OrchestrationThreadMessageSearchResult } from "@ryco/contracts";

import type { ThreadMessageSearchOccurrence } from "./chat/ThreadMessageSearch.logic";

/**
 * The search's occurrences: those in loaded messages, then one per server
 * result whose message is not loaded yet.
 */
export function mergeThreadMessageSearchOccurrences(
  loadedThreadMessageSearchOccurrences: ReadonlyArray<ThreadMessageSearchOccurrence>,
  serverThreadMessageSearchResults: ReadonlyArray<OrchestrationThreadMessageSearchResult>,
  threadMessageSearchQuery: string,
): ThreadMessageSearchOccurrence[] {
  const loadedMessageIds = new Set(
    loadedThreadMessageSearchOccurrences.map((occurrence) => occurrence.messageId),
  );
  const unloadedOccurrences: ThreadMessageSearchOccurrence[] = [];
  for (const result of serverThreadMessageSearchResults) {
    if (loadedMessageIds.has(result.messageId)) continue;
    unloadedOccurrences.push({
      id: `server:${result.messageId}`,
      messageId: result.messageId,
      occurrenceIndex: loadedThreadMessageSearchOccurrences.length + unloadedOccurrences.length,
      messageOccurrenceIndex: 0,
      start: 0,
      end: 0,
      text: threadMessageSearchQuery.trim(),
    });
  }
  return [...loadedThreadMessageSearchOccurrences, ...unloadedOccurrences];
}

const NO_THREAD_MESSAGE_SEARCH_OCCURRENCES: ReadonlyMap<
  MessageId,
  ReadonlyArray<ThreadMessageSearchOccurrence>
> = new Map();

/**
 * The open search's occurrences per message; none while the search is closed.
 * No occurrences is one shared map: the timeline's stable context holds it, and
 * a new empty map on every thread update would re-render every mounted row.
 */
export function groupThreadMessageSearchOccurrences(
  threadMessageSearchOccurrences: ReadonlyArray<ThreadMessageSearchOccurrence>,
  threadMessageSearchOpen: boolean,
): ReadonlyMap<MessageId, ReadonlyArray<ThreadMessageSearchOccurrence>> {
  if (!threadMessageSearchOpen || threadMessageSearchOccurrences.length === 0) {
    return NO_THREAD_MESSAGE_SEARCH_OCCURRENCES;
  }

  const byMessageId = new Map<MessageId, ThreadMessageSearchOccurrence[]>();
  for (const occurrence of threadMessageSearchOccurrences) {
    const existing = byMessageId.get(occurrence.messageId);
    if (existing) {
      existing.push(occurrence);
    } else {
      byMessageId.set(occurrence.messageId, [occurrence]);
    }
  }
  return byMessageId;
}
