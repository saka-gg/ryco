/**
 * Standard-build stand-in for `./WorkspaceHome` (wired by
 * `src/clientModeSeams.ts`): only hosted-hub builds have a Hub home, and the
 * `/` route asks for it only in one, so this renders and loads nothing.
 */
type Hosted = typeof import("./WorkspaceHome");

export const WorkspaceHome: (...args: Parameters<Hosted["WorkspaceHome"]>) => null = () => null;

export const preloadWorkspaceHome: Hosted["preloadWorkspaceHome"] = () => Promise.resolve();
