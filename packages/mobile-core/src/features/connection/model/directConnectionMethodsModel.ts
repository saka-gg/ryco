import { englishConnectionText, type ConnectionText } from "../texts.ts";
import { directTransportLabel } from "./nodesModel.ts";

export type DirectConnectionMode = "url" | "lan" | "tailscale";

export interface DirectConnectionMethod {
  readonly id: DirectConnectionMode;
  readonly title: string;
  readonly detail: string;
}

export const directConnectionMethods = (t: ConnectionText): DirectConnectionMethod[] => [
  {
    id: "url",
    title: t("ui.pairingURL"),
    detail: t("pair.urlHint"),
  },
  {
    id: "lan",
    title: t("pair.lan"),
    detail: t("pair.lanHint"),
  },
  {
    id: "tailscale",
    title: t("pair.tail"),
    detail: t("pair.tailHint"),
  },
];
export const DIRECT_CONNECTION_METHODS: ReadonlyArray<DirectConnectionMethod> =
  directConnectionMethods(englishConnectionText);

export function canSubmitDirectConnection(input: {
  readonly mode: DirectConnectionMode;
  readonly pairingUrl: string;
  readonly host: string;
  readonly code: string;
}): boolean {
  if (input.mode === "url") return input.pairingUrl.trim().length > 0;
  return input.host.trim().length > 0 && input.code.trim().length > 0;
}

/**
 * Pairing a saved machine again starts from the address it was saved with, so
 * only the new pairing code is missing. The scheme stays: a LAN node usually
 * serves plain http, and a bare host would be read as https.
 */
export function directRepairPrefill(httpBaseUrl: string): {
  readonly mode: Exclude<DirectConnectionMode, "url">;
  readonly host: string;
} {
  const mode = directTransportLabel(httpBaseUrl) === "Tailscale · Direct" ? "tailscale" : "lan";
  try {
    const url = new URL(httpBaseUrl);
    const atRoot = url.pathname === "/" && url.search === "" && url.hash === "";
    return { mode, host: atRoot ? url.origin : httpBaseUrl };
  } catch {
    return { mode, host: httpBaseUrl };
  }
}
