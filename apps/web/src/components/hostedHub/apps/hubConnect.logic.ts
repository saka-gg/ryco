import type { HubAppClient } from "@ryco/contracts/hub-apps";

import type { HubAppsTranslator } from "../../../hostedHub/hubApps";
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
export function hubConnectIdentity(t: HubAppsTranslator, client: HubAppClient): HubConnectIdentity {
  const local = appOnThisComputer(client.host);
  return {
    name: client.name.trim() || (local === null ? client.host : t(`connect.unnamed.${local}`)),
    returnsTo: local === null ? client.host : t(`connect.returnsTo.${local}`),
    verifiedHost: client.identityHost,
    // An app on this computer proves nothing about itself, whichever website published its name.
    warning:
      local !== null
        ? { kind: "local", text: t("connect.warning.local") }
        : client.identityHost === null
          ? {
              kind: "unverified",
              text: t("connect.warning.unverified", { host: client.host }),
            }
          : null,
  };
}
