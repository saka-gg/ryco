import type { HubAppClient } from "@ryco/contracts/hub-apps";

import { appOnThisComputer, CURSOR_REDIRECT_HOST } from "./hubAppDisplay.logic";

/**
 * Whether the browser may follow where the Hub sends it after an answer. The Hub
 * checked the address against what the app registered; this is the page's own
 * check, so that no answer can make it open anything but a web page or Cursor.
 */
export function isAllowedConnectRedirect(redirectUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    return false;
  }
  if (url.protocol === "https:" || url.protocol === "http:") return url.hostname !== "";
  return url.protocol === "cursor:" && url.host === CURSOR_REDIRECT_HOST;
}

export interface HubConnectIdentity {
  /** What the app calls itself, or its host when it says nothing. */
  readonly name: string;
  /** Where the sign-in goes back to, in words. */
  readonly returnsTo: string;
  /** A website vouches for the app's name. */
  readonly verifiedHost: string | null;
  readonly warning: { readonly kind: "local" | "unverified"; readonly text: string } | null;
}

/** Who is asking, saying only what the Hub can vouch for (`HubAppClient`). */
export function hubConnectIdentity(client: HubAppClient): HubConnectIdentity {
  const local = appOnThisComputer(client.host);
  const name =
    client.name.trim() ||
    (local === null ? client.host : `${local.charAt(0).toUpperCase()}${local.slice(1)}`);
  return {
    name,
    returnsTo: local ?? client.host,
    verifiedHost: client.identityHost,
    // An app on this computer proves nothing about itself, whichever website published its name.
    warning:
      local !== null
        ? {
            kind: "local",
            text: "This app runs on your computer. Continue only if you just started this yourself.",
          }
        : client.identityHost === null
          ? {
              kind: "unverified",
              text: `Ryco can't verify this app's name. Continue only if you trust ${client.host} and just started this yourself.`,
            }
          : null,
  };
}
