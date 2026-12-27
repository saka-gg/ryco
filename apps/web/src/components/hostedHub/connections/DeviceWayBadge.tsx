import { useNodeRoutesStore } from "@ryco/client-runtime/state/nodeRoutes";
import type { EnvironmentId } from "@ryco/contracts";

import { useThisDeviceId } from "../../../hostedHub/hubDirectory";
import { ROUTE_NAMES } from "./connections.logic";
import { RouteIcon } from "./RouteIcon";

/**
 * How this app reaches the device now, beside its presence. Nothing on the
 * website, where it is always the Hub, nor for a device that is not connected.
 */
export function DeviceWayBadge({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const thisDevice = useThisDeviceId() === environmentId;
  const inUse = useNodeRoutesStore((state) => state.byEnvironmentId[environmentId]?.inUse ?? null);
  if (thisDevice) return <span className="truncate text-muted-foreground">This computer</span>;
  if (inUse === null) return null;
  const { short, name } = ROUTE_NAMES[inUse];
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
      title={`Connected over: ${name}`}
    >
      <RouteIcon kind={inUse} className="size-3.5 shrink-0" />
      <span className="truncate">{short}</span>
    </span>
  );
}
