import { cn } from "~/lib/utils";
import { useAppSidebarCollapsed } from "../../../hooks/useAppSidebarCollapsed";
import { SidebarInset } from "../../ui/sidebar";
import { HubHomeOnDemand, preloadHubHome } from "./lazyHubHome";

/**
 * The hosted workspace's page at `/`: the Hub's home beside the thread sidebar.
 * Its own module so standard builds, which have no Hub, resolve it to the inert
 * `WorkspaceHome.standard` sibling (see `src/clientModeSeams.ts`).
 */
export function WorkspaceHome() {
  // With the sidebar collapsed the shell floats its controls over the top-left
  // corner; the page starts below them.
  const sidebarCollapsed = useAppSidebarCollapsed();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="app-content-surface min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-background">
        <div
          className={cn(
            "mx-auto w-full max-w-5xl px-6 pb-16 transition-[padding-top] duration-200 ease-linear motion-reduce:transition-none lg:px-8",
            sidebarCollapsed ? "pt-18" : "pt-10",
          )}
        >
          <HubHomeOnDemand frame="workspace" />
        </div>
      </div>
    </SidebarInset>
  );
}

/** For the `/` route's loader, so the page commits with its content. Never rejects. */
export function preloadWorkspaceHome(): Promise<void> {
  return preloadHubHome();
}
