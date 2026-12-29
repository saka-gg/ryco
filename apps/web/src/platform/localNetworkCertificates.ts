import { linkedRecordAddresses } from "@ryco/client-runtime/connection";
import type { DesktopLocalNetworkCertificate } from "@ryco/contracts";
import type { SavedEnvironmentLinkedAddress } from "@ryco/contracts/saved-environment";

import { listLinkedDirectRecords } from "../environments/runtime/catalog";

/**
 * Tells desktop main which certificate each of the account's devices shows on
 * the local network (`DesktopBridge.setLocalNetworkCertificates`), before
 * anything is sent there. Main accepts exactly those, at exactly those
 * addresses; without it the connection does not come about.
 */

/** Certificates of links still being made, until their record names them. */
const linking = new Map<string, DesktopLocalNetworkCertificate>();
let told: string | null = null;
let telling: Promise<void> = Promise.resolve();

export function canPinLocalNetworkCertificates(): boolean {
  return globalThis.window?.desktopBridge?.setLocalNetworkCertificates !== undefined;
}

function certificateAt(
  address: SavedEnvironmentLinkedAddress,
): ReadonlyArray<DesktopLocalNetworkCertificate> {
  if (address.certificateSha256 === undefined) return [];
  try {
    return [
      {
        address: new URL(address.httpBaseUrl).hostname,
        certificateSha256: address.certificateSha256,
      },
    ];
  } catch {
    return [];
  }
}

const keyOf = (certificate: DesktopLocalNetworkCertificate) =>
  `${certificate.address} ${certificate.certificateSha256}`;

/** Names every linked device's certificates, and these. Rejects when main did not take them. */
export function pinLocalNetworkCertificates(
  addresses: ReadonlyArray<SavedEnvironmentLinkedAddress>,
): Promise<void> {
  for (const certificate of addresses.flatMap(certificateAt)) {
    linking.set(keyOf(certificate), certificate);
  }
  telling = telling.catch(() => undefined).then(tell);
  return telling;
}

/** Links were forgotten: their certificates are accepted no longer. */
export function forgetLocalNetworkCertificates(): Promise<void> {
  linking.clear();
  if (told === null) return Promise.resolve();
  telling = telling.catch(() => undefined).then(tell);
  return telling;
}

async function tell(): Promise<void> {
  const certificates = new Map(linking);
  for (const record of listLinkedDirectRecords()) {
    for (const certificate of linkedRecordAddresses(record).flatMap(certificateAt)) {
      certificates.set(keyOf(certificate), certificate);
    }
  }
  const next = [...certificates.keys()].toSorted().join("\n");
  if (next === told) return;
  const accepted = await globalThis.window?.desktopBridge?.setLocalNetworkCertificates?.([
    ...certificates.values(),
  ]);
  if (accepted !== true) throw new Error("The desktop app did not take the certificates.");
  told = next;
}
