import { readAppRouter } from "../lib/routeChunkPreload";

/** `./hubNavigation` in the desktop app: ordinary routes of its own router. */
type Hosted = typeof import("./hubNavigation");

export const openHubPage: Hosted["openHubPage"] = (page) => {
  openAppAddress(page === "home" ? "/" : `/hub/${page}`);
};

export const openAppAddress: Hosted["openAppAddress"] = (pathname) => {
  void readAppRouter()?.navigate({ to: pathname });
};
