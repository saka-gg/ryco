import { readAppRouter } from "../lib/routeChunkPreload";
import { useSettingsDialogStore } from "../settingsDialogStore";

/**
 * `./hubNavigation` in the desktop app: home is the workspace's own, and
 * everything else about the account is in settings, beside what it belongs to.
 */
type Hosted = typeof import("./hubNavigation");

/** The website's bar, which this app does not have. */
export const HUB_NAVIGATION: Hosted["HUB_NAVIGATION"] = [];

export const openHubPage: Hosted["openHubPage"] = (page) => {
  if (page === "home") openAppAddress("/");
  else useSettingsDialogStore.getState().openSettings(page);
};

export const openAppAddress: Hosted["openAppAddress"] = (pathname) => {
  void readAppRouter()?.navigate({ to: pathname });
};
