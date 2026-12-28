import { navigateHub, navigateHubPathname } from "./hubRoutes";
import { openHostedHome } from "./nodeRouteOrchestrator";

/** The Hub's pages. `connections` is the desktop app's: a browser reaches every device over the Hub. */
export type HubPageName = "home" | "apps" | "connections" | "account" | "add-device";

/** The ones in the Hub's own navigation, in their order. */
export const HUB_NAVIGATION: ReadonlyArray<HubPageName> = ["home", "apps", "account"];

/**
 * Opens one of them: on the website by its own address here, in the desktop app
 * under `/hub` (`./hubNavigation.standard`, wired by `src/clientModeSeams.ts`).
 */
export function openHubPage(page: HubPageName): void {
  switch (page) {
    case "home":
    case "connections":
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
