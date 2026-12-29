import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useNavigate } from "@tanstack/react-router";

import {
  readHostedNodeMutationLease,
  retryHostedHomeDiscovery,
  useHostedWorkspaceState,
  waitForHostedNodeMutationLease,
} from "./hostedConnectionCoordinator";
import { readHostedRpcCapability } from "./capabilities";
import { hostedWebConnectionScopes } from "./hostedConnectionScopes";
import { selectHostedNodeRoute, useHostedNodeRouteNotice } from "./nodeRouteOrchestrator";
import { hostedHubController, useHostedHubStore, type HostedHubState } from "./state";
import { hostedCapabilityCopy } from "./switchTarget";
import type { HostedHubNode } from "./types";

/**
 * The account's devices as this app knows them, and how it reaches one: the
 * hosted lifecycle's directory and connection scopes on the website, main's
 * Hub session and workspace in the desktop app (`./hubDirectory.standard`,
 * wired by `src/clientModeSeams.ts`).
 */
export interface HubDirectoryState {
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly status: HostedHubState["directoryStatus"];
  /** Whether what is shown may be acted on (`nodeSelectionBlocked`). */
  readonly browserStatus: HostedHubState["browserStatus"];
  readonly error: string | null;
  readonly selection: HostedHubState["selectionStatus"];
  /** A followed link this account could not open. */
  readonly routeNotice: string | null;
  readonly isOwner: boolean;
}

export function useHubDirectoryState(): HubDirectoryState {
  const state = useHostedHubStore(
    useShallow((hub) => ({
      nodes: hub.nodes,
      status: hub.directoryStatus,
      browserStatus: hub.browserStatus,
      error: hub.errorMessage,
      selection: hub.selectionStatus,
      isOwner: hub.account?.role === "owner",
    })),
  );
  const routeNotice = useHostedNodeRouteNotice();
  return useMemo(() => ({ ...state, routeNotice }), [routeNotice, state]);
}

/** Reads the directory again. Never rejects: its failure is the directory's status. */
export function refreshHubDirectory(): Promise<void> {
  return hostedHubController.refreshDirectory();
}

/** Puts the app's cursor on a device the person chose. */
export function useSelectHubNode(): (node: HostedHubNode) => Promise<void> {
  const navigate = useNavigate();
  return useCallback(
    async (node) => {
      // With the hosted node history installed, selection opens home with the
      // cursor on the node; home names no node, so the address carries none.
      if (selectHostedNodeRoute(node.id)) return;
      await navigate({ to: "/", replace: true });
      await hostedHubController.selectNode(node.id);
    },
    [navigate],
  );
}

/** The device this app runs on, where it is one of the account's. */
export function useThisDeviceId(): EnvironmentId | null {
  return null;
}

/** Keeps a device connected while a surface shows it. Returns the release. */
export function retainHubNode(environmentId: EnvironmentId): () => void {
  return hostedWebConnectionScopes.retain(environmentId, { type: "interactive" });
}

/**
 * The environment this app keeps a device's threads and projects under, for the
 * id the Hub knows it by. Only the desktop app's own computer has another.
 */
export function appEnvironmentId(hubEnvironmentId: EnvironmentId): EnvironmentId {
  return hubEnvironmentId;
}

/** Why a device's settings cannot be changed now. */
export type HubNodeSettingsRefusal =
  | { readonly reason: "unreachable" }
  /** `message`: what the website's connection says about it, where it says something. */
  | { readonly reason: "not-allowed"; readonly message: string | null };

/**
 * Waits until the device's settings can be changed over the connection a
 * caller retains for it. Why they cannot, else `null`.
 */
export async function awaitHubNodeSettings(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): Promise<HubNodeSettingsRefusal | null> {
  const { environmentId, label } = input;
  const lease =
    readHostedNodeMutationLease(environmentId) ??
    (await waitForHostedNodeMutationLease(environmentId));
  if (lease === null) return { reason: "unreachable" };
  const capability = readHostedRpcCapability(WS_METHODS.serverUpdateSettings, environmentId);
  if (capability.allowed) return null;
  return { reason: "not-allowed", message: hostedCapabilityCopy(capability, label) };
}

export interface HubThreadDiscovery {
  /** The device whose thread list loads now. */
  readonly loadingLabel: string | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

/** How far the devices' thread lists have loaded. */
export function useHubThreadDiscovery(): HubThreadDiscovery {
  const { homeDiscovery, machines } = useHostedWorkspaceState();
  return {
    loadingLabel:
      homeDiscovery.environmentId === null
        ? null
        : (machines.find((entry) => entry.environmentId === homeDiscovery.environmentId)?.label ??
          "your device"),
    failed: homeDiscovery.failedEnvironmentIds.length > 0,
    retry: retryHostedHomeDiscovery,
  };
}
