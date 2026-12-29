import { preloadableLazy, useLazyComponentReady } from "../lib/preloadableLazy";

// Only the desktop app shows the account prompt, and only after its bridge
// confirms native sign-in is supported, so the prompt (with its relaunch
// confirmation dialog) loads on demand instead of with the first paint.
const LazyDesktopAccountConnect = preloadableLazy(() =>
  import("./DesktopAccountConnect").then((module) => module.DesktopAccountConnect),
);

/**
 * The desktop app's account prompt. `banner` is the one line above a signed-in
 * person's devices: shown only while this computer is missing from the account.
 */
export function DeferredDesktopAccountConnect(props: { readonly banner?: boolean }) {
  const ready = useLazyComponentReady(LazyDesktopAccountConnect, true, {
    onLoadError: (error) => console.warn("Desktop account prompt failed to load.", error),
  });
  return ready ? <LazyDesktopAccountConnect banner={props.banner === true} /> : null;
}
