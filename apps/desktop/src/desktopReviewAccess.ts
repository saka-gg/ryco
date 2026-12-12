import type { DesktopWorkspaceClientSnapshot } from "./desktopWorkspaceClient.ts";

/** Saved source requires the last authoritative code-reading grant, even when
 * ordinary chat metadata is still readable. Offline grants do not permit RPC. */
export function canReadSavedReviews(machine: DesktopWorkspaceClientSnapshot["catalog"][number]) {
  return (
    !!machine.nodeId &&
    machine.canReadMetadata &&
    !machine.removed &&
    machine.revokedAt === null &&
    machine.cacheDisposition === "available" &&
    (machine.effectiveRole === "owner" || machine.effectiveRole === "operator")
  );
}
