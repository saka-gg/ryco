// First: the modules below use the text codecs it installs while they load.
import { nativeHost } from "./installTextCodecs.ts";
import type { GlobalsCallbacks } from "./native.ts";
import { installHostGlobals } from "./polyfills/install.ts";

/**
 * Runs for its side effect, and must stay `entry.ts`'s first import: modules of
 * the runtime read `TextEncoder`, timers and `URL` while they are evaluated.
 */
export const hostCallbacks: GlobalsCallbacks = installHostGlobals(
  globalThis as unknown as Record<string, unknown>,
  nativeHost,
);

export { nativeHost };
