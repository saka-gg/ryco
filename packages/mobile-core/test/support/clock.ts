import { vi } from "vite-plus/test";

interface Timer {
  readonly callback: () => void;
  readonly every: number | null;
  dueAt: number;
  handle?: ReturnType<typeof setTimeout>;
}

/**
 * The clock of a phone that can be suspended. Time passes as ever, until `skip` lets much of it
 * pass at once in which nothing ran: every timer that became due fires late, right after, in the
 * order they were due. Install it before the core loads.
 */
export function installSuspendableClock() {
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  const realNow = Date.now.bind(Date);
  const timers = new Map<number, Timer>();
  let skipped = 0;
  let nextId = 1;
  const now = () => realNow() + skipped;

  const arm = (id: number, timer: Timer) => {
    timer.handle = start(
      () => {
        if (timer.every === null) timers.delete(id);
        else {
          timer.dueAt = now() + timer.every;
          arm(id, timer);
        }
        timer.callback();
      },
      Math.max(0, timer.dueAt - now()),
    );
  };
  const add = (
    every: boolean,
    callback: (...args: ReadonlyArray<unknown>) => void,
    delay = 0,
    args: ReadonlyArray<unknown>,
  ) => {
    const id = nextId++;
    const ms = Math.max(every ? 1 : 0, Number(delay) || 0);
    const timer: Timer = {
      callback: () => callback(...args),
      every: every ? ms : null,
      dueAt: now() + ms,
    };
    timers.set(id, timer);
    arm(id, timer);
    // What Node's own answer offers beside its identity.
    return {
      [Symbol.toPrimitive]: () => id,
      id,
      ref() {
        return this;
      },
      unref() {
        return this;
      },
      hasRef: () => true,
    };
  };
  const clear = (timer: unknown) => {
    const id = typeof timer === "object" && timer !== null ? (timer as { id?: number }).id : timer;
    const known = timers.get(id as number);
    if (known === undefined) return;
    stop(known.handle);
    timers.delete(id as number);
  };
  type Callback = (...args: ReadonlyArray<unknown>) => void;
  vi.stubGlobal("setTimeout", (callback: Callback, delay?: number, ...args: unknown[]) =>
    add(false, callback, delay, args),
  );
  vi.stubGlobal("setInterval", (callback: Callback, delay?: number, ...args: unknown[]) =>
    add(true, callback, delay, args),
  );
  vi.stubGlobal("clearTimeout", clear);
  vi.stubGlobal("clearInterval", clear);
  const clock = vi.spyOn(Date, "now").mockImplementation(now);
  return {
    skip: (ms: number, timersToo = true) => {
      skipped += ms;
      if (!timersToo) {
        for (const timer of timers.values()) timer.dueAt += ms;
        return;
      }
      const inOrder = [...timers].toSorted(([, a], [, b]) => a.dueAt - b.dueAt);
      for (const [id, timer] of inOrder) {
        stop(timer.handle);
        arm(id, timer);
      }
    },
    restore: () => clock.mockRestore(),
  };
}
