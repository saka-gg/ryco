import type { EnvironmentId } from "@ryco/contracts";

/** `cwd` null: any folder of the machine. */
type Listener = (environmentId: EnvironmentId, cwd: string | null) => void;

/** Which folders the agents' turns changed files in, from the connections to who shows files. */
export function createCheckoutChanges() {
  const listeners = new Set<Listener>();
  return {
    notify: ((environmentId, cwd) => {
      for (const listener of [...listeners]) listener(environmentId, cwd);
    }) satisfies Listener,
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type CheckoutChanges = ReturnType<typeof createCheckoutChanges>;
