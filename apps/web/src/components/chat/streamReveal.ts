// FILE: streamReveal.ts
// Purpose: How far each message that arrived while a thread is open has been revealed. A
//          message's row mounts more than once (it moves when its turn settles, the list
//          unmounts it when scrolled away), and its text often lands whole, already complete:
//          the reveal belongs to the message, not to the component that shows it.
// Layer: Chat timeline
// Exports: StreamRevealLedger, useStreamRevealLedger

import type { MessageId } from "@ryco/contracts";
import { useEffect, useState } from "react";

import type { TextReveal } from "../../hooks/useSmoothStreamedText";
import type { TimelineEntry } from "../../session-logic";

/**
 * A message that has been here longer than this when its row first mounts arrived out of view:
 * scrolling to it shows it as it is.
 */
const FRESH_MS = 1_000;

export class StreamRevealLedger {
  /** When each message was first seen; before the thread's live content is in, "long ago". */
  private readonly arrivedAt = new Map<MessageId, number>();
  /** Characters shown of each message whose reveal is not over. */
  private readonly shown = new Map<MessageId, number>();
  private readonly listeners = new Set<() => void>();
  private armed = false;
  /** Creation time of the newest reply seen: loaded history is older, so it is not new. */
  private newestCreatedAt = "";

  /** Notes the messages that are here. Those of a thread's first live content are not new. */
  observe(entries: ReadonlyArray<TimelineEntry>, live: boolean, nowMs = Date.now()): void {
    let newest = this.newestCreatedAt;
    for (const entry of entries) {
      if (entry.kind !== "message" || entry.message.role !== "assistant") continue;
      const { id, createdAt } = entry.message;
      if (createdAt > newest) newest = createdAt;
      if (this.arrivedAt.has(id)) continue;
      this.arrivedAt.set(id, this.isNew(createdAt) ? nowMs : Number.NEGATIVE_INFINITY);
    }
    this.newestCreatedAt = newest;
    this.armed ||= live;
  }

  private isNew(createdAt: string): boolean {
    return this.armed && createdAt >= this.newestCreatedAt;
  }

  /** Whether the message still has words to show or fade in. */
  isRevealing(id: MessageId): boolean {
    return this.shown.has(id);
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The reveal of one message, for `ChatMarkdown`. */
  revealOf(id: MessageId, createdAt: string): TextReveal {
    return {
      openAt: (textLength) => {
        const resumed = this.shown.get(id);
        if (resumed !== undefined) return resumed;
        const arrivedAt = this.arrivedAt.get(id);
        const fresh =
          arrivedAt === undefined ? this.isNew(createdAt) : Date.now() - arrivedAt < FRESH_MS;
        if (!fresh) return textLength;
        this.shown.set(id, 0);
        return 0;
      },
      onShown: (count) => {
        this.shown.set(id, count);
      },
      onDone: () => {
        // Seen in full once: a later mount shows it as it is.
        this.arrivedAt.set(id, Number.NEGATIVE_INFINITY);
        if (!this.shown.delete(id)) return;
        for (const listener of this.listeners) listener();
      },
    };
  }
}

/** One thread view's ledger, kept up to date with the messages it holds. */
export function useStreamRevealLedger(
  entries: ReadonlyArray<TimelineEntry>,
  live: boolean,
): StreamRevealLedger {
  const [ledger] = useState(() => new StreamRevealLedger());
  // After the rows' own mount: a message still unknown then arrived in this very update.
  useEffect(() => ledger.observe(entries, live), [entries, ledger, live]);
  return ledger;
}
