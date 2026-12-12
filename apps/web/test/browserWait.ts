import { vi } from "vite-plus/test";

/** Base UI wraps focus from its guard on the next animation frame. A tab
 * that actually escaped the dialog should still fail the caller's assertion. */
export async function waitForFocusGuard(): Promise<void> {
  if (document.activeElement?.hasAttribute("data-base-ui-focus-guard")) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/**
 * `vi.waitFor` sized for the browser suites. Its 1 s default is shorter than a cold Vite
 * transform, a lazy chunk or a Playwright round trip on a loaded CI runner, so a wait that
 * passes in 2–7 s there fails at the default while the app is still on its way.
 */
export function browserWaitFor<T>(
  callback: () => T | Promise<T>,
  options: { readonly timeout?: number; readonly interval?: number } = {},
): Promise<T> {
  return vi.waitFor(callback, { timeout: 8_000, interval: 16, ...options });
}
