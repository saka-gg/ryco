import { useEffect, useState } from "react";

import {
  readDesktopWorkspaceState,
  subscribeDesktopWorkspaceState,
  useDesktopWorkspaceState,
} from "../platform/desktopWorkspace";
import {
  forgetHubAccount,
  rememberHubAccount,
  useRememberedHubAccount,
} from "./rememberedHubAccount";

/**
 * `./hubAccount` outside the website: the account the desktop app is signed in
 * to. Its session lives in desktop main, which answers this window's requests
 * (`./hubAccountApi.standard`) and publishes who is signed in. A plain browser
 * on a node has neither, and reads as signed out.
 */
type Hosted = typeof import("./hubAccount");

const canAskHub = () =>
  typeof window !== "undefined" && window.desktopBridge?.hubAccount !== undefined;

subscribeDesktopWorkspaceState(() => {
  const { status, sessionKnown } = readDesktopWorkspaceState();
  if (status === "signed-out" && sessionKnown === true) forgetHubAccount();
});

const accountIdOf = (state: ReturnType<typeof readDesktopWorkspaceState>) =>
  state.status === "ready" && canAskHub() ? state.accountId : null;

export const readHubAccountId: Hosted["readHubAccountId"] = () =>
  accountIdOf(readDesktopWorkspaceState());

export const useHubAccountId: Hosted["useHubAccountId"] = () =>
  accountIdOf(useDesktopWorkspaceState());

export const subscribeHubAccount: Hosted["subscribeHubAccount"] = subscribeDesktopWorkspaceState;

export const useHubAccountDisplayName: Hosted["useHubAccountDisplayName"] = () => {
  const username = useRememberedHubAccount()?.username ?? null;
  return username === null ? null : `@${username}`;
};

export const useShowsHubAccount: Hosted["useShowsHubAccount"] = () => {
  const signedIn = accountIdOf(useDesktopWorkspaceState()) !== null;
  const remembered = useRememberedHubAccount() !== null;
  return signedIn || (remembered && canAskHub());
};

/** Main knows it: this window was served by the computer's own server. */
export const useHubOrigin: Hosted["useHubOrigin"] = () => {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    let current = true;
    void window.desktopBridge
      ?.getHubLaunchConfig()
      .then((config) => {
        if (current && config.origin !== null) setOrigin(config.origin);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return origin;
};

/** Main owns the session: asking it to read the directory again is what makes it notice. */
export const expireHubAccountSession: Hosted["expireHubAccountSession"] = async () => {
  await window.desktopBridge?.refreshDesktopWorkspaceCatalog?.().catch(() => undefined);
};

/** The app keeps the handle for its next launch (`./rememberedHubAccount`). */
export const noteHubAccountUsername: Hosted["noteHubAccountUsername"] = (accountId, username) =>
  rememberHubAccount(accountId, { username });
