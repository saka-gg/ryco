/**
 * Connected apps (`docs/hub-apps.md`) as Agent Control integrations: this node's own ceilings over
 * an app's capabilities, and the changes an app may make without a person approving each one.
 *
 * The integration row keeps the Hub's grant (`hubApps/admitConnectedApp.ts`). The node's ceilings
 * are applied each time the row is read, so a change in Settings takes effect at once, also for a
 * request that already waits.
 *
 * @module agentControl/connectedApps
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlActionPlan,
  type AgentControlCapability,
  type AgentControlTargetThreadSnapshot,
  type HubAppsSettings,
  type RuntimeMode,
} from "@ryco/contracts";
import { isRuntimeModeAbove } from "@ryco/shared/runtimeMode";

import { agentControlExternalCeiling } from "./Services/AgentControlActionValidator.ts";

const C = AGENT_CONTROL_CAPABILITIES;

/** `approval-required` needs no grant. */
export const RUNTIME_CAPABILITY: Record<RuntimeMode, ReadonlyArray<AgentControlCapability>> = {
  "approval-required": [],
  "auto-accept-edits": [C.externalAutoAcceptEdits],
  auto: [C.externalAutoRuntime],
  "full-access": [C.externalFullAccess],
};
const RUNTIME_CAPABILITIES = new Set<AgentControlCapability>(
  Object.values(RUNTIME_CAPABILITY).flat(),
);

/** The grant within this node's own ceilings, which always win. */
export const withinNodeCeilings = (
  capabilities: ReadonlyArray<AgentControlCapability>,
  settings: Pick<HubAppsSettings, "maxRuntimeMode" | "approvals" | "commands">,
): ReadonlyArray<AgentControlCapability> => {
  const lowersRuntime = isRuntimeModeAbove(
    agentControlExternalCeiling({ capabilities }).runtimeMode,
    settings.maxRuntimeMode,
  );
  // As for the app itself: at once only where its threads could do the same here anyway.
  const commandsAtOnce =
    settings.commands === "run" &&
    settings.approvals === "none" &&
    settings.maxRuntimeMode === "full-access";
  return [
    ...capabilities.filter(
      (capability) =>
        !(settings.commands === "off" && capability === C.externalRunCommands) &&
        !(!commandsAtOnce && capability === C.externalRoutineCommands) &&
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
    case "removeQueuedMessages":
      return true;
    // Only with its own grant on top: see `runsAtOnce`.
    case "runCommand":
      return true;
    case "updateProject":
      return changesOnlyProjectMetadata(plan);
    default:
      return false;
  }
};

/** Whether these grants let an app's change run without a person approving it. */
export const runsAtOnce = (
  capabilities: ReadonlyArray<AgentControlCapability>,
  plan: AgentControlActionPlan,
): boolean =>
  isRoutineConnectedAppPlan(plan) &&
  capabilities.includes(C.externalRoutine) &&
  (plan.kind !== "runCommand" || capabilities.includes(C.externalRoutineCommands));

/**
 * A connected app's stop of a thread that ran no turn when it asked (`targets`, the evidence kept
 * with the request, say so). It stays that, also when a turn began since.
 */
export const stopsNothing = (
  plan: AgentControlActionPlan,
  targets: ReadonlyArray<AgentControlTargetThreadSnapshot> | undefined,
): boolean =>
  plan.kind === "interruptThread" &&
  plan.node === undefined &&
  plan.turnId === undefined &&
  targets?.some((target) => target.threadId === plan.threadId && target.activeTurnId === null) ===
    true;

/**
 * A change that changes nothing is only the record of its answer, so a retry finds that instead of
 * what came since. Nobody is asked to approve it.
 */
export const changesNothing = (
  plan: AgentControlActionPlan,
  targets: ReadonlyArray<AgentControlTargetThreadSnapshot> | undefined,
): boolean =>
  (plan.kind === "removeQueuedMessages" && plan.messages.length === 0) ||
  stopsNothing(plan, targets);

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
