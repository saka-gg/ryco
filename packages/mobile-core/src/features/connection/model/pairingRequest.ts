import { connectionText } from "../texts.ts";
import { resolveRemotePairingTarget } from "@ryco/client-runtime/connection";

import { extractPairingToken, extractPairingUrlFromQrPayload } from "./pairing.ts";
import { directTransportLabel } from "./nodesModel.ts";

/** What a pairing link, a scanned code or a typed host and code ask this phone to do. */
export interface PairingRequest {
  readonly httpBaseUrl: string;
  /** The one-time token. It stays in the core and goes to the machine only. */
  readonly credential: string;
  /** `host[:port]`, as the address parser reads it: what is shown is what is dialed. */
  readonly host: string;
  /** The same with its scheme: `http://studio.local:3773`. */
  readonly address: string;
  /** "LAN · Direct", "Tailscale · Direct" or "Direct". */
  readonly reach: ReturnType<typeof directTransportLabel>;
  /** The link's own address is another one than the machine it names. */
  readonly namesAnother: boolean;
}

export class InvalidPairingLinkError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "InvalidPairingLinkError";
  }
}

/** The address without its trailing slash, as people read it. */
export const readableAddress = (httpBaseUrl: string): string => httpBaseUrl.replace(/\/$/u, "");

function requestAt(host: string, credential: string, invalid: string): PairingRequest {
  let httpBaseUrl: string;
  let url: URL;
  try {
    ({ httpBaseUrl } = resolveRemotePairingTarget(
      { host, pairingCode: credential },
      "https://ryco.invalid",
      {
        readPairingToken: () => null,
        readHostedPairingRequest: () => null,
      },
    ));
    url = new URL(httpBaseUrl);
  } catch (error) {
    throw new InvalidPairingLinkError(invalid, error);
  }
  // `http://studio.local@elsewhere.com` reads like one machine and dials another.
  const disguised = url.username !== "" || url.password !== "";
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.host === "" || disguised) {
    throw new InvalidPairingLinkError(invalid);
  }
  return {
    httpBaseUrl,
    credential,
    host: url.host,
    address: readableAddress(httpBaseUrl),
    reach: directTransportLabel(httpBaseUrl),
    namesAnother: false,
  };
}

/**
 * Reads a pairing link or the text of a QR code: a machine's own link
 * (`<address>/pair#token=…`), one that names the machine in `host`
 * (`<any>://…/pair?host=<address>#token=…`), or either wrapped in an app link.
 */
export function readPairingLink(link: string): PairingRequest {
  let url: URL;
  let credential: string | null;
  try {
    const pairingUrl = extractPairingUrlFromQrPayload(link);
    url = new URL(pairingUrl);
    credential = extractPairingToken(pairingUrl);
  } catch (error) {
    throw new InvalidPairingLinkError(connectionText()("pair.badLink"), error);
  }
  if (credential === null) throw new InvalidPairingLinkError(connectionText()("pair.badLink"));
  const named = url.searchParams.get("host")?.trim() ?? "";
  // Only http and https name a machine themselves; the check on userinfo needs the whole link.
  if (named === "" && (url.username !== "" || url.password !== "")) {
    throw new InvalidPairingLinkError(connectionText()("pair.badLink"));
  }
  const request = requestAt(
    named === "" ? url.toString() : named,
    credential,
    connectionText()("pair.badLink"),
  );
  const web = url.protocol === "http:" || url.protocol === "https:";
  return { ...request, namesAnother: web && url.host !== request.host };
}

/** Reads a typed address and pairing code. An address without a scheme is https. */
export function readPairingAddress(host: string, code: string): PairingRequest {
  if (code.trim() === "") throw new InvalidPairingLinkError(connectionText()("pair.enterCode"));
  return requestAt(host, code.trim(), connectionText()("pair.badAddress"));
}
