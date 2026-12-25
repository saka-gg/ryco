type Subscribe = (listener: () => void) => () => void;

/** One subscription over several stores; the returned stop ends all of them. */
export function subscribeAll(sources: ReadonlyArray<Subscribe>, listener: () => void): () => void {
  const stops: Array<() => void> = [];
  const stopAll = () => {
    for (const stop of stops.splice(0)) stop();
  };
  try {
    for (const subscribe of sources) stops.push(subscribe(listener));
  } catch (error) {
    // Nobody gets a stop to call, so the ones that did open end here.
    stopAll();
    throw error;
  }
  return stopAll;
}

/** A value with listeners. */
export function createCell<Value>(initial: Value) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    write: (next: Value) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** One subscription for any number of listeners, held while there is one. */
export function createShared(subscribe: Subscribe): Subscribe {
  const listeners = new Set<() => void>();
  let stop: (() => void) | null = null;
  return (listener) => {
    // Its own entry: one function may listen twice.
    const entry = () => listener();
    listeners.add(entry);
    stop ??= subscribe(() => {
      for (const notify of [...listeners]) notify();
    });
    return () => {
      if (!listeners.delete(entry) || listeners.size > 0) return;
      stop?.();
      stop = null;
    };
  };
}

/** Calls `listener` every `intervalMs`, for values that change with time alone. */
export function every(intervalMs: number): Subscribe {
  return (listener) => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(() => {
        arm();
        listener();
      }, intervalMs);
    };
    arm();
    return () => clearTimeout(timer);
  };
}

/** Identical, or the same kind of collection holding identical members. */
function sameInput(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((member, index) => Object.is(member, right[index]))
    );
  }
  if (left instanceof Set) {
    return (
      right instanceof Set &&
      left.size === right.size &&
      [...left].every((member) => right.has(member))
    );
  }
  if (left instanceof Map) {
    return (
      right instanceof Map &&
      left.size === right.size &&
      [...left].every(([key, value]) => right.has(key) && Object.is(value, right.get(key)))
    );
  }
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        Object.is((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/**
 * Derives a value from inputs and keeps it while every input is identical, or
 * a shallowly equal array, map or record. A topic's `read` runs on every change
 * of the stores it listens to; this is what keeps a streamed token from
 * rebuilding a list it does not touch.
 */
export function derived<Inputs extends Readonly<Record<string, unknown>>, Value>(
  build: (inputs: Inputs, previous: Value | undefined) => Value,
): (inputs: Inputs) => Value {
  let last: { readonly inputs: Inputs; readonly value: Value } | null = null;
  return (inputs) => {
    if (last !== null) {
      const known = last.inputs;
      if (Object.keys(inputs).every((key) => sameInput(known[key], inputs[key]))) return last.value;
    }
    last = { inputs, value: build(inputs, last?.value) };
    return last.value;
  };
}
