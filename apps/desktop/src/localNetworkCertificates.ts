/**
 * Lets the app's window reach the account's own devices on the local network
 * (`docs/environment-routes.md`, "The local network"): each serves TLS with a
 * certificate it made itself, and the window learned that certificate's
 * fingerprint from the device over the end-to-end encrypted relay.
 *
 * Only a private IPv4 address the window named may show such a certificate,
 * and only that very one. Every other host, and any other certificate at such
 * an address, stays Chromium's to judge.
 */
import type { DesktopLocalNetworkCertificate } from "@ryco/contracts";
import { isPrivateLanIpv4 } from "@ryco/shared/privateAddress";
import type { Session } from "electron";

/** Far above one account's devices and their addresses. */
const MAX_CERTIFICATES = 512;
const SHA256_BASE64URL = /^[A-Za-z0-9_-]{43}$/u;

const ACCEPT = 0;
const ASK_CHROMIUM = -3;

type VerifyProc = NonNullable<Parameters<Session["setCertificateVerifyProc"]>[0]>;

function decode(raw: unknown): ReadonlyArray<DesktopLocalNetworkCertificate> | null {
  if (!Array.isArray(raw) || raw.length > MAX_CERTIFICATES) return null;
  const certificates: DesktopLocalNetworkCertificate[] = [];
  for (const entry of raw as ReadonlyArray<unknown>) {
    if (typeof entry !== "object" || entry === null) return null;
    const { address, certificateSha256 } = entry as Partial<Record<string, unknown>>;
    if (typeof address !== "string" || !isPrivateLanIpv4(address)) return null;
    if (typeof certificateSha256 !== "string" || !SHA256_BASE64URL.test(certificateSha256)) {
      return null;
    }
    certificates.push({ address, certificateSha256 });
  }
  return certificates;
}

/** Electron writes a fingerprint as `sha256/` and padded base64. */
const fingerprintOf = (fingerprint: string): string | null =>
  fingerprint.startsWith("sha256/")
    ? fingerprint.slice(7).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "")
    : null;

export function createLocalNetworkCertificates(session: Pick<Session, "setCertificateVerifyProc">) {
  let accepted: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  const verify: VerifyProc = (request, callback) => {
    const fingerprint = fingerprintOf(request.certificate.fingerprint);
    callback(
      fingerprint !== null && accepted.get(request.hostname)?.has(fingerprint) === true
        ? ACCEPT
        : ASK_CHROMIUM,
    );
  };
  return {
    /** Replaces the accepted certificates; a list with anything else in it changes nothing. */
    replace(raw: unknown): boolean {
      const certificates = decode(raw);
      if (certificates === null) return false;
      const next = new Map<string, Set<string>>();
      for (const { address, certificateSha256 } of certificates) {
        const known = next.get(address);
        if (known) known.add(certificateSha256);
        else next.set(address, new Set([certificateSha256]));
      }
      accepted = next;
      // Chromium keeps its verdicts per certificate and host; setting the
      // procedure again drops them, so a device that was refused before its
      // certificate was known, or whose link was removed, is judged anew.
      session.setCertificateVerifyProc(next.size === 0 ? null : (...call) => verify(...call));
      return true;
    },
  };
}
