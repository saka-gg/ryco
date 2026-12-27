import {
  APP_SIDEBAR_CHROME_INSET_TRANSITION_CLASS,
  COLLAPSED_APP_SIDEBAR_CHROME_INSET_CLASS,
} from "~/appChrome";
import { useAppSidebarCollapsed } from "~/hooks/useAppSidebarCollapsed";
import { cn } from "~/lib/utils";
import { SidebarInset } from "../../ui/sidebar";
import { HubNavLinks } from "./HubNav";

/**
 * `./HubPageFrame` in the desktop app: the page beside the thread sidebar, as
 * every page of the app, with the Hub's destinations in the window's title bar.
 */
export const HubPageFrame: typeof import("./HubPageFrame").HubPageFrame = ({
  current,
  children,
}) => {
  const sidebarCollapsed = useAppSidebarCollapsed();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="app-content-surface flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <header
          className={cn(
            "drag-region flex h-[52px] shrink-0 items-center border-border/60 border-b pr-3 wco:h-[env(titlebar-area-height)] sm:pr-5",
            APP_SIDEBAR_CHROME_INSET_TRANSITION_CLASS,
            sidebarCollapsed ? COLLAPSED_APP_SIDEBAR_CHROME_INSET_CLASS : "pl-3 sm:pl-5",
          )}
        >
          <nav aria-label="Hub">
            <HubNavLinks current={current} />
          </nav>
        </header>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
          <div className="mx-auto flex w-full max-w-5xl flex-col px-6 pt-8 pb-16 lg:px-8">
            {children}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
};
