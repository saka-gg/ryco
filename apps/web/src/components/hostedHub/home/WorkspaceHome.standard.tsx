import { preloadableLazy, useLazyComponentReady } from "../../../lib/preloadableLazy";

/** Off boot: a launch onto a thread never needs it. */
const LazyDesktopHome = preloadableLazy(() =>
  import("../desktopHubPages").then((module) => module.DesktopHome),
);

/** `./WorkspaceHome` in the desktop app; no other standard client asks for it. */
export function WorkspaceHome() {
  return useLazyComponentReady(LazyDesktopHome, true) ? <LazyDesktopHome /> : null;
}

export const preloadWorkspaceHome: typeof import("./WorkspaceHome").preloadWorkspaceHome =
  LazyDesktopHome.preload;
