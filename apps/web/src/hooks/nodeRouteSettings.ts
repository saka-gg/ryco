import type { EnvironmentId } from "@ryco/contracts";
import type { NodeRouteOrder } from "@ryco/contracts/node-routes";

import { getClientSettingsSnapshot } from "./clientSettingsStore";
import { persistClientSettings } from "./useSettings";

/**
 * Which way to a device this app tries first (`docs/environment-routes.md`): for every device,
 * or for one by its Hub environment id. `null` goes back to what applies without it.
 *
 * Apart from `useSettings`, which every page loads: only the connections page changes it.
 */
export function updateClientNodeRouteOrder(
  order: NodeRouteOrder | null,
  environmentId: EnvironmentId | null,
): void {
  const { nodeRouteOrder: general, ...settings } = getClientSettingsSnapshot();
  if (environmentId === null) {
    persistClientSettings(order ? { ...settings, nodeRouteOrder: order } : settings);
    return;
  }
  const { [environmentId]: _, ...others } = settings.nodeRouteOrderByEnvironment ?? {};
  persistClientSettings({
    ...settings,
    ...(general ? { nodeRouteOrder: general } : {}),
    nodeRouteOrderByEnvironment: order ? { ...others, [environmentId]: order } : others,
  });
}
