import { HubHomeOnDemand, preloadHubHome } from "./lazyHubHome";
import { WorkspaceHomePage } from "./WorkspaceHomePage";

/**
 * The page at `/` where there is a Hub: the website's always here, the desktop
 * app's in `./WorkspaceHome.standard` (wired by `src/clientModeSeams.ts`).
 */
export function WorkspaceHome() {
  return (
    <WorkspaceHomePage>
      <HubHomeOnDemand frame="workspace" />
    </WorkspaceHomePage>
  );
}

/** For the `/` route's loader, so the page commits with its content. Never rejects. */
export function preloadWorkspaceHome(): Promise<void> {
  return preloadHubHome();
}
