import { navigateHub, navigateHubPathname } from "./hubRoutes";
import { openHostedHome } from "./nodeRouteOrchestrator";

/** The Hub pages the website and the desktop app both have. */
export type HubPageName = "home" | "apps" | "account" | "add-device";

/**
 * Opens one of them: on the website by its own address here, in the desktop app
 * under `/hub` (`./hubNavigation.standard`, wired by `src/clientModeSeams.ts`).
 */
export function openHubPage(page: HubPageName): void {
  switch (page) {
    case "home":
      openHostedHome();
      return;
    case "apps":
      navigateHub({ kind: "apps" });
      return;
    case "account":
      navigateHub({ kind: "account", section: "overview" });
      return;
    case "add-device":
      navigateHub({ kind: "nodes-enroll" });
  }
}

/** Opens an address of the app itself, such as its settings page. */
export function openAppAddress(pathname: string): void {
  navigateHubPathname(pathname);
}
