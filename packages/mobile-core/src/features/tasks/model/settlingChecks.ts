import type { TaskRowModel } from "./tasksListModel.ts";

/** How long a checked row stays in place, checked, before it moves to Done (or back). */
export const CHECK_SETTLE_MS = 420;

type CheckedRow = Pick<TaskRowModel, "key" | "done" | "readOnly">;

/**
 * Rows checked (or unchecked) that have not moved yet: each shows its new state at once and is
 * written after `CHECK_SETTLE_MS`, so a second tap in between takes the first back.
 */
export function createSettlingChecks<Row extends CheckedRow>(deps: {
  readonly write: (row: Row, done: boolean) => void;
  /** Called right before a row starts to move. */
  readonly onSettle?: () => void;
}) {
  let shown: ReadonlyMap<string, boolean> = new Map();
  const listeners = new Set<() => void>();
  const pending = new Map<
    string,
    { readonly timer: ReturnType<typeof setTimeout>; readonly write: () => void }
  >();
  const change = (key: string, checked: boolean | null) => {
    const next = new Map(shown);
    if (checked === null) next.delete(key);
    else next.set(key, checked);
    shown = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    /** Row key to the state it shows until it settles. */
    read: () => shown,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle: (row: Row): void => {
      if (row.readOnly) return;
      const next = !(shown.get(row.key) ?? row.done);
      const earlier = pending.get(row.key);
      if (earlier) clearTimeout(earlier.timer);
      const write = () => {
        if (next !== row.done) deps.write(row, next);
      };
      const timer = setTimeout(() => {
        pending.delete(row.key);
        deps.onSettle?.();
        change(row.key, null);
        write();
      }, CHECK_SETTLE_MS);
      pending.set(row.key, { timer, write });
      change(row.key, next);
    },
    /** Leaving the screen sends the checks still settling at once. */
    flush: (): void => {
      const waiting = [...pending.values()];
      pending.clear();
      shown = new Map();
      for (const { timer, write } of waiting) {
        clearTimeout(timer);
        write();
      }
      if (waiting.length > 0) for (const listener of [...listeners]) listener();
    },
  };
}
