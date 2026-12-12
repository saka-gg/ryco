import { isSavedEnvironmentSwitchedOff } from "@ryco/client-runtime/connection";
import type { NodePresence } from "@ryco/client-runtime/state/nodes";
import { nodePresenceOf } from "@ryco/client-runtime/state/workspace";
import type { EnvironmentConnectionState, EnvironmentId } from "@ryco/contracts";
import { useMemo } from "react";

import { isHostedHubMode } from "../env";
import {
  readHostedWorkspaceState,
  useHostedWorkspaceState,
} from "../hostedHub/hostedConnectionCoordinator";
import { readDesktopWorkspaceState, useDesktopWorkspaceState } from "../platform/desktopWorkspace";
import { readPrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "./primary";
import { useSavedEnvironmentRegistryStore, useSavedEnvironmentRuntimeStore } from "./runtime";

/**
 * Which nodes a new draft can start on right now. The app shell reads this,
 * so it is built from the state the shell already holds (hosted machines,
 * Desktop Hub machines, saved environments) rather than from the whole node
 * catalog, with the catalog's own presence rule (`nodePresenceOf`) and source
 * order: in hosted mode the hosted machines, else a saved environment before
 * the Desktop Hub machine of the same id. The primary is never offline here:
 * it is the node this page is served by.
 *
 * Only a node that is offline is unreachable: one that is connecting may still
 * take the draft (a hosted node connects for it), and an environment none of
 * the sources lists is left to the attempt itself.
 */

export interface NodeReachability {
  readonly label: string;
  readonly presence: NodePresence;
}

export interface NodeReachabilitySources {
  readonly hosted: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly hostedMachines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connectionState: EnvironmentConnectionState;
    readonly presence: { readonly online: boolean };
  }>;
  readonly desktop: {
    readonly ready: boolean;
    readonly localEnvironmentId: EnvironmentId | null;
    readonly machines: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly connectionState: EnvironmentConnectionState;
      readonly online: boolean;
    }>;
  };
  readonly saved: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly switchedOff: boolean;
    readonly connectionState: EnvironmentConnectionState;
  }>;
}

export function nodeReachabilityOf(
  sources: NodeReachabilitySources,
): ReadonlyMap<EnvironmentId, NodeReachability> {
  const nodes = new Map<EnvironmentId, NodeReachability>();
  const add = (environmentId: EnvironmentId, node: NodeReachability) => {
    if (environmentId === sources.primaryEnvironmentId || nodes.has(environmentId)) return;
    nodes.set(environmentId, node);
  };
  if (sources.hosted) {
    for (const machine of sources.hostedMachines) {
      add(machine.environmentId, {
        label: machine.label,
        presence: nodePresenceOf({
          connectionState: machine.connectionState,
          online: machine.presence.online,
        }),
      });
    }
    return nodes;
  }
  for (const saved of sources.saved) {
    add(saved.environmentId, {
      label: saved.label,
      // A saved environment is known reachable only through its own socket,
      // and a switched-off one never connects.
      presence: saved.switchedOff
        ? "offline"
        : nodePresenceOf({ connectionState: saved.connectionState, online: false }),
    });
  }
  if (sources.desktop.ready) {
    for (const machine of sources.desktop.machines) {
      // The Desktop's local Hub alias is the primary itself.
      if (machine.environmentId === sources.desktop.localEnvironmentId) continue;
      add(machine.environmentId, { label: machine.label, presence: nodePresenceOf(machine) });
    }
  }
  return nodes;
}

const NO_ENVIRONMENTS: ReadonlySet<EnvironmentId> = new Set();

export function offlineEnvironmentIdsOf(
  nodes: ReadonlyMap<EnvironmentId, NodeReachability>,
): ReadonlySet<EnvironmentId> {
  const offline = [...nodes].filter(([, node]) => node.presence === "offline");
  return offline.length === 0 ? NO_ENVIRONMENTS : new Set(offline.map(([id]) => id));
}

type SavedRegistry = ReturnType<typeof useSavedEnvironmentRegistryStore.getState>["byId"];
type SavedRuntime = ReturnType<typeof useSavedEnvironmentRuntimeStore.getState>["byId"];

function savedSources(
  registry: SavedRegistry,
  runtime: SavedRuntime,
): NodeReachabilitySources["saved"] {
  return Object.values(registry).map((record) => {
    const state = runtime[record.environmentId];
    return {
      environmentId: record.environmentId,
      label: state?.descriptor?.label ?? record.label,
      switchedOff: isSavedEnvironmentSwitchedOff(record),
      connectionState: state?.connectionState ?? "disconnected",
    };
  });
}

/** The environments whose node is offline, kept as one set while that answer is the same. */
export function useOfflineEnvironmentIds(): ReadonlySet<EnvironmentId> {
  const hostedMachines = useHostedWorkspaceState().machines;
  const desktop = useDesktopWorkspaceState();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const registry = useSavedEnvironmentRegistryStore((state) => state.byId);
  const runtime = useSavedEnvironmentRuntimeStore((state) => state.byId);
  return useMemo(
    () =>
      offlineEnvironmentIdsOf(
        nodeReachabilityOf({
          hosted: isHostedHubMode(),
          primaryEnvironmentId,
          hostedMachines,
          desktop: {
            ready: desktop.status === "ready",
            localEnvironmentId: desktop.localEnvironmentId,
            machines: desktop.machines,
          },
          saved: savedSources(registry, runtime),
        }),
      ),
    [desktop, hostedMachines, primaryEnvironmentId, registry, runtime],
  );
}

function readNodeReachability(): ReadonlyMap<EnvironmentId, NodeReachability> {
  const desktop = readDesktopWorkspaceState();
  return nodeReachabilityOf({
    hosted: isHostedHubMode(),
    primaryEnvironmentId: readPrimaryEnvironmentDescriptor()?.environmentId ?? null,
    hostedMachines: readHostedWorkspaceState().machines,
    desktop: {
      ready: desktop.status === "ready",
      localEnvironmentId: desktop.localEnvironmentId,
      machines: desktop.machines,
    },
    saved: savedSources(
      useSavedEnvironmentRegistryStore.getState().byId,
      useSavedEnvironmentRuntimeStore.getState().byId,
    ),
  });
}

/** The reason alone, so a successful fallback never asks the user to retry. */
export function unreachableNodeReason(
  environmentId: EnvironmentId,
  nodes: ReadonlyMap<EnvironmentId, NodeReachability> = readNodeReachability(),
): string {
  const node = nodes.get(environmentId);
  if (!node) return "This device is not connected.";
  return node.presence === "offline"
    ? `${node.label} is offline.`
    : `${node.label} is not connected yet.`;
}

export function unreachableNodeMessage(
  environmentId: EnvironmentId,
  nodes: ReadonlyMap<EnvironmentId, NodeReachability> = readNodeReachability(),
): string {
  const reason = unreachableNodeReason(environmentId, nodes);
  const node = nodes.get(environmentId);
  if (!node) return `${reason} Reconnect to it and try again.`;
  return node.presence === "offline"
    ? `${reason} Start the thread on another device, or try again once it is back online.`
    : `${reason} Try again in a moment.`;
}
