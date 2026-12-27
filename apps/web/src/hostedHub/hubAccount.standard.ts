import {
  readDesktopWorkspaceState,
  subscribeDesktopWorkspaceState,
  useDesktopWorkspaceState,
} from "../platform/desktopWorkspace";

/**
 * `./hubAccount` outside the website: the account the desktop app is signed in
 * to. Its session lives in desktop main, which answers this window's requests
 * (`./hubAccountApi.standard`) and publishes who is signed in. A plain browser
 * on a node has neither, and reads as signed out.
 */
type Hosted = typeof import("./hubAccount");

const canAskHub = () =>
  typeof window !== "undefined" && window.desktopBridge?.hubAccount !== undefined;

const accountIdOf = (state: ReturnType<typeof readDesktopWorkspaceState>) =>
  state.status === "ready" && canAskHub() ? state.accountId : null;

export const readHubAccountId: Hosted["readHubAccountId"] = () =>
  accountIdOf(readDesktopWorkspaceState());

export const subscribeHubAccount: Hosted["subscribeHubAccount"] = subscribeDesktopWorkspaceState;

export const useHubAccountDisplayName: Hosted["useHubAccountDisplayName"] = () => null;

export const useShowsHubAccount: Hosted["useShowsHubAccount"] = () =>
  accountIdOf(useDesktopWorkspaceState()) !== null;

/** Main owns the session: asking it to read the directory again is what makes it notice. */
export const expireHubAccountSession: Hosted["expireHubAccountSession"] = async () => {
  await window.desktopBridge?.refreshDesktopWorkspaceCatalog?.().catch(() => undefined);
};
