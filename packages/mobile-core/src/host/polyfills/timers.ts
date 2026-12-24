import type { NativeHost } from "../native.ts";
import type { ReportError } from "./errors.ts";

interface Timer {
  readonly callback: (...args: ReadonlyArray<unknown>) => void;
  readonly args: ReadonlyArray<unknown>;
  readonly intervalMs: number | null;
}

/** A 32-bit overflow would fire at once in a browser; this waits the longest time instead. */
const MAX_DELAY_MS = 2 ** 31 - 1;

const delayOf = (value: unknown): number => {
  const delay = Number(value);
  return delay > 0 ? Math.min(delay, MAX_DELAY_MS) : 0;
};

export function createTimers(
  host: Pick<NativeHost, "setTimer" | "clearTimer">,
  report: ReportError,
) {
  let nextId = 1;
  const timers = new Map<number, Timer>();

  const add = (timer: Timer, delayMs: number): number => {
    const id = nextId;
    nextId += 1;
    timers.set(id, timer);
    host.setTimer(id, delayMs);
    return id;
  };
  const clear = (id: unknown) => {
    if (typeof id === "number" && timers.delete(id)) host.clearTimer(id);
  };

  return {
    globals: {
      setTimeout: (callback: Timer["callback"], delay?: unknown, ...args: unknown[]) =>
        add({ callback, args, intervalMs: null }, delayOf(delay)),
      setInterval: (callback: Timer["callback"], delay?: unknown, ...args: unknown[]) => {
        const intervalMs = Math.max(1, delayOf(delay));
        return add({ callback, args, intervalMs }, intervalMs);
      },
      clearTimeout: clear,
      clearInterval: clear,
      // Effect's scheduler yields with it: a macrotask, never a microtask.
      setImmediate: (callback: Timer["callback"], ...args: unknown[]) =>
        add({ callback, args, intervalMs: null }, 0),
      clearImmediate: clear,
    },
    timerFired: (id: number) => {
      const timer = timers.get(id);
      if (timer === undefined) return;
      if (timer.intervalMs === null) timers.delete(id);
      try {
        timer.callback(...timer.args);
      } catch (error) {
        report(error);
      }
      if (timer.intervalMs !== null && timers.has(id)) host.setTimer(id, timer.intervalMs);
    },
  };
}
