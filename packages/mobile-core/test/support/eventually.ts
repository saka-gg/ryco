import { vi } from "vite-plus/test";

/**
 * How long a condition may take before the test fails with its last error. It only has to be less
 * than the 60 s of a test: `vi.waitFor` gives up after 1 s, and a loaded machine takes longer than
 * that to import the parts a core loads when it starts.
 */
export const PATIENCE_MS = 30_000;

/**
 * Waits until `check` passes. For what the core says over the bridge use the client's `until`,
 * which looks at each message.
 */
export const eventually = <Value>(check: () => Value | Promise<Value>): Promise<Value> =>
  vi.waitFor(check, PATIENCE_MS);

/**
 * Lets everything run that is ready to run, before a test says that something did not happen. No
 * time passes: what waits for a timer or for the network is not covered.
 */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve));
}
