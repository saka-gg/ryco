/**
 * What an answer or action on its way shows until the machine's own state says it: kept in the
 * core, so it outlives a card that scrolls away or a screen that closes. Memory only.
 */
export interface Overlay<Value> {
  readonly get: (key: string) => Value | undefined;
  /** `undefined` forgets the key. */
  readonly set: (key: string, value: Value | undefined) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Answered requests leave the chat and their entries behind: only the newest are kept. */
const MAX_ENTRIES = 200;

export function createOverlay<Value>(maxEntries = MAX_ENTRIES): Overlay<Value> {
  const values = new Map<string, Value>();
  const listeners = new Set<() => void>();
  return {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.delete(key);
      if (value !== undefined) values.set(key, value);
      if (values.size > maxEntries) values.delete(values.keys().next().value!);
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
