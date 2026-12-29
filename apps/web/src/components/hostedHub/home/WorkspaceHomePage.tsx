import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { isElectron } from "../../../env";
import { useAppSidebarCollapsed } from "../../../hooks/useAppSidebarCollapsed";
import { SidebarInset } from "../../ui/sidebar";

/**
 * The workspace's page at `/` for an account on the Hub: its home beside the
 * thread sidebar, on the website and in the desktop app.
 */
export function WorkspaceHomePage({ children }: { readonly children: ReactNode }) {
  // With the sidebar collapsed the shell floats its controls over the top-left
  // corner; the page starts below them.
  const sidebarCollapsed = useAppSidebarCollapsed();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      {/* The desktop window has no other title bar to be moved by. */}
      {isElectron ? (
        <div className="drag-region app-content-surface h-[52px] shrink-0 bg-background wco:h-[env(titlebar-area-height)]" />
      ) : null}
      <div className="app-content-surface min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-background">
        <div
          className={cn(
            "mx-auto w-full max-w-5xl px-6 pb-16 transition-[padding-top] duration-200 ease-linear motion-reduce:transition-none lg:px-8",
            isElectron ? "pt-3" : sidebarCollapsed ? "pt-18" : "pt-10",
          )}
        >
          {children}
        </div>
      </div>
    </SidebarInset>
  );
}
