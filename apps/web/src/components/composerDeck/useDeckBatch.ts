// FILE: useDeckBatch.ts
// Purpose: Which agents and chats the line speaks of: those that run, and those that just did.
// Layer: Composer
// Exports: useDeckBatch

import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import { EMPTY_BATCH, LINGER_MS, nextBatch } from "./deck.logic";

interface BatchItem {
  readonly id: string;
  /** Runs, waits for the reader, or failed. */
  readonly live: boolean;
}

export function useDeckBatch<T extends BatchItem>(
  items: ReadonlyArray<T>,
  held: boolean,
): ReadonlyArray<T> {
  const [batch, setBatch] = useState(EMPTY_BATCH);
  const settle = useEffectEvent(() =>
    setBatch((current) =>
      nextBatch(current, {
        known: items.map((item) => item.id),
        live: new Set(items.filter((item) => item.live).map((item) => item.id)),
        held,
        now: Date.now(),
      }),
    ),
  );
  const key = items.map((item) => `${item.id}${item.live ? "+" : "-"}`).join(" ");
  // Before paint, so something that starts is on the line in the same frame.
  useLayoutEffect(() => settle(), [key, held]);
  const { doneAt } = batch;
  useEffect(() => {
    if (doneAt === null || held) return;
    const timer = window.setTimeout(settle, Math.max(0, doneAt + LINGER_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [doneAt, held]);
  return batch.ids.flatMap((id) => items.find((item) => item.id === id) ?? []);
}
