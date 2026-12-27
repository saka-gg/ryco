import { isHostedHubMode } from "../env";
import { hostedHubController, hostedHubStore, useHostedHubStore } from "./state";

/**
 * The Hub account this app shows: the website's own session here, the desktop
 * app's in `./hubAccount.standard` (wired by `src/clientModeSeams.ts`).
 *
 * The surfaces about the account (home, apps, profile) read it through this
 * module and `./hubAccountApi`, so one set of them serves both apps. Light:
 * shared chrome imports it.
 */

export function readHubAccountId(): string | null {
  const state = hostedHubStore.getState();
  return state.accountStatus === "authenticated" ? (state.account?.id ?? null) : null;
}

/** The same, for effects that read the account once there is one. */
export function useHubAccountId(): string | null {
  return useHostedHubStore((state) =>
    state.accountStatus === "authenticated" ? (state.account?.id ?? null) : null,
  );
}

export function subscribeHubAccount(listener: () => void): () => void {
  return hostedHubStore.subscribe(listener);
}

/** What to call the account until its profile is read. */
export function useHubAccountDisplayName(): string | null {
  return useHostedHubStore((state) => state.account?.displayName ?? null);
}

/** Whether this app has a Hub account to show: the website always, the desktop app once signed in. */
export function useShowsHubAccount(): boolean {
  return isHostedHubMode();
}

/** The Hub's own address, for commands and links that name it. */
export function useHubOrigin(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}

/** The Hub says the session is over. */
export function expireHubAccountSession(): Promise<void> {
  return hostedHubController.expireSession();
}

/** The website reads its account again with every load. */
export function noteHubAccountUsername(_accountId: string, _username: string): void {}
