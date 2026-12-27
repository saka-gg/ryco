/**
 * Connected apps (`docs/hub-apps.md`) as Agent Control integrations: what the Hub's access and
 * this node's own ceilings amount to in `external.*` capabilities.
 *
 * The integration row keeps the Hub's grant. The node's ceilings are applied each time the row is
 * read, so a change in Settings takes effect at once, also for a request that already waits.
 *
 * @module agentControl/connectedApps
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX,
  type AgentControlActionPlan,
  type AgentControlCapability,
  type AgentControlExternalProjectScope,
  type HubAppsSettings,
  ProjectId,
  type RuntimeMode,
} from "@ryco/contracts";
import type { HubAppCallAccess } from "@ryco/contracts/hub-app-calls";
import type { HubAppPermission } from "@ryco/contracts/hub-apps";
import { isRuntimeModeAbove } from "@ryco/shared/runtimeMode";

import { agentControlExternalCeiling } from "./Services/AgentControlActionValidator.ts";

const C = AGENT_CONTROL_CAPABILITIES;

export const CONNECTED_APP_RATE_LIMIT_PER_MINUTE = 120;
/** A task is active only until its thread started, or while its request waits for a person. */
export const CONNECTED_APP_ACTIVE_TASK_LIMIT = AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX;

const PERMISSION_CAPABILITIES: Record<HubAppPermission, ReadonlyArray<AgentControlCapability>> = {
  "projects:read": [C.externalListProjects],
  "threads:read": [C.externalReadThreads],
  "changes:read": [C.externalReadReviews],
  "threads:write": [
    C.externalCreateTask,
    C.externalReadTask,
    C.externalControlThreads,
    // The person says whether a thread gets its own worktree; the default is that it does.
    C.externalSharedCheckout,
  ],
  "projects:write": [C.externalManageProjects],
};

const WRITES: ReadonlySet<HubAppPermission> = new Set(["threads:write", "projects:write"]);

/** `approval-required` needs no grant. */
const RUNTIME_CAPABILITY: Record<RuntimeMode, ReadonlyArray<AgentControlCapability>> = {
  "approval-required": [],
  "auto-accept-edits": [C.externalAutoAcceptEdits],
  auto: [C.externalAutoRuntime],
  "full-access": [C.externalFullAccess],
};
const RUNTIME_CAPABILITIES = new Set<AgentControlCapability>(
  Object.values(RUNTIME_CAPABILITY).flat(),
);

/** What the Hub granted, as capabilities. A viewer's app only reads, whatever it was given. */
export const connectedAppCapabilities = (
  access: Omit<HubAppCallAccess, "projectIds">,
): ReadonlyArray<AgentControlCapability> => {
  const permissions = access.permissions.filter(
    (permission) => access.role !== "viewer" || !WRITES.has(permission),
  );
  const writes = permissions.some((permission) => WRITES.has(permission));
  return [
    ...new Set([
      ...permissions.flatMap((permission) => PERMISSION_CAPABILITIES[permission]),
      ...(writes ? RUNTIME_CAPABILITY[access.maxRuntimeMode] : []),
      ...(writes && access.approvals === "none" ? [C.externalRoutine] : []),
    ]),
  ].toSorted();
};

/** `null` is every project of the node, later ones included. */
export const connectedAppProjectScope = (
  projectIds: HubAppCallAccess["projectIds"],
): AgentControlExternalProjectScope =>
  projectIds === null
    ? { kind: "all" }
    : {
        kind: "selected",
        projectIds: [...new Set(projectIds)]
          .filter((id) => id.length > 0 && id.trim() === id)
          .toSorted()
          .map((id) => ProjectId.make(id)),
      };

/** The grant within this node's own ceilings, which always win. */
export const withinNodeCeilings = (
  capabilities: ReadonlyArray<AgentControlCapability>,
  settings: Pick<HubAppsSettings, "maxRuntimeMode" | "approvals">,
): ReadonlyArray<AgentControlCapability> => {
  const lowersRuntime = isRuntimeModeAbove(
    agentControlExternalCeiling({ capabilities }).runtimeMode,
    settings.maxRuntimeMode,
  );
  return [
    ...capabilities.filter(
      (capability) =>
        !(lowersRuntime && RUNTIME_CAPABILITIES.has(capability)) &&
        !(settings.approvals === "device" && capability === C.externalRoutine),
    ),
    ...(lowersRuntime ? RUNTIME_CAPABILITY[settings.maxRuntimeMode] : []),
  ];
};

/**
 * The changes a connected app may make without a person approving each one, when both the app and
 * the node say so. Everything else, such as adding a project, always waits.
 */
export const isRoutineConnectedAppPlan = (plan: AgentControlActionPlan): boolean => {
  switch (plan.kind) {
    case "createThreads":
      return plan.node === undefined && plan.entries.length === 1;
    case "sendMessage":
    case "interruptThread":
      return plan.node === undefined;
    case "updateThread":
      return plan.node === undefined && keepsThreadIdle(plan);
    case "updateProject":
      return changesOnlyProjectMetadata(plan);
    default:
      return false;
  }
};

/**
 * Whether an update only names, files or re-models a thread. A goal starts turns by itself, and
 * the runtime and interaction modes decide what a turn may do, so neither is one of those.
 */
export const keepsThreadIdle = (
  plan: Extract<AgentControlActionPlan, { kind: "updateThread" }>,
): boolean =>
  plan.runtimeMode === undefined &&
  plan.interactionMode === undefined &&
  plan.persistentGoal === undefined &&
  plan.goalStatus === undefined;

/** Workspace changes, startup scripts and the system prompt stay reviewable. */
export const changesOnlyProjectMetadata = (
  plan: Extract<AgentControlActionPlan, { kind: "updateProject" }>,
): boolean =>
  plan.after.workspaceRoot === plan.before.workspaceRoot &&
  JSON.stringify(plan.after.scripts) === JSON.stringify(plan.before.scripts) &&
  plan.after.customSystemPrompt === plan.before.customSystemPrompt;
