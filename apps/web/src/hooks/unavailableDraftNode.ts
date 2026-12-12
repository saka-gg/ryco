import type { EnvironmentId, ScopedProjectRef } from "@ryco/contracts";
import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import { toastManager } from "../components/ui/toastManager";
import { resolveChatsAvailability } from "../composerDraftStore";
import { isHostedHubMode } from "../env";
import { readEnvironmentApi } from "../environmentApi";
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

function warnLocalFallback(environmentId: EnvironmentId, projectName?: string) {
  toastManager.add({
    type: "warning",
    title: unreachableNodeReason(environmentId),
    description: projectName
      ? `Opening a draft in ${projectName} on this device instead.`
      : "Opening a chat on this device instead.",
  });
}

// The directory can say "online" without a connection. Check both APIs again
// in case the requested node connected while this module was loading.
function localFallbackFor(environmentId: EnvironmentId): EnvironmentId | null {
  const local = readPrimaryEnvironmentDescriptor()?.environmentId;
  return local &&
    local !== environmentId &&
    !readEnvironmentApi(environmentId) &&
    readEnvironmentApi(local)
    ? local
    : null;
}

export function localChatFallback(environmentId: EnvironmentId): EnvironmentId | null {
  const local = localFallbackFor(environmentId);
  if (!local || !resolveChatsAvailability(readEnvironmentServerConfig(local)).available)
    return null;
  warnLocalFallback(environmentId);
  return local;
}

export function localThreadFallback(
  ref: ScopedProjectRef,
  fallback: "same-project" | "default",
  settings: ProjectGroupingSettings,
): ScopedProjectRef | { environmentId: EnvironmentId } | null {
  const local = localFallbackFor(ref.environmentId);
  if (!local) return null;
  const projects = selectProjectsAcrossEnvironments(useStore.getState());
  const requested = projects.find(
    (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
  );
  const key = requested && deriveLogicalProjectKeyFromSettings(requested, settings);
  const candidates = orderedDraftProjects(
    projects.filter((project) => project.environmentId === local),
    useUiStateStore.getState().projectOrder,
  );
  const target =
    candidates.find((project) => deriveLogicalProjectKeyFromSettings(project, settings) === key) ??
    (fallback === "default" ? candidates[0] : undefined);
  if (target) {
    warnLocalFallback(ref.environmentId, target.name);
    return scopeProjectRef(local, target.id);
  }
  if (fallback === "default" && localChatFallback(ref.environmentId))
    return { environmentId: local };
  return null;
}
