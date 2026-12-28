import type { EnvironmentId } from "@ryco/contracts";
import {
  isManuallyPairedEnvironment,
  linkedAccessAddresses,
  resolveHubLinkedDirectTarget,
} from "@ryco/client-runtime/connection";
import { proveDirectRouteIdentity } from "@ryco/client-runtime/connection/directRouteIdentity";

import { fetchRemoteEnvironmentDescriptor } from "../environments/remote/api";
import { requestWebDirectRouteIdentityProof } from "./directRouteIdentityRequest";
import {
  addSavedEnvironment,
  connectDesktopWorkspaceEnvironment,
  listSavedEnvironmentRecords,
} from "../environments/runtime";
import {
  useSavedEnvironmentRegistryStore,
  type SavedEnvironmentRecord,
} from "../environments/runtime/catalog";
import type { DesktopHubLinkOutcome } from "./desktopHubLinkedDirectAccess";
import { desktopNodeRouteOrder } from "./desktopHubLinkedRoutes";
import {
  canPinLocalNetworkCertificates,
  pinLocalNetworkCertificates,
} from "./localNetworkCertificates";

const DEVICE_LABEL = "Ryco Desktop";

/**
 * Ask the machine over the Hub for a one-time code, find the address that
 * answers as the machine and proves its identity key, and save the link
 * (`desktopHubLinkedDirectAccess.ts`).
 */
export async function linkDesktopMachine(
  machine: {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  },
  /** False once the links were forgotten meanwhile: nothing is saved then. */
  stillWanted: () => boolean = () => true,
): Promise<DesktopHubLinkOutcome> {
  const connection = await connectDesktopWorkspaceEnvironment(machine, stillWanted);
  const pins = canPinLocalNetworkCertificates();
  const access = await connection.client.server.issueLinkedDirectAccess({
    deviceLabel: DEVICE_LABEL,
    ...(pins ? { localNetwork: true } : {}),
  });
  if (access.kind !== "issued") return "no-direct-endpoint";
  // A machine the user paired by hand stays theirs: an environment of its own.
  if (isManuallyPairedEnvironment(listSavedEnvironmentRecords(), access.environmentId)) {
    return "already-paired";
  }
  if (access.nodeIdentityPublicKey === undefined) return "node-update-required";
  // The verifier loads here, not with the app: only linking and routes use it.
  const { proveDirectRouteIdentity } =
    await import("@ryco/client-runtime/connection/directRouteIdentity");
  const target = await resolveHubLinkedDirectTarget({
    access,
    fetchDescriptor: (httpBaseUrl) => fetchRemoteEnvironmentDescriptor({ httpBaseUrl }),
    proveIdentity: (input) =>
      proveDirectRouteIdentity({ ...input, requestProof: requestWebDirectRouteIdentityProof }),
    order: desktopNodeRouteOrder(machine.environmentId),
    ...(pins ? { pinCertificates: pinLocalNetworkCertificates } : {}),
  });
  if (target === null) return "unreachable";
  if (!stillWanted()) throw new Error("Direct access was removed while it was added.");
  await addSavedEnvironment({
    label: machine.label,
    host: target.httpBaseUrl,
    pairingCode: target.credential,
    hubLink: {
      hubEnvironmentId: machine.environmentId,
      linkedAt: new Date().toISOString(),
      nodeIdentityPublicKey: target.nodeIdentityPublicKey,
      addresses: target.addresses,
    },
  });
  return "linked";
}

/**
 * Ask a linked machine over the Hub where it is now, and keep that: it moved
 * to another network, or its addresses changed. Whether anything changed.
 */
export async function refreshDesktopMachineAddresses(
  machine: { readonly environmentId: EnvironmentId; readonly label: string },
  linked: SavedEnvironmentRecord,
  stillWanted: () => boolean,
): Promise<boolean> {
  const connection = await connectDesktopWorkspaceEnvironment(machine, stillWanted);
  const pins = canPinLocalNetworkCertificates();
  const access = await connection.client.server.issueLinkedDirectAccess({
    deviceLabel: DEVICE_LABEL,
    addressesOnly: true,
    ...(pins ? { localNetwork: true } : {}),
  });
  if (!stillWanted() || access.kind === "unavailable" || linked.hubLink === undefined) return false;
  // Another key or id under the same Hub machine is another link, made anew.
  if (
    access.environmentId !== linked.environmentId ||
    access.nodeIdentityPublicKey !== linked.hubLink.nodeIdentityPublicKey
  ) {
    return false;
  }
  const addresses = linkedAccessAddresses(access, {
    pinsCertificates: pins,
    order: desktopNodeRouteOrder(machine.environmentId),
  });
  if (JSON.stringify(addresses) === JSON.stringify(linked.hubLink.addresses)) return false;
  useSavedEnvironmentRegistryStore
    .getState()
    .upsert({ ...linked, hubLink: { ...linked.hubLink, addresses } });
  return true;
}
