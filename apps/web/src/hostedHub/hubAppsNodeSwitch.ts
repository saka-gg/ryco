import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { useCallback, useRef, useState } from "react";

import { useSettingsDialogStore } from "../settingsDialogStore";
import { SETTINGS_ROUTE_PATH } from "../settingsRoute";

import {
  updateEnvironmentServerSettings,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { readHostedRpcCapability } from "./capabilities";
import { hostedWebConnectionScopes } from "./hostedConnectionScopes";
import {
  readHostedNodeMutationLease,
  waitForHostedNodeMutationLease,
} from "./hostedConnectionCoordinator";
import { noteHubAppsTurnedOn } from "./hubApps";
import { navigateHubPathname } from "./hubRoutes";
import { hostedCapabilityCopy } from "./switchTarget";

export type TurnOnHubAppsResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/**
 * Turn connected apps on for one node, the way its own settings page would:
 * over the hosted session the workspace coordinator keeps for it, never a
 * connection of its own. It holds the node's demand while it waits, and writes
 * only under the node's current mutation lease and settings capability.
 */
export async function turnOnHubApps(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): Promise<TurnOnHubAppsResult> {
  const { environmentId, label } = input;
  const release = hostedWebConnectionScopes.retain(environmentId, { type: "interactive" });
  try {
    const lease =
      readHostedNodeMutationLease(environmentId) ??
      (await waitForHostedNodeMutationLease(environmentId));
    if (lease === null) {
      return {
        ok: false,
        message: `Could not connect to ${label}. Check that Ryco is running there and try again.`,
      };
    }
    const capability = readHostedRpcCapability(WS_METHODS.serverUpdateSettings, environmentId);
    if (!capability.allowed) {
      return {
        ok: false,
        message:
          hostedCapabilityCopy(capability, label) ?? `You cannot change settings on ${label}.`,
      };
    }
    await updateEnvironmentServerSettings(environmentId, { hubApps: { enabled: true } });
    // An older Ryco drops the setting it does not know instead of refusing it.
    // The Hub calls such a device unsupported and no switch is offered for one,
    // but what the Hub last heard may be behind.
    const settings =
      useSavedEnvironmentRuntimeStore.getState().byId[environmentId]?.serverConfig?.settings;
    if (settings && settings.hubApps?.enabled !== true) {
      return { ok: false, message: `Update Ryco on ${label} to use connected apps there.` };
    }
    noteHubAppsTurnedOn(environmentId);
    return { ok: true };
  } catch {
    return { ok: false, message: `${label} did not save the change. Try again.` };
  } finally {
    release();
  }
}

/** Open the device's own Connected apps settings, where the same switch is. */
export function openHubAppsDeviceSettings(environmentId: EnvironmentId): void {
  useSettingsDialogStore.getState().openSettings("agent-control", environmentId);
  navigateHubPathname(SETTINGS_ROUTE_PATH);
}

export interface HubAppsNodeSwitch {
  readonly pending: boolean;
  readonly error: string | null;
  readonly turnOn: () => void;
}

/** One device's Turn on control. A press while one is on its way does nothing. */
export function useHubAppsNodeSwitch(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): HubAppsNodeSwitch {
  const { environmentId, label } = input;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const turnOn = useCallback(() => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    void turnOnHubApps({ environmentId, label }).then((result) => {
      pendingRef.current = false;
      setPending(false);
      if (!result.ok) setError(result.message);
    });
  }, [environmentId, label]);
  return { pending, error, turnOn };
}
