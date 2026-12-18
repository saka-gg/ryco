import type { EnvironmentId, ScopedProjectRef } from "@ryco/contracts";
import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import { toastManager } from "../components/ui/toastManager";
import { resolveChatsAvailability } from "../composerDraftStore";
import { isHostedHubMode } from "../env";
import {
  nodeReachabilityOf,
  savedSources,
  type NodeReachability,
} from "../environments/nodeReachability";
import { readPrimaryEnvironmentDescriptor } from "../environments/primary";
import {
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { readHostedWorkspaceState } from "../hostedHub/hostedConnectionCoordinator";
import { draftNodeUnavailable } from "./draftNodeConnection";
import {
  deriveLogicalProjectKeyFromSettings,
  type ProjectGroupingSettings,
} from "../logicalProject";
import { readDesktopWorkspaceState } from "../platform/desktopWorkspace";
import { selectProjectsAcrossEnvironments, useStore } from "../store";
import { useUiStateStore } from "../uiStateStore";
import { orderedDraftProjects } from "./newDraftProjects";
import { readEnvironmentServerConfig } from "./useChatsAvailability";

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
function unreachableNodeReason(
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

/**
 * Says the draft opens elsewhere. A connection failure keeps its own text: it is the error the
 * user would otherwise have seen, and it says what went wrong with the node.
 */
function warnDraftFallback(
  requested: EnvironmentId,
  target: EnvironmentId,
  failure: string | undefined,
  projectName?: string,
) {
  const nodes = readNodeReachability();
  const local = readPrimaryEnvironmentDescriptor()?.environmentId;
  const where = target === local ? "this device" : (nodes.get(target)?.label ?? "another device");
  const opening = projectName
    ? `Opening a draft in ${projectName} on ${where} instead.`
    : `Opening a chat on ${where} instead.`;
  const label = nodes.get(requested)?.label;
  toastManager.add({
    type: "warning",
    title: failure
      ? `${label ?? "This device"} is unavailable.`
      : unreachableNodeReason(requested, nodes),
    description: failure ? `${failure} ${opening}` : opening,
  });
}

/**
 * Nodes that can take a draft instead of `requested`, best first: this device, then every other
 * node with a live connection. The directory can say "online" without a connection, so each is
 * checked again here, in case the requested node connected while this module was loading.
 */
function draftFallbackNodes(requested: EnvironmentId, failed: boolean): EnvironmentId[] {
  if (!failed && !draftNodeUnavailable(requested)) return [];
  const local = readPrimaryEnvironmentDescriptor()?.environmentId;
  const others = [
    ...readDesktopWorkspaceState().machines.map((machine) => machine.environmentId),
    ...selectProjectsAcrossEnvironments(useStore.getState()).map(
      (project) => project.environmentId,
    ),
  ];
  return [...new Set([...(local ? [local] : []), ...others])].filter(
    (environmentId) => environmentId !== requested && !draftNodeUnavailable(environmentId),
  );
}

function chatsAvailableOn(environmentId: EnvironmentId): boolean {
  return resolveChatsAvailability(readEnvironmentServerConfig(environmentId)).available;
}

/**
 * Another node for a chat `environmentId` cannot open. `failure` is the connection error that
 * stopped it; without one it falls back only when the node is not connected at all.
 */
export function localChatFallback(
  environmentId: EnvironmentId,
  failure?: string,
): EnvironmentId | null {
  const target = draftFallbackNodes(environmentId, failure !== undefined).find(chatsAvailableOn);
  if (!target) return null;
  warnDraftFallback(environmentId, target, failure);
  return target;
}

/**
 * Where a new thread for `ref` opens when its node cannot take it: the same logical project on
 * this device or another connected node, else (for a general New thread) the first project or
 * a chat there. `failure` is the connection error that stopped the requested node.
 */
export function localThreadFallback(
  ref: ScopedProjectRef,
  fallback: "same-project" | "default",
  settings: ProjectGroupingSettings,
  failure?: string,
): ScopedProjectRef | { environmentId: EnvironmentId } | null {
  const nodes = draftFallbackNodes(ref.environmentId, failure !== undefined);
  if (nodes.length === 0) return null;
  const projects = selectProjectsAcrossEnvironments(useStore.getState());
  const requested = projects.find(
    (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
  );
  const key = requested && deriveLogicalProjectKeyFromSettings(requested, settings);
  const projectOrder = useUiStateStore.getState().projectOrder;
  const candidatesOn = (environmentId: EnvironmentId) =>
    orderedDraftProjects(
      projects.filter((project) => project.environmentId === environmentId),
      projectOrder,
    );
  for (const environmentId of nodes) {
    const sameProject = key
      ? candidatesOn(environmentId).find(
          (project) => deriveLogicalProjectKeyFromSettings(project, settings) === key,
        )
      : undefined;
    if (sameProject) {
      warnDraftFallback(ref.environmentId, environmentId, failure, sameProject.name);
      return scopeProjectRef(environmentId, sameProject.id);
    }
  }
  if (fallback !== "default") return null;
  for (const environmentId of nodes) {
    const first = candidatesOn(environmentId)[0];
    if (first) {
      warnDraftFallback(ref.environmentId, environmentId, failure, first.name);
      return scopeProjectRef(environmentId, first.id);
    }
  }
  const chat = localChatFallback(ref.environmentId, failure);
  return chat ? { environmentId: chat } : null;
}
