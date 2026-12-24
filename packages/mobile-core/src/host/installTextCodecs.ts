import type { NativeHost } from "./native.ts";
import { createTextCodecs } from "./polyfills/text.ts";

/**
 * Runs for its side effect, before `polyfills/install.ts` is even loaded: the
 * URL parser that one imports makes a `TextEncoder` while it is evaluated.
 */
const scope = globalThis as unknown as Record<string, unknown> & {
  readonly __rycoHost?: NativeHost;
};
if (scope.__rycoHost === undefined) {
  throw new Error("The native host did not install __rycoHost before evaluating the core.");
}

export const nativeHost: NativeHost = scope.__rycoHost;
for (const [name, value] of Object.entries(createTextCodecs(nativeHost))) {
  scope[name] ??= value;
}
